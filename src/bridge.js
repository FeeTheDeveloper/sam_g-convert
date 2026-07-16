import http from 'node:http';
import { timingSafeEqual, randomUUID } from 'node:crypto';
import { SessionStore } from './session.js';
import { AccountConnector } from './connector.js';

/**
 * The bridge is a small localhost-only HTTP server. The browser userscript posts
 * the live session to it while the user is logged in; the agent reads the
 * connector from the same process (or over these same localhost endpoints).
 *
 * Security posture:
 *   - Binds to 127.0.0.1 only — never exposed off the device.
 *   - Every browser->bridge call must carry a shared pairing token, so a random
 *     web page can't push a fake session or read account state.
 *   - Holds credentials in memory only; nothing is persisted to disk.
 *
 * Endpoints (all JSON):
 *   POST /session      { deviceId, accountId, credential, expiresAt? }  -> register live session
 *   POST /heartbeat    { deviceId, expiresAt? }                          -> keep it alive
 *   POST /logout       { deviceId }                                      -> revoke immediately
 *   GET  /status                                                         -> live sessions (non-sensitive)
 */
export function createBridge(opts = {}) {
  const pairingToken = opts.pairingToken ?? randomUUID();
  const sessions = opts.sessions ?? new SessionStore({ heartbeatTtlMs: opts.heartbeatTtlMs });
  const connector = opts.connector ?? new AccountConnector({ sessions });
  const allowedOrigins = opts.allowedOrigins ?? null; // e.g. ["https://app.example.com"]

  const server = http.createServer(async (req, res) => {
    try {
      // CORS: only the site origin(s) we connect to may talk to the bridge from a browser.
      const origin = req.headers.origin;
      if (origin && allowedOrigins && !allowedOrigins.includes(origin)) {
        return send(res, 403, { error: 'origin not allowed' });
      }
      if (origin) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'content-type, x-pairing-token');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      }
      if (req.method === 'OPTIONS') return send(res, 204, null);

      const url = new URL(req.url, 'http://127.0.0.1');

      if (req.method === 'GET' && url.pathname === '/status') {
        if (!authorized(req, pairingToken)) return send(res, 401, { error: 'unauthorized' });
        return send(res, 200, { sessions: sessions.list() });
      }

      if (req.method === 'POST' && url.pathname === '/session') {
        if (!authorized(req, pairingToken)) return send(res, 401, { error: 'unauthorized' });
        const body = await readJson(req);
        const session = sessions.register({
          deviceId: body.deviceId,
          accountId: body.accountId,
          credential: body.credential,
          expiresAt: body.expiresAt,
        });
        return send(res, 200, { ok: true, sessionId: session.id, accountId: session.accountId });
      }

      if (req.method === 'POST' && url.pathname === '/heartbeat') {
        if (!authorized(req, pairingToken)) return send(res, 401, { error: 'unauthorized' });
        const body = await readJson(req);
        const alive = sessions.heartbeat(body.deviceId, body.expiresAt);
        return send(res, alive ? 200 : 404, { alive });
      }

      if (req.method === 'POST' && url.pathname === '/logout') {
        if (!authorized(req, pairingToken)) return send(res, 401, { error: 'unauthorized' });
        const body = await readJson(req);
        const revoked = sessions.revoke(body.deviceId);
        return send(res, 200, { revoked });
      }

      return send(res, 404, { error: 'not found' });
    } catch (err) {
      return send(res, 400, { error: String(err && err.message ? err.message : err) });
    }
  });

  return { server, sessions, connector, pairingToken };
}

/** @param {http.IncomingMessage} req @param {string} token */
function authorized(req, token) {
  const provided = req.headers['x-pairing-token'];
  if (typeof provided !== 'string') return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(token);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/** @param {http.IncomingMessage} req */
function readJson(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 256 * 1024) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      data += chunk;
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

/** @param {http.ServerResponse} res @param {number} status @param {any} body */
function send(res, status, body) {
  if (body === null) {
    res.writeHead(status);
    res.end();
    return;
  }
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(json);
}
