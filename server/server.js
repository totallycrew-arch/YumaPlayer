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
 */

const express = require('express');
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const crypto = require('crypto');

const PORT = process.env.PORT || 8080;
const ACCESS_TOKEN = process.env.TOGETHER_BEARER_TOKEN;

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
    participants: new Map(), // participantId -> { ws, id, name, isHost, isPending }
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
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

function broadcast(session, obj, excludeId = null) {
  for (const [pid, p] of session.participants.entries()) {
    if (pid !== excludeId && !p.isPending) sendJson(p.ws, obj);
  }
}

// 3. WebSocket Relay
wss.on('connection', (ws) => {
  let currentSession = null;
  let currentParticipantId = null;

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }

    if (msg.type === 'client_hello') {
      const session = sessions.get(msg.sessionId);
      if (!session) {
        sendJson(ws, { type: 'server_error', message: 'Session not found', code: 'NOT_FOUND' });
        return ws.close();
      }

      const isHost = msg.sessionKey === session.hostKey;
      const isGuest = msg.sessionKey === session.guestKey;
      if (!isHost && !isGuest) {
        sendJson(ws, { type: 'server_error', sessionId: session.sessionId, message: 'Invalid sessionKey' });
        return ws.close();
      }

      const participantId = msg.clientId || crypto.randomUUID();
      const isPending = !isHost && Boolean(session.settings.requireHostApprovalToJoin);

      currentSession = session;
      currentParticipantId = participantId;

      const participantInfo = {
        id: participantId,
        name: msg.displayName || (isHost ? 'Host' : 'Guest'),
        isHost,
        isPending,
        isConnected: true,
      };

      session.participants.set(participantId, { ws, ...participantInfo });
      if (isHost) {
        session.hostWs = ws;
        session.hostParticipantId = participantId;
      }

      sendJson(ws, {
        type: 'server_welcome',
        protocolVersion: 1,
        sessionId: session.sessionId,
        participantId,
        role: isHost ? 'HOST' : 'GUEST',
        isPending,
        settings: session.settings,
      });

      if (isPending) {
        sendJson(session.hostWs, { type: 'join_request', sessionId: session.sessionId, participant: participantInfo });
      } else {
        broadcast(session, { type: 'participant_joined', sessionId: session.sessionId, participant: participantInfo }, participantId);
      }
      return;
    }

    if (!currentSession || !currentParticipantId) return;

    switch (msg.type) {
      case 'room_state':
        if (currentParticipantId === currentSession.hostParticipantId) {
          broadcast(currentSession, { type: 'room_state', state: msg.state }, currentParticipantId);
        }
        break;

      case 'control_request':
      case 'add_track_request':
        sendJson(currentSession.hostWs, msg);
        break;

      case 'join_decision':
        if (currentParticipantId === currentSession.hostParticipantId) {
          const target = currentSession.participants.get(msg.participantId);
          if (target) {
            if (msg.approved) {
              target.isPending = false;
              const info = { id: target.id, name: target.name, isHost: false, isPending: false, isConnected: true };
              sendJson(target.ws, {
                type: 'server_welcome',
                protocolVersion: 1,
                sessionId: currentSession.sessionId,
                participantId: target.id,
                role: 'GUEST',
                isPending: false,
                settings: currentSession.settings,
              });
              broadcast(currentSession, { type: 'participant_joined', sessionId: currentSession.sessionId, participant: info });
            } else {
              sendJson(target.ws, { type: 'server_error', sessionId: currentSession.sessionId, message: 'Join rejected' });
              target.ws.close();
            }
          }
        }
        break;

      case 'host_transfer':
        if (currentParticipantId === currentSession.hostParticipantId && currentSession.participants.has(msg.participantId)) {
          const oldHost = currentSession.participants.get(currentParticipantId);
          const newHost = currentSession.participants.get(msg.participantId);
          if (oldHost) oldHost.isHost = false;
          newHost.isHost = true;
          currentSession.hostWs = newHost.ws;
          currentSession.hostParticipantId = newHost.id;
          broadcast(currentSession, { type: 'host_transferred', sessionId: currentSession.sessionId, participantId: newHost.id });
        }
        break;

      case 'kick':
      case 'ban':
        if (currentParticipantId === currentSession.hostParticipantId) {
          const target = currentSession.participants.get(msg.participantId);
          if (target) {
            sendJson(target.ws, { type: 'server_error', sessionId: currentSession.sessionId, message: msg.reason || 'Removed by host' });
            target.ws.close();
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
        ws.close();
        break;
    }
  });

  ws.on('close', () => {
    if (!currentSession || !currentParticipantId) return;
    currentSession.participants.delete(currentParticipantId);
    broadcast(currentSession, {
      type: 'participant_left',
      sessionId: currentSession.sessionId,
      participantId: currentParticipantId,
      reason: 'Disconnected',
    });
    if (currentParticipantId === currentSession.hostParticipantId) {
      for (const [, p] of currentSession.participants.entries()) {
        sendJson(p.ws, { type: 'server_error', sessionId: currentSession.sessionId, message: 'Host ended the session' });
        p.ws.close();
      }
      sessions.delete(currentSession.sessionId);
    }
  });
});

// Keep timeouts well above the 25s client ping interval
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

server.listen(PORT, () => {
  console.log(`YumaPlayer relay listening on port ${PORT}`);
});
