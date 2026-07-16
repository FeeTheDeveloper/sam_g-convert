#!/usr/bin/env node
import { createBridge } from './bridge.js';

/**
 * Start the local session bridge.
 *
 * Env:
 *   BRIDGE_PORT       default 8787
 *   BRIDGE_TOKEN      pairing token the browser userscript must send. If unset, a
 *                     random one is generated and printed once at startup.
 *   BRIDGE_ORIGINS    comma-separated site origins allowed to reach the bridge,
 *                     e.g. "https://app.example.com".
 */
const port = Number(process.env.BRIDGE_PORT ?? 8787);
const allowedOrigins = process.env.BRIDGE_ORIGINS
  ? process.env.BRIDGE_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : null;

const { server, pairingToken } = createBridge({
  pairingToken: process.env.BRIDGE_TOKEN,
  allowedOrigins,
});

server.listen(port, '127.0.0.1', () => {
  console.log(`account bridge listening on http://127.0.0.1:${port} (localhost only)`);
  if (!process.env.BRIDGE_TOKEN) {
    console.log(`pairing token (set this in the userscript): ${pairingToken}`);
  }
  if (allowedOrigins) console.log(`allowed site origins: ${allowedOrigins.join(', ')}`);
});

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    server.close(() => process.exit(0));
  });
}
