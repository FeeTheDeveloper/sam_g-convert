import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../src/session.js';
import { AccountConnector, NotLoggedInError, OriginNotAllowedError } from '../src/connector.js';

const cred = { scheme: 'bearer', value: 'tok123', origin: 'https://app.example.com' };

function setup(now = () => 0) {
  const sessions = new SessionStore({ heartbeatTtlMs: 1000, now });
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  const connector = new AccountConnector({ sessions, fetch: fakeFetch });
  return { sessions, connector, calls };
}

test('attaches the live bearer credential and resolves relative paths', async () => {
  const { sessions, connector, calls } = setup();
  sessions.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });

  const body = await connector.json('dev1', '/api/me');
  assert.deepEqual(body, { ok: true });
  assert.equal(calls[0].url, 'https://app.example.com/api/me');
  assert.equal(calls[0].init.headers.get('authorization'), 'Bearer tok123');
});

test('forwards a cookie credential as the Cookie header', async () => {
  const { sessions, connector, calls } = setup();
  sessions.register({
    deviceId: 'dev1',
    accountId: 'acct1',
    credential: { scheme: 'cookie', value: 'sid=abc; csrf=xyz', origin: 'https://app.example.com' },
  });
  await connector.request('dev1', '/api/data');
  assert.equal(calls[0].init.headers.get('cookie'), 'sid=abc; csrf=xyz');
});

test('throws NotLoggedInError when there is no live session', async () => {
  const { connector } = setup();
  await assert.rejects(() => connector.request('dev1', '/api/me'), NotLoggedInError);
});

test('throws once the session goes stale (user logged out)', async () => {
  let t = 0;
  const { sessions, connector } = setup(() => t);
  sessions.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  assert.ok(connector.isConnected('dev1'));
  t = 5000; // TTL lapsed
  assert.equal(connector.isConnected('dev1'), false);
  await assert.rejects(() => connector.request('dev1', '/api/me'), NotLoggedInError);
});

test('pins requests to the connected account origin', async () => {
  const { sessions, connector } = setup();
  sessions.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  await assert.rejects(
    () => connector.request('dev1', 'https://evil.example.net/steal'),
    OriginNotAllowedError,
  );
});

test('active agent use counts as a heartbeat', async () => {
  let t = 0;
  const { sessions, connector } = setup(() => t);
  sessions.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  t = 900;
  await connector.request('dev1', '/api/me'); // refreshes lastSeenAt
  t = 1500; // would have been dead without the refresh
  assert.ok(connector.isConnected('dev1'));
});

test('a 401 from the site revokes the local session', async () => {
  const sessions = new SessionStore({ heartbeatTtlMs: 1000, now: () => 0 });
  const connector = new AccountConnector({
    sessions,
    fetch: async () => new Response('nope', { status: 401 }),
  });
  sessions.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  await assert.rejects(() => connector.json('dev1', '/api/me'));
  assert.equal(connector.isConnected('dev1'), false);
});
