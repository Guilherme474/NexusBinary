# Quotex feed — Nexus Binary

The Quotex source is isolated from the IQ Option engine and uses its own Socket.IO / Engine.IO v3 connection.

## Railway variables

- `QUOTEX_FEED_ENABLED=1` — enables the connector (default: enabled).
- `QUOTEX_WS_URL=wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket` — default WebSocket endpoint.
- `QUOTEX_WS_ORIGIN=https://qxbroker.com` — default WebSocket Origin.
- `QUOTEX_EMAIL` — Quotex account email (stored only as a Railway secret variable).
- `QUOTEX_PASSWORD` — Quotex account password (stored only as a Railway secret variable).
- `QUOTEX_OTP` — optional current email verification PIN if Quotex requests one. It may expire quickly and must be updated in Railway for a new challenge.
- `QUOTEX_SSID` — optional manually supplied session token; when present, it takes precedence over email/password login.
- `QUOTEX_IS_DEMO=1` — account mode used in the authorization event (1 demo, 0 real).
- `QUOTEX_LANG=pt` — login page language (default: pt).

The connector attempts the Quotex web login flow, reads the CSRF token, submits email/password, and extracts the session token from the authenticated trade page. Quotex may require an email PIN, block non-browser HTTP clients, or change its login flow; in those cases the connector reports the authentication error and does not claim to be connected. This is an unofficial integration, not a broker-supported API.

## Isolation

Each of the two OTC profiles has its own candles, active operation, result state, and history:

- M1 OTC
- M5 OTC

The connector subscribes only to OTC instruments (up to 80). Mercado instruments are ignored. M1 and M5 OTC candles are built/maintained separately. The IQ Option feed and its history are not used as Quotex data.

## Signal safeguards

- A candidate requires at least 30 closed candles, score of at least 85, and edge of at least 20.
- After a visible LOSS, the next candidate is evaluated internally. Internal validation attempts are never published to Radar or history. Publication resumes only after an internal WIN.
- The connector is read-only. It does not send trade/order commands to Quotex.
- The independent filter is an initial Quotex-specific engine; it is not a claim that Quotex has been validated against live account data.

## Verification

The connector reports authentication mode, connection, authorization, instrument count, and last-message time in its snapshot. A successful login or WebSocket handshake alone does not prove that market candles are arriving. Confirm instrument events and fresh candle/tick updates before treating the Radar as live.

## Execution scope

Quotex is a Radar-only source in this phase. No signal is forwarded to Nexus Bot and no order/trade command is sent to Quotex. Bot execution will be handled separately after Radar feed validation.
