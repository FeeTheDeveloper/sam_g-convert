# sam_g-convert — Custom Account Connector

A **custom connector** that lets an agent act on a website account with the same
access the signed-in user has — without storing a password.

It ships with two connectors:

1. **[SAM.gov opportunities agent](#samgov-search-your-contract-opportunities)** —
   search federal **contract opportunities** on your SAM.gov workspace. *(This is
   the one for `sam.gov`.)*
2. **[Generic session bridge](#generic-session-bridge)** — for arbitrary sites,
   reuse the browser's live session while you're logged in on your device.

---

## SAM.gov: search your contract opportunities

**Activate an agent against your signed-in SAM.gov account and let it search
contract opportunities on your behalf.**

SAM.gov protects its site session (HttpOnly cookies + CSRF), so an agent can't
ride your browser login. Instead SAM.gov gives every signed-in account a
**personal API key** for exactly this purpose — it *is* your account's
authorization for an agent, and you can regenerate it at any time to cut the agent
off. This is the official, supported path (the SAM.gov site itself runs on these
APIs).

> **Heads up on your URL.** The link you used —
> `sam.gov/search/?...&index=cfda` — is the **Assistance Listings (CFDA)** index
> (grants), not contracts. Contract opportunities are `index=opp`. This connector
> targets **contract opportunities** via the official *Get Opportunities* API.

### 1. Get your API key (this is "logging in + activating the agent")

1. Sign in at [sam.gov](https://sam.gov) on your device.
2. Open **Account Details** (top-right, your name) → **API Key** → generate/copy.
3. Give it to the agent as the `SAM_GOV_API_KEY` environment variable.

### 2. Search from the terminal

The safe way — keep the key in a git-ignored `.env`:

```bash
cp .env.example .env          # then paste your key into .env
npm run search -- --title "cloud" --naics 541519 --notice solicitation \
  --set-aside totalSmallBusiness --state VA --limit 10
```

`npm run search` auto-loads `.env`. Or pass the key inline for a one-off:

```bash
SAM_GOV_API_KEY=your_key npm run search -- --title "cloud" --limit 10
```

> Never paste your key into a chat, commit it, or hardcode it. `.env` is
> git-ignored; regenerate the key on sam.gov to revoke access instantly.

### 3. Or drive it from agent code — the "workspace" model

```js
import { SamGovAgent } from 'sam_g-convert';

// Your workspace: the contracts you care about + saved searches.
const agent = new SamGovAgent({
  defaults: { naics: ['541512', '541519'], setAside: 'totalSmallBusiness', state: 'VA' },
  savedSearches: {
    cloudWork: { title: 'cloud', noticeType: ['solicitation', 'combined'] },
    sourcesSought: { noticeType: 'sourcesSought' },
  },
});

agent.activate(process.env.SAM_GOV_API_KEY); // turn the agent on

const res = await agent.runSavedSearch('cloudWork');
console.log(`${res.totalRecords} matches`);
for (const opp of res.opportunities) {
  console.log(opp.title, '—', opp.responseDeadline, '—', opp.uiLink);
}

agent.deactivate(); // turn it off; the agent can no longer touch the account
```

Or use the low-level client directly:

```js
import { SamGovClient } from 'sam_g-convert';
const client = new SamGovClient({ apiKey: process.env.SAM_GOV_API_KEY });
for await (const opp of client.iterateOpportunities({ naics: '541512' }, 200)) {
  console.log(opp.title);
}
```

### Filters

| Friendly arg | API param | Notes |
| --- | --- | --- |
| `title` | `title` | keyword(s) in the title |
| `postedFrom` / `postedTo` | `postedFrom` / `postedTo` | `MM/dd/yyyy`, **required by SAM.gov**, range ≤ 1 year (defaults to last 30 days) |
| `noticeType` | `ptype` | `solicitation, presolicitation, combined, sourcesSought, specialNotice, award, justification, intentToBundle, saleOfSurplus` |
| `naics` | `ncode` | NAICS code(s) |
| `classificationCode` | `ccode` | Product/Service (PSC) code(s) |
| `setAside` | `typeOfSetAside` | `totalSmallBusiness, eightA, hubzone, sdvosb, wosb, edwosb, …` |
| `state` / `zip` | `state` / `zip` | place of performance |
| `department` / `subtier` | `deptname` / `subtier` | agency |
| `solicitationNumber` / `noticeId` | `solnum` / `noticeid` | |
| `status` | `status` | `active, inactive, archived, cancelled` |

**Rate limits:** personal (non-federal) API keys are rate-limited per day; a `429`
surfaces as a clear "rate limit reached" error. **Security:** the key lives only in
your environment/`SAM_GOV_API_KEY` — never commit it; regenerate it on sam.gov to
revoke agent access instantly.

Reference: [Get Opportunities Public API](https://open.gsa.gov/api/get-opportunities-public-api/).

---

## Generic session bridge

A connector that lets an agent act on **any** website account **only while the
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
  samgov.js      SamGovClient — official Get Opportunities API client
  workspace.js   SamGovAgent — activate + saved searches ("my workspace")
  samgov-cli.js  CLI: search contract opportunities
  session.js     SessionStore — device binding, heartbeat TTL, revoke
  connector.js   AccountConnector — authenticated, origin-pinned requests
  bridge.js      localhost HTTP bridge (browser <-> agent)
  cli.js         start the bridge
  index.js       package exports
browser/
  session-bridge.user.js   captures the live session while logged in
test/
  samgov.test.js
  session.test.js
  connector.test.js
```
