# Quotex feed — Nexus Binary

The Quotex source is isolated from the IQ Option engine and uses its own Socket.IO / Engine.IO v3 connection.

## Railway variables

- `QUOTEX_FEED_ENABLED=1` — enables the connector (default: enabled).
- `QUOTEX_WS_URL=wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket` — default WebSocket endpoint.
- `QUOTEX_WS_ORIGIN=https://qxbroker.com` — default WebSocket Origin.
- `QUOTEX_SSID` — required authenticated Quotex session cookie. Without it, the connector remains disconnected and reports the missing variable. Store it only in Railway Variables; never commit or paste it into source code.
- `QUOTEX_IS_DEMO=1` — session type used in the authorization event (1 demo, 0 real).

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

The connector reports connection, authorization, instrument count, and last-message time in its snapshot. A successful WebSocket handshake alone does not prove that market candles are arriving. Confirm instrument events and fresh candle/tick updates before enabling downstream execution.

## Execution scope

Quotex is a Radar-only source in this phase. No signal is forwarded to Nexus Bot and no order/trade command is sent to Quotex. Bot execution will be handled separately after Radar feed validation.
