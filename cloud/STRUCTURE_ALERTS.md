# Live region observations

`structure-watch-v1` adds a separate, manual-observation panel to the authenticated Radar. It does not replace the existing automatic signal strategy, invert its observations, send Bot orders, create results or count advisory alerts as WIN/LOSS. Source prices are IQ Option only. A Safirion execution connection does not supply Safirion chart prices.

Each M1/M5 × Regular/OTC profile is isolated. At least 60 contiguous, confirmed candles are required, together with a current candle received within 10 seconds and a tradeable asset. The source uses native OHLC, not screenshots. Trend requires aligned EMA9/21/50 and a directional EMA21 slope. Neutral or opposing trends emit no directional region alert.

Regions cluster confirmed two-sided pivots within 0.18 ATR. A pivot needs two subsequent closed candles, a reaction of at least 0.7 ATR and separation from the other touch; at least two reactions establish a region. These numeric thresholds define a heuristic, not statistically validated strength. Levels are frozen within each candle. Only nearby regions (within 2 ATR of live price) are displayed, up to two per asset and eight per profile.

The panel shows possible direction, target price, tolerance band, current price, trend, prior reactions and current-candle expiration. WATCH, TOUCHED and REJECTION_OBSERVED are observations, never orders. A strong adverse body sets PRESSURE. Crossing beyond the region cancels that observation for the candle, even if price returns; a later closed recovery can qualify as FALSE_BREAKOUT. A closed break through support can produce a resistance retest in a downtrend, and vice versa. A closed rejection also carries separate next-candle confirmation metadata; after five seconds this is explicitly marked as a previous confirmation, without disabling the current retracement observation.

The observation expires 8 seconds before M1 close or 20 seconds before M5 close. These are conservative display cutoffs, not broker-verified order admission deadlines. Feed loss, mode changes and stale client snapshots clear observations. Same-candle expiration is fixed and is never extended by a late touch. New observations must form for the next candle.

This release is the region-alert part of the requested workflow. Full replacement of the automatic Next engine, independent continuation-pattern entries, and automatic price-trigger execution are not included. They require separate strategy/result lifecycle integration; advisory prices must never be fed into the existing timestamp-driven Bot relay.

Tests: `node test-structure-alerts.cjs`, existing `test-repair.cjs` and `test-pair-validation.cjs`. Tests establish behavior only, not improved win rates.
