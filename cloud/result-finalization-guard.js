"use strict";

// NEXUS result guard
// Missing/delayed candle data is NOT a trading DRAW. Keep the operation pending,
// request the authoritative IQ candle history again, and only let server.js
// finalize after the real result candle is available. A genuine equal-price
// candle can still be finalized as DRAW by tradeResult().
const Module = require("module");
const fs = require("fs");
const originalJs = Module._extensions[".js"];

Module._extensions[".js"] = function nexusResultGuard(mod, filename) {
  if (!/[\\/]cloud[\\/]server\.js$/.test(filename)) return originalJs(mod, filename);

  let source = fs.readFileSync(filename, "utf8");
  const replacements = [
    {
      from: 'finalize("DRAW", "result_data_timeout");\n    return true;',
      to: 'requestOperationHistory(stage.asset);\n    return false;'
    },
    {
      from: 'finalize("DRAW", "m5_result_data_timeout");\n    return true;',
      to: 'requestOperationHistory(stage.asset);\n    return false;'
    }
  ];

  let applied = 0;
  for (const patch of replacements) {
    if (source.includes(patch.from)) {
      source = source.replace(patch.from, patch.to);
      applied++;
    }
  }

  if (applied !== replacements.length) {
    throw new Error(`NEXUS result guard expected ${replacements.length} patches, applied ${applied}. Refusing unsafe startup.`);
  }

  // Compile the guarded server source. This changes runtime behavior only at the
  // two data-timeout sites; normal WIN/LOSS/G1/G2 and genuine price DRAW logic
  // remains owned by server.js.
  mod._compile(source, filename);
};
