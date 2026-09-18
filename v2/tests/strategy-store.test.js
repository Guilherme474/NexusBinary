import test from "node:test";
import assert from "node:assert/strict";
import { StrategyStore } from "../src/core/strategy-store.js";

test("M1/M5 and REGULAR/OTC states never contaminate each other",()=>{
  const s=new StrategyStore();
  const a={timeframe:"M1",market:"REGULAR",recovery:"G2"};
  const b={timeframe:"M5",market:"OTC",recovery:"G2"};
  s.update(a,x=>{x.radar.monitored=19;return x;});
  assert.equal(s.read(a).radar.monitored,19);
  assert.equal(s.read(b).radar.monitored,0);
});

test("recovery scopes are independent",()=>{
  const s=new StrategyStore();
  const none={timeframe:"M1",market:"REGULAR",recovery:"NONE"};
  const g2={timeframe:"M1",market:"REGULAR",recovery:"G2"};
  s.update(g2,x=>{x.score.wins=7;return x;});
  assert.equal(s.read(none).score.wins,0);
  assert.equal(s.read(g2).score.wins,7);
});
