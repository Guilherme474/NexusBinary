# NEXUS Binary V2 — Clean Rebuild

This branch is an isolated rebuild. Production remains untouched.

## Architecture rules
- Cloud is the single source of truth.
- M1 and M5 have independent engine state.
- REGULAR and OTC have independent market state.
- Recovery NONE/G1/G2 is part of the strategy key, never global mutable UI state.
- History/results are resolved server-side and clients only render them.
- PWA and Android consume the same versioned API contract.
- One synchronization loop per client; no duplicate snapshot/history polling.
- Updates are introduced module-by-module with regression tests before integration.

## Strategy key
`{ timeframe: M1|M5, market: REGULAR|OTC, recovery: NONE|G1|G2 }`

Every live operation, radar snapshot, score and history query is scoped by this key.

## Build order
1. API contracts and state model
2. Authentication / roles / commercial access
3. Market feed and freshness
4. M1 engine
5. M5 engine
6. REGULAR / OTC isolation
7. Recovery and result resolver
8. History and scoreboards
9. Radar and snapshots
10. Multi-device synchronization
11. PWA
12. Admin
13. Notifications
14. Android
15. In-app updater
16. Security, load and regression tests

Nothing in this branch is deployed to the current production services until the complete V2 is validated.
