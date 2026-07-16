import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionStore } from '../src/session.js';

const cred = { scheme: 'bearer', value: 'tok', origin: 'https://app.example.com' };

test('registers and returns a live session for the device', () => {
  let t = 1000;
  const store = new SessionStore({ heartbeatTtlMs: 100, now: () => t });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  const live = store.getLive('dev1');
  assert.equal(live.accountId, 'acct1');
});

test('access dies once the heartbeat TTL lapses (user logged out / went offline)', () => {
  let t = 0;
  const store = new SessionStore({ heartbeatTtlMs: 100, now: () => t });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  t = 150; // no heartbeat within TTL
  assert.equal(store.getLive('dev1'), null);
});

test('heartbeat keeps the session alive', () => {
  let t = 0;
  const store = new SessionStore({ heartbeatTtlMs: 100, now: () => t });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  t = 80;
  assert.equal(store.heartbeat('dev1'), true);
  t = 150;
  assert.ok(store.getLive('dev1'), 'still live after a heartbeat extended the TTL');
});

test('explicit revoke (logout) removes access immediately', () => {
  const store = new SessionStore({ heartbeatTtlMs: 100, now: () => 0 });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  assert.equal(store.revoke('dev1'), true);
  assert.equal(store.getLive('dev1'), null);
});

test('sessions are device-bound: another device has no access', () => {
  const store = new SessionStore({ heartbeatTtlMs: 100, now: () => 0 });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  assert.equal(store.getLive('dev2'), null);
});

test('expiresAt from the credential is honored even with heartbeats', () => {
  let t = 0;
  const store = new SessionStore({ heartbeatTtlMs: 1000, now: () => t });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred, expiresAt: 50 });
  t = 60;
  assert.equal(store.getLive('dev1'), null, 'dead once the real credential expired');
});

test('rejects malformed credentials', () => {
  const store = new SessionStore();
  assert.throws(() => store.register({ deviceId: 'd', accountId: 'a', credential: {} }));
  assert.throws(() =>
    store.register({ deviceId: 'd', accountId: 'a', credential: { scheme: 'x', value: 'y' } }),
  );
});

test('list exposes no secret material', () => {
  const store = new SessionStore({ now: () => 0 });
  store.register({ deviceId: 'dev1', accountId: 'acct1', credential: cred });
  const [row] = store.list();
  assert.equal(row.accountId, 'acct1');
  assert.equal(row.scheme, 'bearer');
  assert.ok(!('value' in row) && !('credential' in row));
});
