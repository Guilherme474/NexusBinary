"use strict";

// Standalone smoke-test runner. It only prints incoming market data.
// Required env: QUOTEX_DATA_API_KEY, QUOTEX_DATA_PAIRS (comma-separated).
const { QuotexReadonlyFeed } = require("./quotex-readonly-feed");
const feed = new QuotexReadonlyFeed({
  apiKey: process.env.QUOTEX_DATA_API_KEY,
  pairs: process.env.QUOTEX_DATA_PAIRS || "EURUSD_otc"
});
feed.on("status", status => console.log("[QUOTEX FEED]", JSON.stringify(status)));
feed.on("feed_error", error => console.error("[QUOTEX FEED ERROR]", error.message));
feed.on("invalid_tick", item => console.warn("[QUOTEX FEED INVALID]", JSON.stringify(item)));
feed.on("candle", candle => console.log("[QUOTEX M1 CANDLE]", JSON.stringify(candle)));
feed.start().catch(error => { console.error(error); process.exitCode = 1; });
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => { feed.stop(); process.exit(0); });
