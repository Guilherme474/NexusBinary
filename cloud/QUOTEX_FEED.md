# Quotex feed — Nexus Binary

The Quotex source is isolated from the IQ Option engine and uses its own Socket.IO / Engine.IO v3 connection.

## Railway variables

- `QUOTEX_FEED_ENABLED=1` — enables the connector (default: enabled).
- `QUOTEX_WS_URL=wss://ws2.qxbroker.com/socket.io/?EIO=3&transport=websocket` — default WebSocket endpoint.
- `QUOTEX_WS_ORIGIN=https://qxbroker.com` — default WebSocket Origin.
- `QUOTEX_SSID` — authenticated Quotex session cookie, if the account feed requires authorization. Store it only in Railway Variables; never commit or paste it into source code.
- `QUOTEX_IS_DEMO=1` — session type used in the authorization event (1 demo, 0 real).

## Isolation

Each of the four profiles has its own candles, active operation, result state, and history:

- M1 Mercado
- M1 OTC
- M5 Mercado
- M5 OTC

The connector subscribes to a balanced initial set of up to 40 Mercado and 40 OTC instruments. M1 and M5 candles are built/maintained separately. The IQ Option feed and its history are not used as Quotex data.

## Signal safeguards

- A candidate requires at least 30 closed candles, score of at least 85, and edge of at least 20.
- After a visible LOSS, the next candidate is evaluated internally. Internal validation attempts are never published to Radar or history. Publication resumes only after an internal WIN.
- The connector is read-only. It does not send trade/order commands to Quotex.
- The independent filter is an initial Quotex-specific engine; it is not a claim that Quotex has been validated against live account data.

## Verification

The connector reports connection, authorization, instrument count, and last-message time in its snapshot. A successful WebSocket handshake alone does not prove that market candles are arriving. Confirm instrument events and fresh candle/tick updates before enabling downstream execution.

## Nexus Bot relay

The published Quotex signal event can be forwarded to the Nexus Bot execution API. Configure these variables in the Nexus Binary Cloud service:

- `NEXUS_BOT_SIGNAL_URL=https://nexus-bot-production-eec9129e.up.railway.app/api/signal`
- `NEXUS_BOT_SIGNAL_TOKEN` — same secret value configured as `NEXUS_SIGNAL_TOKEN` in the Nexus Bot service.

Only the visible `signal` event is relayed. Internal post-loss validation candidates are never emitted and therefore cannot be executed. The Bot must also have **Quotex** selected and connected; its signal-ingest route rejects Quotex signals for every other selected broker.

The relay uses the entry timestamp converted to São Paulo time and includes source, market, timeframe, direction, and the unique signal ID. Confirm both services' logs and start with a DEMO account. The relay is not active until the two Railway variables are configured.
