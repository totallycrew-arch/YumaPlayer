/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Music Together relay server.
 *
 * A deliberately dumb relay: it keeps session state in memory, authenticates
 * every REST and WebSocket request with a shared bearer token, and forwards
 * messages between the host and the guests. It never sees audio — only JSON
 * room state and control requests.
 *
 * Protocol: docs/development/TOGETHER_SELF_HOSTING.md
 *
 * Required environment:
 *   TOGETHER_BEARER_TOKEN  shared secret clients enter in Music Together settings
 * Optional environment:
 *   PORT                   HTTP port (default 8080)
 *   TOGETHER_SESSION_GRACE_MS  reconnect grace for host/guest sockets (default 150000)
 */

const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const ACCESS_TOKEN = process.env.TOGETHER_BEARER_TOKEN;
const PROTOCOL_VERSION = 2;
const SESSION_GRACE_MS = Math.max(0, Number(process.env.TOGETHER_SESSION_GRACE_MS) || 150_000);
// Start coalescing room_state when a guest socket already has this many bytes
// queued for the network; only the newest frame is kept pending.
const ROOM_STATE_BACKPRESSURE_BYTES = 64 * 1024;

if (!ACCESS_TOKEN || !ACCESS_TOKEN.trim()) {
  console.error('TOGETHER_BEARER_TOKEN is required.');
  console.error('');
  console.error('Generate a long random token and start the relay with it, for example:');
  console.error('  Linux/macOS:  TOGETHER_BEARER_TOKEN="$(openssl rand -hex 32)" node server.js');
  console.error('  PowerShell:   $env:TOGETHER_BEARER_TOKEN = -join ((1..64) | % { "{0:x}" -f (Get-Random -Max 16) }); node server.js');
  console.error('');
  console.error('Every client must use the same token in Music Together settings.');
  process.exit(1);
}

/** Constant-time string comparison for the shared bearer token. */
function tokenMatches(candidate) {
  if (typeof candidate !== 'string' || candidate.length === 0) return false;
  const a = Buffer.from(candidate);
  const b = Buffer.from(ACCESS_TOKEN);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/** Accepts either an `Authorization: Bearer <token>` header or ?token= (browsers). */
function isAuthorized(header, queryToken) {
  const bearer = typeof header === 'string' ? header : '';
  if (bearer.startsWith('Bearer ') && tokenMatches(bearer.slice('Bearer '.length))) return true;
  return tokenMatches(queryToken);
}

const app = express();

// Browser clients (Spicetify) call the REST API cross-origin and send an
// Authorization header, so every response needs CORS headers and preflight
// OPTIONS must succeed before auth is checked. Auth stays token-based: no
// cookies or ambient credentials are accepted.
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
});

app.use(express.json());

const sessions = new Map();

function generateCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  for (let i = 0; i < 6; i++) code += chars[Math.floor(Math.random() * chars.length)];
  return code;
}

function checkAuth(req, res, next) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ') || !tokenMatches(auth.slice('Bearer '.length))) {
    return res.status(401).json({ ok: false, error: 'Unauthorized', code: 'UNAUTHORIZED' });
  }
  next();
}

function wsUrlFor(req) {
  const proto = req.headers['x-forwarded-proto'] === 'https' ? 'wss' : 'ws';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return `${proto}://${host}/v1/together/ws`;
}

/** Liveness probe for hosting platforms (Render/Fly/Docker health checks). */
app.get('/healthz', (req, res) => {
  res.json({ ok: true, sessions: sessions.size, uptimeSec: Math.floor(process.uptime()) });
});

// 1. Create Session
app.post('/v1/together/sessions', checkAuth, (req, res) => {
  const { hostDisplayName, settings } = req.body || {};
  const sessionId = crypto.randomUUID();
  const code = generateCode();
  const hostKey = crypto.randomBytes(16).toString('hex');
  const guestKey = crypto.randomBytes(16).toString('hex');

  const session = {
    sessionId,
    code,
    hostKey,
    guestKey,
    settings: settings || {
      allowGuestsToAddTracks: true,
      allowGuestsToControlPlayback: false,
      requireHostApprovalToJoin: false,
    },
    hostWs: null,
    hostParticipantId: null,
    hostOfflineSince: null,
    hostOfflineTimer: null,
    ended: false,
    participants: new Map(), // participantId -> { ws, id, name, isHost, isPending, isConnected, disconnectTimer }
  };

  sessions.set(sessionId, session);
  res.json({ sessionId, code, hostKey, guestKey, wsUrl: wsUrlFor(req), settings: session.settings });
});

// 2. Resolve Code
app.post('/v1/together/sessions/resolve', checkAuth, (req, res) => {
  const code = (req.body?.code || '').trim().toUpperCase();
  const session = [...sessions.values()].find((s) => s.code === code);
  if (!session) {
    return res.status(404).json({ ok: false, error: 'Session not found', code: 'NOT_FOUND' });
  }

  res.json({
    sessionId: session.sessionId,
    guestKey: session.guestKey,
    wsUrl: wsUrlFor(req),
    settings: session.settings,
  });
});

const server = http.createServer(app);
const wss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname !== '/v1/together/ws') return socket.destroy();

  // Native clients send the bearer header; browsers cannot set WS headers, so
  // the extension passes the same token as ?token=.
  if (!isAuthorized(req.headers.authorization, url.searchParams.get('token'))) {
    socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
    return socket.destroy();
  }

  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

function sendJson(ws, obj) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {
      // Socket died between readyState check and send; close handler cleans up.
    }
  }
}

/**
 * Latest-wins send for high-frequency frames (room_state): while the socket is
 * congested only the newest pending frame is kept, so a slow guest drains a
 * single fresh snapshot instead of a backlog of stale ones.
 */
function sendLatest(ws, obj) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return;
  let slot = ws._latestSend;
  if (!slot) {
    slot = ws._latestSend = { pending: null, sending: false, timer: null };
  }
  slot.pending = JSON.stringify(obj);
  flushLatest(ws);
}

function flushLatest(ws) {
  const slot = ws._latestSend;
  if (!slot || slot.sending || slot.pending === null) return;
  if (ws.readyState !== WebSocket.OPEN) {
    slot.pending = null;
    return;
  }
  if (ws.bufferedAmount > ROOM_STATE_BACKPRESSURE_BYTES) {
    if (!slot.timer) {
      slot.timer = setTimeout(() => {
        slot.timer = null;
        flushLatest(ws);
      }, 50);
    }
    return;
  }
  const payload = slot.pending;
  slot.pending = null;
  slot.sending = true;
  try {
    ws.send(payload, () => {
      slot.sending = false;
      if (slot.pending !== null) flushLatest(ws);
    });
  } catch {
    slot.sending = false;
  }
}

function broadcast(session, obj, excludeId = null, { coalesce = false } = {}) {
  for (const [pid, p] of session.participants.entries()) {
    if (pid !== excludeId && !p.isPending && p.ws) {
      if (coalesce) sendLatest(p.ws, obj);
      else sendJson(p.ws, obj);
    }
  }
}

function sendServerError(ws, sessionId, message, code) {
  sendJson(ws, { type: 'server_error', sessionId, message, code });
}

function clearTimer(owner, key) {
  if (owner && owner[key]) {
    clearTimeout(owner[key]);
    owner[key] = null;
  }
}

/** Removes the session and tells every remaining guest the room is over. */
function endSession(session, message, code) {
  if (!session || session.ended) return;
  session.ended = true;
  sessions.delete(session.sessionId);
  clearTimer(session, 'hostOfflineTimer');
  for (const [pid, p] of session.participants.entries()) {
    clearTimer(p, 'disconnectTimer');
    if (p.ws && p.ws.readyState === WebSocket.OPEN) {
      // The host either left explicitly or already lost its socket; only
      // guests need to be told that the room is over.
      if (pid !== session.hostParticipantId) {
        sendServerError(p.ws, session.sessionId, message, code);
      }
      try {
        p.ws.close();
      } catch {
        // already closing
      }
    }
  }
  session.participants.clear();
  session.hostWs = null;
}

function scheduleGuestCleanup(session, participant) {
  if (participant.isHost) return;
  clearTimer(participant, 'disconnectTimer');
  participant.disconnectTimer = setTimeout(() => {
    participant.disconnectTimer = null;
    if (session.ended) return;
    const current = session.participants.get(participant.id);
    if (!current || current.ws) return;
    session.participants.delete(participant.id);
    broadcast(session, {
      type: 'participant_left',
      sessionId: session.sessionId,
      participantId: participant.id,
      reason: 'Disconnected',
    });
  }, SESSION_GRACE_MS);
  if (typeof participant.disconnectTimer.unref === 'function') participant.disconnectTimer.unref();
}

function sendToHost(session, obj) {
  if (session.hostWs) sendJson(session.hostWs, obj);
}

/**
 * Picks the relay-scoped participant id. Client ids are only unique per
 * installation/profile, so host and guest can legitimately share one (for
 * example two builds cloned from the same app data). Keep the preferred id
 * when free, otherwise namespace it by role so a guest hello can never
 * overwrite or close the host's entry.
 */
function allocateParticipantId(session, preferredId, isHost) {
  if (!session.participants.has(preferredId)) return preferredId;
  const base = `${isHost ? 'host' : 'guest'}:${preferredId}`;
  if (!session.participants.has(base)) return base;
  let suffix = 2;
  while (session.participants.has(`${base}:${suffix}`)) suffix += 1;
  return `${base}:${suffix}`;
}

/** Existing entry for a reconnect of the same client id in the same role. */
function findParticipantForClient(session, clientId, isHost) {
  for (const participant of session.participants.values()) {
    if (participant.clientId === clientId && Boolean(participant.isHost) === isHost) {
      return participant;
    }
  }
  return null;
}

// 3. WebSocket Relay
wss.on('connection', (ws) => {
  let currentSession = null;
  let currentParticipantId = null;
  let currentEntry = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'client_hello') {
      const session = sessions.get(msg.sessionId);
      if (!session || session.ended) {
        sendServerError(ws, msg.sessionId, 'Session not found', 'NOT_FOUND');
        return ws.close();
      }

      if (msg.protocolVersion !== PROTOCOL_VERSION) {
        sendServerError(
          ws,
          session.sessionId,
          `Unsupported protocol version ${PROTOCOL_VERSION} (client sent ${msg.protocolVersion}); update the client.`,
          'PROTOCOL_MISMATCH',
        );
        return ws.close();
      }

      const isHost = msg.sessionKey === session.hostKey;
      const isGuest = msg.sessionKey === session.guestKey;
      if (!isHost && !isGuest) {
        sendServerError(ws, session.sessionId, 'Invalid sessionKey', 'INVALID_KEY');
        return ws.close();
      }

      const clientId = typeof msg.clientId === 'string' && msg.clientId ? msg.clientId : crypto.randomUUID();
      const displayName = msg.displayName || (isHost ? 'Host' : 'Guest');

      currentSession = session;

      if (isHost) {
        const hadHost = Boolean(session.hostParticipantId);
        const wasOffline = session.hostOfflineSince !== null;
        clearTimer(session, 'hostOfflineTimer');
        session.hostOfflineSince = null;

        // If an older host socket is still alive (duplicate connect), retire it;
        // its close handler ignores sockets that no longer own the entry.
        if (session.hostWs && session.hostWs !== ws) {
          try {
            session.hostWs.close();
          } catch {
            // ignore
          }
        }

        const previousHost = findParticipantForClient(session, clientId, true);
        const participantId = previousHost
          ? previousHost.id
          : allocateParticipantId(session, clientId, true);
        const hostEntry = {
          clientId,
          id: participantId,
          name: displayName,
          isHost: true,
          isPending: false,
          isConnected: true,
          ws,
          disconnectTimer: null,
        };
        clearTimer(previousHost ?? session.participants.get(participantId), 'disconnectTimer');
        for (const participant of session.participants.values()) {
          participant.isHost = false;
        }
        session.participants.set(participantId, hostEntry);
        session.hostWs = ws;
        session.hostParticipantId = participantId;
        currentParticipantId = participantId;
        currentEntry = hostEntry;

        sendJson(ws, {
          type: 'server_welcome',
          protocolVersion: PROTOCOL_VERSION,
          sessionId: session.sessionId,
          participantId,
          role: 'HOST',
          isPending: false,
          settings: session.settings,
        });

        if (wasOffline) {
          broadcast(session, { type: 'host_online', sessionId: session.sessionId }, participantId);
        } else if (!hadHost) {
          broadcast(session, { type: 'participant_joined', sessionId: session.sessionId, participant: participantInfo(hostEntry) }, participantId);
        }
        return;
      }

      // Guest: look up this client's guest entry only; a host entry with the
      // same client id belongs to the host role and must not be reused here.
      const existing = findParticipantForClient(session, clientId, false);
      const participantId = existing
        ? existing.id
        : allocateParticipantId(session, clientId, false);
      const reconnecting = Boolean(existing && !existing.ws);
      clearTimer(existing, 'disconnectTimer');

      const isPending = existing ? existing.isPending : Boolean(session.settings.requireHostApprovalToJoin);
      const guestEntry = {
        clientId,
        id: participantId,
        name: displayName,
        isHost: false,
        isPending,
        isConnected: true,
        ws,
        disconnectTimer: null,
      };
      // If another live socket owns this guest identity, retire it.
      if (existing && existing.ws && existing.ws !== ws) {
        try {
          existing.ws.close();
        } catch {
          // ignore
        }
      }
      session.participants.set(participantId, guestEntry);
      currentParticipantId = participantId;
      currentEntry = guestEntry;

      sendJson(ws, {
        type: 'server_welcome',
        protocolVersion: PROTOCOL_VERSION,
        sessionId: session.sessionId,
        participantId,
        role: 'GUEST',
        isPending,
        settings: session.settings,
      });

      if (isPending) {
        if (!reconnecting) {
          sendToHost(session, {
            type: 'join_request',
            sessionId: session.sessionId,
            participant: participantInfo(guestEntry),
          });
        }
      } else if (!reconnecting) {
        broadcast(session, {
          type: 'participant_joined',
          sessionId: session.sessionId,
          participant: participantInfo(guestEntry),
        }, participantId);
      }
      return;
    }

    if (!currentSession || !currentParticipantId || currentSession.ended) return;

    switch (msg.type) {
      case 'room_state':
        if (currentParticipantId === currentSession.hostParticipantId) {
          broadcast(currentSession, { type: 'room_state', state: msg.state }, currentParticipantId, { coalesce: true });
        }
        break;

      case 'control_request':
      case 'add_track_request':
        if (!currentEntry?.isPending) sendToHost(currentSession, msg);
        break;

      case 'join_decision':
        if (currentParticipantId === currentSession.hostParticipantId) {
          const target = currentSession.participants.get(msg.participantId);
          if (target) {
            if (msg.approved) {
              target.isPending = false;
              const info = participantInfo(target);
              sendJson(target.ws, {
                type: 'server_welcome',
                protocolVersion: PROTOCOL_VERSION,
                sessionId: currentSession.sessionId,
                participantId: target.id,
                role: 'GUEST',
                isPending: false,
                settings: currentSession.settings,
              });
              broadcast(currentSession, { type: 'participant_joined', sessionId: currentSession.sessionId, participant: info });
            } else {
              sendServerError(target.ws, currentSession.sessionId, 'Join rejected', 'JOIN_REJECTED');
              clearTimer(target, 'disconnectTimer');
              currentSession.participants.delete(target.id);
              if (target.ws) target.ws.close();
            }
          }
        }
        break;

      case 'host_transfer':
        if (currentParticipantId === currentSession.hostParticipantId && currentSession.participants.has(msg.participantId)) {
          const oldHost = currentSession.participants.get(currentParticipantId);
          const newHost = currentSession.participants.get(msg.participantId);
          if (oldHost && newHost.ws) {
            oldHost.isHost = false;
            newHost.isHost = true;
            currentSession.hostWs = newHost.ws;
            currentSession.hostParticipantId = newHost.id;
            broadcast(currentSession, { type: 'host_transferred', sessionId: currentSession.sessionId, participantId: newHost.id });
          }
        }
        break;

      case 'kick':
      case 'ban':
        if (currentParticipantId === currentSession.hostParticipantId) {
          const target = currentSession.participants.get(msg.participantId);
          if (target) {
            sendServerError(target.ws, currentSession.sessionId, msg.reason || 'Removed by host', msg.type === 'ban' ? 'BANNED' : 'KICKED');
            clearTimer(target, 'disconnectTimer');
            currentSession.participants.delete(target.id);
            if (target.ws) target.ws.close();
            broadcast(currentSession, {
              type: 'participant_left',
              sessionId: currentSession.sessionId,
              participantId: target.id,
              reason: msg.type === 'ban' ? 'Banned' : 'Kicked',
            });
          }
        }
        break;

      case 'heartbeat_ping':
        sendJson(ws, {
          type: 'heartbeat_pong',
          sessionId: currentSession.sessionId,
          pingId: msg.pingId,
          clientElapsedRealtimeMs: msg.clientElapsedRealtimeMs,
          serverElapsedRealtimeMs: Math.floor(process.uptime() * 1000),
        });
        break;

      case 'client_leave':
        if (msg.participantId && msg.participantId !== currentParticipantId) break;
        if (currentParticipantId === currentSession.hostParticipantId) {
          endSession(currentSession, 'Host ended the session', 'HOST_ENDED');
        } else {
          clearTimer(currentEntry, 'disconnectTimer');
          currentSession.participants.delete(currentParticipantId);
          broadcast(currentSession, {
            type: 'participant_left',
            sessionId: currentSession.sessionId,
            participantId: currentParticipantId,
            reason: 'Left',
          });
        }
        try {
          ws.close();
        } catch {
          // ignore
        }
        break;
    }
  });

  ws.on('close', () => {
    const session = currentSession;
    if (!session || session.ended || !currentParticipantId) return;
    const entry = session.participants.get(currentParticipantId);
    // Ignore sockets that were already replaced by a newer connection.
    if (!entry || entry.ws !== ws) return;

    if (currentParticipantId === session.hostParticipantId) {
      session.hostWs = null;
      entry.ws = null;
      entry.isConnected = false;
      if (session.hostOfflineSince === null) {
        session.hostOfflineSince = Date.now();
        broadcast(session, {
          type: 'host_offline',
          sessionId: session.sessionId,
          graceMs: SESSION_GRACE_MS,
        });
      }
      clearTimer(session, 'hostOfflineTimer');
      session.hostOfflineTimer = setTimeout(() => {
        session.hostOfflineTimer = null;
        if (session.ended || session.hostOfflineSince === null) return;
        endSession(session, 'Host ended the session', 'HOST_ENDED');
      }, SESSION_GRACE_MS);
      if (typeof session.hostOfflineTimer.unref === 'function') session.hostOfflineTimer.unref();
    } else {
      entry.ws = null;
      entry.isConnected = false;
      scheduleGuestCleanup(session, entry);
    }
  });
});

function participantInfo(entry) {
  return {
    id: entry.id,
    name: entry.name,
    isHost: entry.isHost,
    isPending: entry.isPending,
    isConnected: entry.isConnected,
  };
}

// Keep timeouts well above the 25s client ping interval
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`YumaPlayer relay listening on port ${PORT}`);
  });
}

module.exports = {
  app,
  server,
  sessions,
  endSession,
  sendLatest,
  PROTOCOL_VERSION,
  SESSION_GRACE_MS,
};
