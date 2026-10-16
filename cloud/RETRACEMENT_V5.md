# Retração por toque — v5

## Ownership and lifecycle

One autonomous server allocator owns two M1 reservations and three M5 reservations across REGULAR + OTC. Requests only read snapshots. WATCH has no expiry; TOUCHED reserves its position until a confirmed historical candle settles it. No broker order or Bot relay is emitted. M1 expiry is the touch candle end. New M5 touches expire at the end of the third M5 candle (touch candle start + 15 minutes). Already touched records retain their original expiry. Settlement reads the final M5 candle, never the first or second; analysis and entry windows remain M5.

M1 accepts observed quote timestamps with offset <= 30000 ms; M5 requires offset < 240000 ms. Quotes use IQ `at` (seconds/ms/us/ns normalized), not handler wall time or OHLC extrema. Exact quotes and contiguous crossing quotes (same candle, <= 2s gap) are evidence; the latter timestamp is the first observed quote beyond the rate, not an interpolated time. No proximity tolerance. Delayed/missing quotes cannot establish retrospective touches. Outside-window touches leave the opportunity in WATCH.

Candidate analysis retains confirmed pivots, horizontal/diagonal zones, trend, weak-break/retest context, visits, pressure and distance filters. The announced rate stays fixed, including diagonal candidates; projected diagonal bounds are used for later breakout invalidation. Two consecutive closed candles beyond the region invalidate WATCH. Structural visits and executed entries are separate; fourth observed visit invalidates. Used zones cannot be automatically republished by changing expiry. A new confirmed formation after termination can qualify anew.

## Persistence

Railway NexusBinary production has one replica and volume `nexusbinary-volume` mounted at `/app/data` (verified 2026-10-16). Legacy `retracement-history-v4.json` is read-only and not truncated, reset or rewritten. New reservations/results live in `retracement-history-v4.json.radar-v5`, atomically replaced after fsync. Read/write errors block new admissions. Old confirmed outcomes remain visible; old pending touches may settle only against a confirmed close. Old WATCH records remain in the legacy file but are not reconstructed as trades. Restarts restore reservation IDs and history; quote continuity intentionally restarts empty.

Missing confirmed closes remain pending with diagnostic logs and targeted history retries. Existing pending legacy operations can temporarily reserve more than three slots during migration; no new admission occurs until capacity is available. Never discard pending operations to force a visual limit.

## Reproduce

- `npm run test:retracement --prefix cloud`: 42 unit cases + server integration harness.
- `node --test web/test-retracement-ui.cjs`: renderer lifecycle, price precision, date/market/touch fields.
- `node cloud/test-bot-relay.cjs` and `node cloud/test-pair-validation.cjs`: pass unchanged.
- General `node cloud/test-server.cjs` fails its imported `test-direct-quality.cjs` assertion “weak M1 slot is skipped”; reproduced on baseline 4fc0c879.
- `node --test web/tests/refresh.test.cjs`: 9 pass, 1 fail (“old snapshots cannot supply a zero score for another timeframe”); reproduced on baseline 4fc0c879.

Coverage includes global capacities, independence of M1/M5, mixed markets, persistence across candles, no duplicate publication, exact entry-window boundaries, both directions and DRAW, native expiry, invalidation, reconnect gaps, restart, preservation of legacy history, fourth visit, immutable settlement and snapshot revision consistency.

## Incident and operational limits

AUD/USD 2026-10-16 02:40 America/Sao_Paulo = 05:40 UTC. Railway logs from 05:35–05:45 contained active discovery but no per-opportunity quote/touch evidence sufficient to reconstruct this case. No old result was corrected or invented.

Production verification must inspect SUCCESS for the matching commits, health and runtime logs, restored legacy count/storage health, IQ connection, allocator counts and observed events. Feed cadence can omit excursions between messages: these cannot be reconstructed from final candle wicks. Restart tests are reproducible local tests; they do not prove the absence of all live broker/network failures.

M1 publication batches have a minimum three-minute interval across both markets, recovered from persisted publication timestamps. No quota is filled with unqualified candidates. Existing watched rates persist during the interval. M5 selection is independent.

## 2026-10-16 — Duration measured from touch

New valid touches use `expiryMode: AFTER_TOUCH`: M1 = touchedAt + 180000 ms,
M5 = touchedAt + 600000 ms. Existing touched entries keep their recorded expiry.
Entry windows and capacity remain M1 <= 30s / max 2, M5 < 240s / max 3.
New candidate distance is limited to 0.35 ATR (previously 0.70); region strength,
visit counting, trend requirements and fixed published rates are preserved.

Settlement uses the first fresh broker quote at or after expiry, at most 1000 ms
later. closeQuoteAt, closeDelayMs and LIVE_QUOTE identify the actual evidence.
Native candle closes cannot settle AFTER_TOUCH trades. If no qualifying quote is
received (including during a restart/outage), the entry stays unresolved, reserves
its slot, and logs missing_expiry_quote; it is not assigned a fabricated result.
Live timing and broker feed continuity still require observation in production.

The explicitly requested M1/M5 retracement history reset is a one-time persisted
migration, 20261016-touch-duration. Completed entries become CLEARED tombstones
for deduplication, legacy results are excluded, pending entries remain active,
and a recovery copy is written before the reset. Subsequent restarts/deploys do
not clear new results. No conventional-engine or bot history is modified.
