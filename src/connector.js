/**
 * @typedef {import('./session.js').SessionStore} SessionStore
 * @typedef {import('./session.js').LiveSession} LiveSession
 */

/** Thrown when the agent tries to act but the user is not (or no longer) logged in. */
export class NotLoggedInError extends Error {
  /** @param {string} deviceId */
  constructor(deviceId) {
    super(
      `No live session for device "${deviceId}". The user must be logged in on this device for the agent to have access.`,
    );
    this.name = 'NotLoggedInError';
    this.deviceId = deviceId;
  }
}

/** Thrown when the agent tries to reach an origin the session was not captured for. */
export class OriginNotAllowedError extends Error {
  /** @param {string} requested @param {string} allowed */
  constructor(requested, allowed) {
    super(`Request to "${requested}" is outside the connected account origin "${allowed}".`);
    this.name = 'OriginNotAllowedError';
  }
}

/**
 * AccountConnector is the surface the agent calls. Every request:
 *   - resolves the *live* session for the device (throws if the user logged out),
 *   - attaches the user's own session credential,
 *   - is pinned to the connected account's origin,
 *   - and otherwise passes through untouched — giving the agent the same full
 *     account access the logged-in user has in their browser.
 */
export class AccountConnector {
  /**
   * @param {Object} deps
   * @param {SessionStore} deps.sessions
   * @param {typeof fetch} [deps.fetch]  injectable for tests.
   */
  constructor({ sessions, fetch: fetchImpl }) {
    this._sessions = sessions;
    this._fetch = fetchImpl ?? globalThis.fetch;
    if (typeof this._fetch !== 'function') {
      throw new Error('global fetch is unavailable; pass deps.fetch (Node >= 18 provides fetch)');
    }
  }

  /**
   * Is the agent currently allowed to act on the account for this device?
   * @param {string} deviceId
   */
  isConnected(deviceId) {
    return this._sessions.getLive(deviceId) != null;
  }

  /**
   * The account the agent currently has access to on this device, or null.
   * @param {string} deviceId
   */
  connectedAccount(deviceId) {
    const s = this._sessions.getLive(deviceId);
    return s ? { accountId: s.accountId, origin: s.credential.origin ?? null } : null;
  }

  /**
   * Make an authenticated request against the connected account.
   *
   * @param {string} deviceId
   * @param {string} path        Absolute URL, or a path/relative URL resolved against the session origin.
   * @param {RequestInit} [init]
   * @returns {Promise<Response>}
   */
  async request(deviceId, path, init = {}) {
    const session = this._sessions.getLive(deviceId);
    if (!session) throw new NotLoggedInError(deviceId);

    const url = this._resolveUrl(session, path);

    const headers = new Headers(init.headers ?? {});
    applyCredential(headers, session.credential);
    // Touch the session so active agent use counts as the device being alive.
    this._sessions.heartbeat(deviceId);

    return this._fetch(url, { ...init, headers, redirect: init.redirect ?? 'manual' });
  }

  /**
   * Convenience: request + parse JSON, throwing on non-2xx.
   * @param {string} deviceId
   * @param {string} path
   * @param {RequestInit} [init]
   */
  async json(deviceId, path, init = {}) {
    const res = await this.request(deviceId, path, init);
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Account request failed: ${res.status} ${res.statusText} ${body}`.trim());
      // A 401/403 almost always means the live session died mid-flight.
      if (res.status === 401 || res.status === 403) this._sessions.revoke(deviceId);
      throw err;
    }
    if (res.status === 204) return null;
    return res.json();
  }

  /**
   * @param {LiveSession} session
   * @param {string} path
   * @returns {string}
   */
  _resolveUrl(session, path) {
    const origin = session.credential.origin;
    if (/^https?:\/\//i.test(path)) {
      if (origin) {
        const target = new URL(path);
        if (target.origin !== new URL(origin).origin) {
          throw new OriginNotAllowedError(target.origin, origin);
        }
      }
      return path;
    }
    if (!origin) {
      throw new Error(
        'Session has no origin; call request() with an absolute URL or capture the session origin.',
      );
    }
    return new URL(path, origin).toString();
  }
}

/**
 * @param {Headers} headers
 * @param {import('./session.js').SessionCredential} credential
 */
function applyCredential(headers, credential) {
  if (credential.scheme === 'bearer') {
    headers.set('authorization', `Bearer ${credential.value}`);
  } else if (credential.scheme === 'cookie') {
    headers.set('cookie', credential.value);
  }
}
