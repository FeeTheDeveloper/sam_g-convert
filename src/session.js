import { randomUUID } from 'node:crypto';

/**
 * @typedef {Object} SessionCredential
 * @property {'bearer'|'cookie'} scheme   How the website authenticates requests.
 * @property {string} value               The bearer token or raw Cookie header captured from the live session.
 * @property {string} [origin]            The website origin the credential is valid for, e.g. "https://app.example.com".
 */

/**
 * @typedef {Object} LiveSession
 * @property {string} id                  Connector-internal session id.
 * @property {string} deviceId            Stable id for the device the user is logged in on.
 * @property {string} accountId           The website account this session belongs to (as reported by the site).
 * @property {SessionCredential} credential
 * @property {number} capturedAt          ms epoch when the session was captured.
 * @property {number} lastSeenAt          ms epoch of the most recent heartbeat.
 * @property {number} expiresAt           ms epoch after which the credential is considered dead.
 */

/**
 * Holds the user's *live* authenticated session and enforces that the agent may
 * only use it while the user is actually logged in on their device.
 *
 * Access is bound three ways and any one failing revokes it:
 *   1. Device binding  — a session is tied to the deviceId that produced it.
 *   2. Heartbeat / TTL — the browser must keep sending heartbeats while the user
 *                        stays logged in; if they stop (logout, tab closed,
 *                        device offline) the session goes stale.
 *   3. Explicit revoke — logout events and manual revocation kill it immediately.
 *
 * No long-lived passwords are ever stored — only the short-lived credential the
 * browser already holds for the logged-in session, and only in memory.
 */
export class SessionStore {
  /**
   * @param {Object} [opts]
   * @param {number} [opts.heartbeatTtlMs] Max time without a heartbeat before a session is stale. Default 90s.
   * @param {() => number} [opts.now]      Clock injection for tests.
   */
  constructor(opts = {}) {
    this.heartbeatTtlMs = opts.heartbeatTtlMs ?? 90_000;
    this._now = opts.now ?? Date.now;
    /** @type {Map<string, LiveSession>} keyed by deviceId */
    this._byDevice = new Map();
  }

  /**
   * Register (or refresh) the live session captured from a logged-in browser.
   * @param {Object} input
   * @param {string} input.deviceId
   * @param {string} input.accountId
   * @param {SessionCredential} input.credential
   * @param {number} [input.expiresAt]  ms epoch; defaults to now + heartbeatTtlMs.
   * @returns {LiveSession}
   */
  register({ deviceId, accountId, credential, expiresAt }) {
    if (!deviceId) throw new Error('deviceId is required');
    if (!accountId) throw new Error('accountId is required');
    assertCredential(credential);

    const now = this._now();
    const existing = this._byDevice.get(deviceId);
    // Re-registering for a different account on the same device replaces the old one.
    const session = {
      id: existing && existing.accountId === accountId ? existing.id : randomUUID(),
      deviceId,
      accountId,
      credential,
      capturedAt: existing && existing.accountId === accountId ? existing.capturedAt : now,
      lastSeenAt: now,
      expiresAt: expiresAt ?? now + this.heartbeatTtlMs,
    };
    this._byDevice.set(deviceId, session);
    return session;
  }

  /**
   * Record that the user is still logged in on this device.
   * @param {string} deviceId
   * @param {number} [expiresAt] optional refreshed credential expiry.
   * @returns {boolean} true if a live session was refreshed.
   */
  heartbeat(deviceId, expiresAt) {
    const session = this._byDevice.get(deviceId);
    if (!session) return false;
    const now = this._now();
    session.lastSeenAt = now;
    if (expiresAt) session.expiresAt = expiresAt;
    else session.expiresAt = Math.max(session.expiresAt, now + this.heartbeatTtlMs);
    return true;
  }

  /**
   * Return the session for a device only if it is currently usable.
   * @param {string} deviceId
   * @returns {LiveSession | null}
   */
  getLive(deviceId) {
    const session = this._byDevice.get(deviceId);
    if (!session) return null;
    if (!this.isLive(session)) {
      this._byDevice.delete(deviceId);
      return null;
    }
    return session;
  }

  /** @param {LiveSession} session */
  isLive(session) {
    const now = this._now();
    if (now >= session.expiresAt) return false;
    if (now - session.lastSeenAt > this.heartbeatTtlMs) return false;
    return true;
  }

  /**
   * Revoke access for a device (e.g. on logout). Idempotent.
   * @param {string} deviceId
   * @returns {boolean} true if something was revoked.
   */
  revoke(deviceId) {
    return this._byDevice.delete(deviceId);
  }

  /** Drop every session that is no longer live. Returns the count removed. */
  sweep() {
    let removed = 0;
    for (const [deviceId, session] of this._byDevice) {
      if (!this.isLive(session)) {
        this._byDevice.delete(deviceId);
        removed++;
      }
    }
    return removed;
  }

  /** Non-sensitive view of currently live sessions, for status/inspection. */
  list() {
    const out = [];
    for (const session of this._byDevice.values()) {
      if (!this.isLive(session)) continue;
      out.push({
        id: session.id,
        deviceId: session.deviceId,
        accountId: session.accountId,
        scheme: session.credential.scheme,
        origin: session.credential.origin,
        capturedAt: session.capturedAt,
        lastSeenAt: session.lastSeenAt,
        expiresAt: session.expiresAt,
      });
    }
    return out;
  }
}

/** @param {SessionCredential} credential */
function assertCredential(credential) {
  if (!credential || typeof credential !== 'object') {
    throw new Error('credential is required');
  }
  if (credential.scheme !== 'bearer' && credential.scheme !== 'cookie') {
    throw new Error(`unsupported credential scheme: ${credential.scheme}`);
  }
  if (!credential.value || typeof credential.value !== 'string') {
    throw new Error('credential.value is required');
  }
}
