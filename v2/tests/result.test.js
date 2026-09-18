import test from "node:test";import assert from "node:assert/strict";import {resolveOperation} from "../src/core/result-resolver.js";
test("equal close is DRAW and never advances gale",()=>{assert.equal(resolveOperation({direction:"CALL",entryPrice:1,recovery:"G2",settlements:[{close:1},{close:2}]}).status,"DRAW");});
test("direct win uses legacy WIN_DIRECT name",()=>{assert.equal(resolveOperation({direction:"PUT",entryPrice:2,recovery:"NONE",settlements:[{close:1}]}).status,"WIN_DIRECT");});
