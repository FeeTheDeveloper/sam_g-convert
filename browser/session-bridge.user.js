// ==UserScript==
// @name         Account Session Bridge
// @namespace    sam_g-convert
// @version      0.1.0
// @description  While you are logged in on this device, hand your live session to the local agent bridge so an agent can act on your account. Access dies when you log out.
// @match        https://app.example.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

/*
 * HOW THIS WORKS
 * --------------
 * This runs *inside* the site, in your logged-in browser, on your device. It reads
 * the session credential your browser already holds and forwards it to the bridge
 * running on 127.0.0.1. It keeps the session alive with heartbeats and revokes it
 * the moment you log out or leave. Nothing is sent anywhere except localhost.
 *
 * CONFIGURE THESE for your site before use.
 */
(function () {
  'use strict';

  const CONFIG = {
    bridgeUrl: 'http://127.0.0.1:8787',
    // Must match BRIDGE_TOKEN printed by the bridge on startup.
    pairingToken: 'PASTE_PAIRING_TOKEN_HERE',
    origin: location.origin,

    // How the agent should authenticate to this site's API.
    // 'cookie' reuses document.cookie; 'bearer' pulls a token from storage.
    scheme: 'cookie',
    // For 'bearer': where the site keeps its access token.
    bearerTokenKey: 'access_token',
    bearerTokenSource: () => localStorage.getItem(CONFIG.bearerTokenKey),

    // Return the current account id, or null when logged out. Adapt to your site.
    getAccountId: () =>
      (window.__USER__ && window.__USER__.id) ||
      localStorage.getItem('account_id') ||
      null,

    heartbeatMs: 30_000,
  };

  // A stable-per-device id so the bridge can bind the session to this device.
  const deviceId = getDeviceId();

  function getDeviceId() {
    const KEY = 'agent_bridge_device_id';
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = (crypto.randomUUID && crypto.randomUUID()) || String(Date.now()) + Math.random();
      localStorage.setItem(KEY, id);
    }
    return id;
  }

  function readCredential() {
    if (CONFIG.scheme === 'bearer') {
      const token = CONFIG.bearerTokenSource();
      if (!token) return null;
      return { scheme: 'bearer', value: token, origin: CONFIG.origin };
    }
    // cookie scheme: the browser sends HttpOnly cookies automatically for
    // same-origin requests, but the bridge lives off-origin, so we forward the
    // JS-visible cookie string. (HttpOnly cookies can't be read here by design.)
    if (!document.cookie) return null;
    return { scheme: 'cookie', value: document.cookie, origin: CONFIG.origin };
  }

  function isLoggedIn() {
    return Boolean(CONFIG.getAccountId()) && Boolean(readCredential());
  }

  async function post(path, body) {
    return fetch(CONFIG.bridgeUrl + path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-pairing-token': CONFIG.pairingToken,
      },
      body: JSON.stringify(body),
    }).catch(() => null);
  }

  async function pushSession() {
    if (!isLoggedIn()) return revoke();
    await post('/session', {
      deviceId,
      accountId: CONFIG.getAccountId(),
      credential: readCredential(),
    });
  }

  async function heartbeat() {
    if (!isLoggedIn()) return revoke();
    await post('/heartbeat', { deviceId });
  }

  async function revoke() {
    await post('/logout', { deviceId });
  }

  // Initial handoff, then keep it alive while the user stays logged in.
  pushSession();
  const timer = setInterval(heartbeat, CONFIG.heartbeatMs);

  // Revoke on logout / navigation away / tab close.
  window.addEventListener('pagehide', revoke);
  window.addEventListener('beforeunload', revoke);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') pushSession();
  });

  // If the site clears its session in place (SPA logout), notice and revoke.
  setInterval(() => {
    if (!isLoggedIn()) {
      clearInterval(timer);
      revoke();
    }
  }, CONFIG.heartbeatMs);
})();
