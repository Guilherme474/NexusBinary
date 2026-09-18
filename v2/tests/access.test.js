import test from "node:test";import assert from "node:assert/strict";import {accessState} from "../src/security/access-policy.js";import {TrialLedger} from "../src/security/trial-ledger.js";
test("active plan allows access",()=>assert.equal(accessState({subscription:{active:true,endsAt:200},now:100}).allowed,true));
test("expired plan denies access",()=>assert.equal(accessState({subscription:{active:true,endsAt:50},now:100}).allowed,false));
test("trial cannot be reused by account/device/key",()=>{const l=new TrialLedger(),x={uid:"u",deviceId:"d",keyFingerprint:"k"};l.consume(x);assert.equal(l.canStart(x),false);});
