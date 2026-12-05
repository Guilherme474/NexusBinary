# Quotex read-only feed experiment

This folder-level experiment is intentionally isolated on branch `experiment/quotex-readonly-feed`.
It does not modify `server.js`, the IQ Option connector, Nexus engines, frontend, or Railway production.

## Provider

Uses QUANTEX API's documented Quotex market-data WebSocket ticket endpoint:
`GET https://api.quantexbot.pro/v1/stream/ticks/socket?broker=quotex&pairs=...`
with `Authorization: Bearer <key>`. The provider currently documents the live tick socket as requiring `ticks:read` and a Business or Full Market Data API plan. Check current provider pricing, quotas, and symbol coverage before purchasing or using a key.

## Run isolated smoke test

From `cloud/`:

```sh
QUOTEX_DATA_API_KEY='qx_live_...' QUOTEX_DATA_PAIRS='EURUSD_otc,BTCUSD_otc' node quotex-feed-sandbox.js
```

No Quotex username/password is used. The adapter has no order placement, trade execution, balance, or account mutation methods. It only emits validated M1 candle snapshots from incoming ticks.

## Tests

```sh
node test-quotex-readonly-feed.cjs
node --check quotex-readonly-feed.js
node --check quotex-feed-sandbox.js
```

This is only an adapter/parser smoke test until a valid provider key and live feed are supplied. It is not yet connected to the Nexus signal engines.
