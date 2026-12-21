/*
 * YumaPlayer (2026) | GPL-3.0 License | Contributors: see git history
 *
 * Relay protocol v2 integration tests: handshake/protocol rejection, host
 * offline grace + reconnect, latest-wins room_state forwarding, explicit
 * client_leave, approval flow and backpressure coalescing.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

const TOKEN = 'relay-test-token';
process.env.TOGETHER_BEARER_TOKEN = TOKEN;
process.env.TOGETHER_SESSION_GRACE_MS = '300';

const { server, sessions, sendLatest } = require('../server.js');

let baseUrl = '';

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createSession(settings) {
  const res = await fetch(`${baseUrl}/v1/together/sessions`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ hostDisplayName: 'Host', settings }),
  });
  assert.equal(res.status, 200);
  return res.json();
}

function openClient(wsUrl) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}?token=${encodeURIComponent(TOKEN)}`);
    const messages = [];
    const waiters = [];

    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      const index = waiters.findIndex((waiter) => waiter.predicate(msg));
      if (index >= 0) {
        const waiter = waiters.splice(index, 1)[0];
        clearTimeout(waiter.timer);
        waiter.resolve(msg);
      } else {
        messages.push(msg);
      }
    });
    ws.on('error', reject);
    ws.on('open', () => {
      resolve({
        ws,
        messages,
        send(obj) {
          ws.send(JSON.stringify(obj));
        },
        waitFor(predicate, timeoutMs = 2000) {
          const index = messages.findIndex(predicate);
          if (index >= 0) return Promise.resolve(messages.splice(index, 1)[0]);
          return new Promise((resolveWaiter, rejectWaiter) => {
            const waiter = { predicate, resolve: resolveWaiter };
            waiter.timer = setTimeout(() => {
              const at = waiters.indexOf(waiter);
              if (at >= 0) waiters.splice(at, 1);
              rejectWaiter(new Error(`timed out waiting for message; buffered: ${JSON.stringify(messages)}`));
            }, timeoutMs);
            waiters.push(waiter);
          });
        },
        close() {
          if (ws.readyState === WebSocket.CLOSED) return Promise.resolve();
          return new Promise((resolveClose) => {
            ws.once('close', resolveClose);
            ws.close();
          });
        },
      });
    });
  });
}

function hello(sessionId, sessionKey, clientId, displayName, protocolVersion = 2) {
  return {
    type: 'client_hello',
    protocolVersion,
    sessionId,
    sessionKey,
    clientId,
    displayName,
  };
}

test.before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  baseUrl = `http://127.0.0.1:${address.port}`;
});

test.after(async () => {
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
});

test('health endpoint reports ok', async () => {
  const res = await fetch(`${baseUrl}/healthz`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
});

test('CORS preflight and browser-origin REST calls are allowed', async () => {
  const origin = 'https://xpui.app.spotify.com';
  const preflight = await fetch(`${baseUrl}/v1/together/sessions`, {
    method: 'OPTIONS',
    headers: {
      Origin: origin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'authorization,content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
  assert.match(preflight.headers.get('access-control-allow-headers') || '', /Authorization/i);
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /POST/);

  const created = await fetch(`${baseUrl}/v1/together/sessions`, {
    method: 'POST',
    headers: {
      Origin: origin,
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ hostDisplayName: 'Browser Host' }),
  });
  assert.equal(created.status, 200);
  assert.equal(created.headers.get('access-control-allow-origin'), origin);
  const body = await created.json();
  assert.equal(typeof body.sessionId, 'string');
  assert.equal(typeof body.code, 'string');
});

test('rejects protocol v1 clients with a clear PROTOCOL_MISMATCH error', async () => {
  const created = await createSession();
  const client = await openClient(created.wsUrl);
  client.send(hello(created.sessionId, created.guestKey, 'old-guest', 'Old', 1));
  const error = await client.waitFor((m) => m.type === 'server_error');
  assert.equal(error.code, 'PROTOCOL_MISMATCH');
  assert.match(error.message, /Unsupported protocol version 2 \(client sent 1\)/);
  await wait(50);
  assert.notEqual(client.ws.readyState, WebSocket.OPEN);
});

test('host/guest relay, heartbeat clock, host offline grace and host_online', async () => {
  const created = await createSession();
  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'host-1', 'Host'));
  const hostWelcome = await host.waitFor((m) => m.type === 'server_welcome');
  assert.equal(hostWelcome.role, 'HOST');
  assert.equal(hostWelcome.protocolVersion, 2);

  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'guest-1', 'Guest'));
  const guestWelcome = await guest.waitFor((m) => m.type === 'server_welcome');
  assert.equal(guestWelcome.role, 'GUEST');
  assert.equal(guestWelcome.isPending, false);
  await host.waitFor((m) => m.type === 'participant_joined' && m.participant.id === 'guest-1');

  host.send({ type: 'heartbeat_ping', pingId: 'p1', clientElapsedRealtimeMs: 123 });
  const pong = await host.waitFor((m) => m.type === 'heartbeat_pong');
  assert.equal(pong.pingId, 'p1');
  assert.equal(pong.clientElapsedRealtimeMs, 123);
  assert.ok(typeof pong.serverElapsedRealtimeMs === 'number' && pong.serverElapsedRealtimeMs >= 0);

  const state = {
    sessionId: created.sessionId,
    hostId: 'host-1',
    queue: [],
    currentIndex: 0,
    isPlaying: true,
    positionMs: 2500,
    revision: 4,
    sentAtServerMs: 1000,
    windowStartIndex: 0,
  };
  host.send({ type: 'room_state', state });
  const relayed = await guest.waitFor((m) => m.type === 'room_state');
  assert.deepEqual(relayed.state, state);

  guest.send({ type: 'control_request', sessionId: created.sessionId, action: { type: 'pause' } });
  const control = await host.waitFor((m) => m.type === 'control_request');
  assert.deepEqual(control.action, { type: 'pause' });

  // Host socket drops: guests keep the session alive during the grace window.
  await host.close();
  const offline = await guest.waitFor((m) => m.type === 'host_offline');
  assert.equal(offline.graceMs, 300);
  assert.equal(sessions.has(created.sessionId), true);

  // Host reconnects with the same clientId inside grace: welcome + host_online.
  const host2 = await openClient(created.wsUrl);
  host2.send(hello(created.sessionId, created.hostKey, 'host-1', 'Host'));
  const welcome2 = await host2.waitFor((m) => m.type === 'server_welcome');
  assert.equal(welcome2.participantId, 'host-1');
  const online = await guest.waitFor((m) => m.type === 'host_online');
  assert.equal(online.sessionId, created.sessionId);
  // A reconnect is not a fresh join.
  assert.equal(guest.messages.some((m) => m.type === 'participant_joined' && m.participant.id === 'host-1'), false);

  const nextState = { ...state, revision: 5, sentAtServerMs: 2000, positionMs: 4000 };
  host2.send({ type: 'room_state', state: nextState });
  const relayedNext = await guest.waitFor((m) => m.type === 'room_state');
  assert.equal(relayedNext.state.revision, 5);

  await guest.close();
  await host2.close();
});

test('duplicate host hello retires the old socket without host_offline', async () => {
  const created = await createSession();
  const host1 = await openClient(created.wsUrl);
  host1.send(hello(created.sessionId, created.hostKey, 'host-1', 'Host'));
  await host1.waitFor((m) => m.type === 'server_welcome');
  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'guest-1', 'Guest'));
  await guest.waitFor((m) => m.type === 'server_welcome');

  const host2 = await openClient(created.wsUrl);
  host2.send(hello(created.sessionId, created.hostKey, 'host-1', 'Host'));
  await host2.waitFor((m) => m.type === 'server_welcome');
  await wait(100);
  assert.equal(guest.messages.some((m) => m.type === 'host_offline'), false);

  await guest.close();
  await host2.close();
});

test('host offline past grace ends the session for guests', async () => {
  const created = await createSession();
  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'host-grace', 'Host'));
  await host.waitFor((m) => m.type === 'server_welcome');
  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'guest-grace', 'Guest'));
  await guest.waitFor((m) => m.type === 'server_welcome');

  await host.close();
  await guest.waitFor((m) => m.type === 'host_offline');
  const ended = await guest.waitFor((m) => m.type === 'server_error' && m.code === 'HOST_ENDED', 2000);
  assert.equal(ended.code, 'HOST_ENDED');
  assert.equal(sessions.has(created.sessionId), false);
  await guest.close();
});

test('client_leave removes a guest immediately and ends the room when host leaves', async () => {
  const created = await createSession();
  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'host-leave', 'Host'));
  await host.waitFor((m) => m.type === 'server_welcome');
  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'guest-leave', 'Guest'));
  await guest.waitFor((m) => m.type === 'server_welcome');
  await host.waitFor((m) => m.type === 'participant_joined' && m.participant.id === 'guest-leave');

  guest.send({ type: 'client_leave', sessionId: created.sessionId, participantId: 'guest-leave' });
  const left = await host.waitFor((m) => m.type === 'participant_left' && m.participantId === 'guest-leave');
  assert.equal(left.reason, 'Left');
  assert.equal(sessions.has(created.sessionId), true);
  await wait(50);
  // No lingering guest cleanup timer fires a second participant_left.
  assert.equal(host.messages.some((m) => m.type === 'participant_left'), false);

  // A second guest verifies host client_leave tears the room down.
  const guest2 = await openClient(created.wsUrl);
  guest2.send(hello(created.sessionId, created.guestKey, 'guest-leave-2', 'Guest 2'));
  await guest2.waitFor((m) => m.type === 'server_welcome');
  host.send({ type: 'client_leave', sessionId: created.sessionId, participantId: 'host-leave' });
  const ended = await guest2.waitFor((m) => m.type === 'server_error' && m.code === 'HOST_ENDED');
  assert.equal(ended.code, 'HOST_ENDED');
  assert.equal(sessions.has(created.sessionId), false);
  await host.close();
  await guest2.close();
});

test('guest with the same client id as the host joins without disconnecting the host', async () => {
  const created = await createSession();
  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'shared-client', 'Host'));
  const hostWelcome = await host.waitFor((m) => m.type === 'server_welcome');
  assert.equal(hostWelcome.participantId, 'shared-client');

  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'shared-client', 'Guest'));
  const guestWelcome = await guest.waitFor((m) => m.type === 'server_welcome');
  assert.notEqual(guestWelcome.participantId, hostWelcome.participantId);

  const joined = await host.waitFor(
    (m) => m.type === 'participant_joined' && m.participant.id === guestWelcome.participantId,
  );
  assert.equal(joined.participant.name, 'Guest');
  assert.equal(joined.participant.isHost, false);
  await wait(50);
  assert.equal(host.ws.readyState, WebSocket.OPEN);
  assert.equal(host.messages.some((m) => m.type === 'server_error'), false);

  const state = {
    sessionId: created.sessionId,
    hostId: hostWelcome.participantId,
    participants: [joined.participant],
    revision: 7,
    sentAtServerMs: 1000,
  };
  host.send({ type: 'room_state', state });
  const relayed = await guest.waitFor((m) => m.type === 'room_state');
  assert.equal(relayed.state.revision, 7);
  assert.equal(relayed.state.hostId, hostWelcome.participantId);

  // The guest keeps its namespaced id across reconnects.
  await guest.close();
  const guest2 = await openClient(created.wsUrl);
  guest2.send(hello(created.sessionId, created.guestKey, 'shared-client', 'Guest'));
  const guestWelcome2 = await guest2.waitFor((m) => m.type === 'server_welcome');
  assert.equal(guestWelcome2.participantId, guestWelcome.participantId);

  await host.close();
  await guest2.close();
});

test('host joining after a guest with the same client id still gets a distinct id', async () => {
  const created = await createSession();
  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'shared-client', 'Guest'));
  const guestWelcome = await guest.waitFor((m) => m.type === 'server_welcome');
  assert.equal(guestWelcome.participantId, 'shared-client');

  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'shared-client', 'Host'));
  const hostWelcome = await host.waitFor((m) => m.type === 'server_welcome');
  assert.notEqual(hostWelcome.participantId, guestWelcome.participantId);

  const joined = await guest.waitFor(
    (m) => m.type === 'participant_joined' && m.participant.id === hostWelcome.participantId,
  );
  assert.equal(joined.participant.isHost, true);
  assert.equal(guest.messages.some((m) => m.type === 'server_error'), false);

  const state = { sessionId: created.sessionId, hostId: hostWelcome.participantId, revision: 8 };
  host.send({ type: 'room_state', state });
  const relayed = await guest.waitFor((m) => m.type === 'room_state');
  assert.equal(relayed.state.revision, 8);
  assert.equal(relayed.state.hostId, hostWelcome.participantId);

  await guest.close();
  await host.close();
});

test('pending guests need host approval before joining', async () => {
  const created = await createSession({ requireHostApprovalToJoin: true });
  const host = await openClient(created.wsUrl);
  host.send(hello(created.sessionId, created.hostKey, 'host-approve', 'Host'));
  await host.waitFor((m) => m.type === 'server_welcome');

  const guest = await openClient(created.wsUrl);
  guest.send(hello(created.sessionId, created.guestKey, 'guest-approve', 'Guest'));
  const welcome = await guest.waitFor((m) => m.type === 'server_welcome');
  assert.equal(welcome.isPending, true);
  const request = await host.waitFor((m) => m.type === 'join_request');
  assert.equal(request.participant.id, 'guest-approve');

  // Pending guests cannot relay room control to the host.
  guest.send({ type: 'control_request', sessionId: created.sessionId, action: { type: 'play' } });
  await wait(50);
  assert.equal(host.messages.some((m) => m.type === 'control_request'), false);

  host.send({ type: 'join_decision', sessionId: created.sessionId, participantId: 'guest-approve', approved: true });
  const approvedWelcome = await guest.waitFor((m) => m.type === 'server_welcome' && m.isPending === false);
  assert.equal(approvedWelcome.role, 'GUEST');
  await host.waitFor((m) => m.type === 'participant_joined' && m.participant.id === 'guest-approve');

  await guest.close();
  await host.close();
});

test('sendLatest coalesces room_state to the newest frame under backpressure', async () => {
  const sent = [];
  let pendingCallback = null;
  const fakeWs = {
    readyState: WebSocket.OPEN,
    bufferedAmount: 0,
    send(payload, callback) {
      sent.push(payload);
      pendingCallback = callback;
    },
  };

  sendLatest(fakeWs, { n: 1 });
  sendLatest(fakeWs, { n: 2 });
  sendLatest(fakeWs, { n: 3 });
  assert.deepEqual(sent, ['{"n":1}']);
  // Intermediate frame 2 is overwritten by the newest frame 3.
  pendingCallback();
  assert.deepEqual(sent, ['{"n":1}', '{"n":3}']);
  pendingCallback(); // frame 3 finished sending, socket is idle again

  // Congested socket defers until it drains, keeping only the latest frame.
  fakeWs.bufferedAmount = 128 * 1024;
  sendLatest(fakeWs, { n: 4 });
  sendLatest(fakeWs, { n: 5 });
  assert.deepEqual(sent, ['{"n":1}', '{"n":3}']);
  fakeWs.bufferedAmount = 0;
  await wait(100);
  assert.equal(sent.length, 3);
  assert.equal(JSON.parse(sent[2]).n, 5);
  pendingCallback();
});
