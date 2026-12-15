const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..');
const shim=fs.readFileSync(path.join(root,'web-shim.js'),'utf8');
const app=fs.readFileSync(path.join(root,'app.js'),'utf8');
assert.match(shim,/poll\(\);timer=setInterval\(poll,2000\)/,'Cloud snapshot polling must run every two seconds');
assert.match(shim,/void poll\(\);\s*return;/,'foreground RADAR_RESULT push must request a fresh snapshot immediately');
assert.match(app,/HISTORY_ACTIVE_REFRESH_INTERVAL_MS=2000/,'visible History must refresh every two seconds');
console.log('PASS: Radar snapshot refresh <=2s, immediate foreground result push refresh, History refresh <=2s');

assert.doesNotMatch(app,/setInterval\(runHistoryPrefetch/,'do not launch four parallel History prefetch requests every minute');
assert.doesNotMatch(app,/setTimeout\(runHistoryPrefetch,250\)/,'returning to foreground must not trigger the four-view prefetch burst');
assert.match(app,/historyView\?\.classList\.contains\('active'\).*requestMoreHistory\(true\)/s,'foreground return refreshes only the currently visible History view');
console.log('PASS: no four-view background history burst; active History refreshes alone');
