# Quotex direct WebSocket — isolated read-only experiment

Branch: \`experiment/quotex-direct-readonly-ws\`

This experiment connects to Quotex's own Socket.IO WebSocket endpoint. It does not use QUANTEX, OTCharts, or any other market-data intermediary.

## Authentication

The unofficial protocol requires a current Quotex browser session token (SSID). Do not commit it, paste it into chat, or put it in source code. If a live test is authorized later, supply it only as a protected environment secret named \`QUOTEX_SSID\`. The token can expire and must be treated like a password.

## Run parser and safety tests

\`\`\`sh
cd cloud
node test-quotex-direct-readonly-ws.cjs
\`\`\`

## Live smoke test (not yet verified)

\`\`\`sh
QUOTEX_SSID='...' QUOTEX_PAIRS='EURUSD_otc' node -e '
const { QuotexDirectReadonlyFeed } = require("./quotex-direct-readonly-ws");
const feed = new QuotexDirectReadonlyFeed({
  ssid: process.env.QUOTEX_SSID,
  pairs: process.env.QUOTEX_PAIRS
});
feed.on("status", console.log);
feed.on("feed_error", e => console.error(e.message));
feed.on("candle", candle => console.log(JSON.stringify(candle)));
feed.start().catch(e => console.error("CONNECT_FAILED:", e.message));
'
\`\`\`

## Read-only boundary

The adapter has an explicit outbound event allowlist:
- \`authorization\`
- \`depth/follow\`
- \`depth/unfollow\`

It does not implement order placement, order cancellation, balance requests, account switching, or trade execution. The feed is not wired to Nexus engines, the frontend, or Railway production.

## Known blockers and validation status

- Quotex does not publish a supported public API; this protocol is unofficial and may change.
- Community implementations report Cloudflare/browser TLS fingerprint restrictions. A plain Node WebSocket handshake may be rejected with HTTP 403 even with a valid SSID. This experiment deliberately does not attempt to bypass browser security checks.
- Unit tests validate parsing and the outbound safety boundary only. They do not prove that Quotex currently accepts the connection or emits candles.
- No live SSID is included; no live connection has been claimed.
- Do not merge or deploy until a live read-only feed is verified and the integration is reviewed.
