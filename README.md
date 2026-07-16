# sam_g-convert — Custom Account Connector

A **custom connector** that lets an agent act on a website account **only while the
user is logged in on their device**. It gives the agent the same full account
access the logged-in user has in their own browser, and revokes that access the
moment the user logs out, the session expires, or the device goes offline.

It does this by **reusing the user's own live session** — never by storing a
password or minting a long-lived credential. This is the user granting *their own*
agent access to *their own* account on *their own* device.

## How it works

```
┌─────────────────────────┐        ┌──────────────────────────┐        ┌──────────────┐
│  Browser (logged in)     │        │  Local bridge            │        │  Agent       │
│                          │        │  127.0.0.1 only          │        │              │
│  session-bridge.user.js  │──POST─▶│  SessionStore (in-mem)   │◀──────▶│  Account     │
│  • reads live session    │  live  │  • device-bound          │  live  │  Connector   │
│  • heartbeats            │ session│  • heartbeat TTL         │ access │  .request()  │
│  • revokes on logout     │        │  • revoke on logout      │        │  .json()     │
└─────────────────────────┘        └──────────────────────────┘        └──────────────┘
```

1. **`browser/session-bridge.user.js`** runs inside the site in the user's
   logged-in browser. While the user is authenticated it hands the live session
   credential (a bearer token or the JS-visible cookie string) to the local
   bridge, sends heartbeats, and calls `/logout` on sign-out or tab close.
2. **`src/bridge.js`** is a localhost-only HTTP server that receives the session
   and holds it in memory, bound to the device that produced it.
3. **`src/connector.js`** (`AccountConnector`) is what the agent calls. Every
   request resolves the *live* session, attaches the user's credential, and is
   pinned to the connected account's origin — giving the agent full account
   access for as long as, and only as long as, the user stays logged in.

## Access is bound three ways

Any one of these failing revokes the agent's access immediately:

| Binding | Enforced by |
| --- | --- |
| **Device** | A session is tied to the `deviceId` that produced it; other devices get nothing. |
| **Heartbeat / TTL** | The browser must keep sending heartbeats while the user is logged in. Stop (logout, closed tab, offline) → session goes stale within the TTL. |
| **Explicit revoke** | Logout events and a `401/403` from the site kill the session right away. |

No long-lived passwords are stored — only the short-lived credential the browser
already holds, in memory only, never written to disk.

## Run it

```bash
# 1. Start the local bridge (prints a pairing token on first run)
BRIDGE_ORIGINS="https://app.example.com" npm run bridge

# 2. Install browser/session-bridge.user.js in a userscript manager
#    (Tampermonkey/Violentmonkey), edit CONFIG at the top:
#      - @match         -> your site
#      - pairingToken   -> the token the bridge printed
#      - scheme         -> 'cookie' or 'bearer' (+ how to read the token)
#      - getAccountId   -> how your site exposes the current account
#
# 3. Log into the site. The agent now has access via AccountConnector.
```

Use the connector from agent/server code in the same process:

```js
import { createBridge } from 'sam_g-convert';

const { connector } = createBridge({ allowedOrigins: ['https://app.example.com'] });

// Full account access — same as the logged-in user — while they're logged in:
if (connector.isConnected(deviceId)) {
  const me = await connector.json(deviceId, '/api/me');
  await connector.request(deviceId, '/api/orders', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ item: 'sku-1' }),
  });
}
```

## Configuration

**Bridge** (`src/cli.js`):

| Env | Default | Purpose |
| --- | --- | --- |
| `BRIDGE_PORT` | `8787` | Localhost port. |
| `BRIDGE_TOKEN` | random | Pairing token the userscript must send. |
| `BRIDGE_ORIGINS` | none | Comma-separated site origins allowed to reach the bridge. |

**Userscript** (`browser/session-bridge.user.js`): edit the `CONFIG` block —
`bridgeUrl`, `pairingToken`, `scheme`, `bearerTokenSource`, and `getAccountId`
must be adapted to your site.

## Security notes

- The bridge binds to `127.0.0.1` only and never leaves the device.
- A shared **pairing token** (timing-safe compared) gates every browser→bridge
  call, so a random web page can't push a fake session or read account state.
- CORS is restricted to the configured site origin(s).
- The connector **pins requests to the account origin**, so a compromised agent
  can't redirect the credential to another host.
- `HttpOnly` cookies are intentionally not readable from the userscript. For
  those sites use the `bearer` scheme, or run the bridge as a same-origin
  reverse proxy so the browser attaches cookies itself.
- Credentials live in memory only; restart the bridge to wipe all sessions.

## Develop

```bash
npm test    # node --test — session + connector unit tests
```

## Layout

```
src/
  session.js     SessionStore — device binding, heartbeat TTL, revoke
  connector.js   AccountConnector — authenticated, origin-pinned requests
  bridge.js      localhost HTTP bridge (browser <-> agent)
  cli.js         start the bridge
  index.js       package exports
browser/
  session-bridge.user.js   captures the live session while logged in
test/
  session.test.js
  connector.test.js
```
