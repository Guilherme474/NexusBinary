'use strict';
const fs=require('fs');const path=require('path');const {normalizeCandles}=require('./engine');
const safe=s=>String(s||'UNKNOWN').toUpperCase().replace(/[^A-Z0-9_-]/g,'_');
function validateCandle(c){const x=normalizeCandles([c])[0];if(!x)throw new Error('INVALID_CANDLE');if(!Number.isFinite(x.t))throw new Error('INVALID_TIMESTAMP');if(x.h<Math.max(x.o,x.c)||x.l>Math.min(x.o,x.c)||x.h<x.l)throw new Error('INVALID_OHLC');return x}
class DatasetStore{
 constructor(root=path.join(__dirname,'data')){this.root=root;this.indexes=new Map()}
 file(meta){return path.join(this.root,safe(meta.market||'OTC'),safe(meta.timeframe||'M1'),safe(meta.symbol)+'.jsonl')}
 index(f){if(this.indexes.has(f))return this.indexes.get(f);const seen=new Set(),latest=new Map();let rows=0,invalid=false;if(fs.existsSync(f))for(const line of fs.readFileSync(f,'utf8').split(/\r?\n/)){if(!line.trim())continue;rows++;try{const t=Number(JSON.parse(line).t);if(!Number.isFinite(t)){invalid=true;continue}seen.add(t);latest.set(t,line)}catch(_){invalid=true}}const compacted=!invalid&&rows>latest.size?rows-latest.size:0;if(compacted){const tmp=f+'.dedupe-'+process.pid+'.tmp',ordered=[...latest.entries()].sort((a,b)=>a[0]-b[0]).map(x=>x[1]);fs.writeFileSync(tmp,ordered.join('\n')+'\n');fs.renameSync(tmp,f)}const state={seen,compacted};this.indexes.set(f,state);return state}
 append(meta,candle){const c=validateCandle(candle),f=this.file(meta);fs.mkdirSync(path.dirname(f),{recursive:true});const state=this.index(f);if(state.seen.has(Number(c.t)))return c;fs.appendFileSync(f,JSON.stringify({...c,source:String(meta.source||'UNKNOWN'),market:safe(meta.market||'OTC'),assetClass:safe(meta.assetClass||'UNKNOWN'),symbol:safe(meta.symbol),timeframe:safe(meta.timeframe),receivedAt:Date.now()})+'\n');state.seen.add(Number(c.t));return c}
 read(meta){const f=this.file(meta);if(!fs.existsSync(f))return[];const seen=new Map();for(const line of fs.readFileSync(f,'utf8').split(/\r?\n/)){if(!line.trim())continue;try{const c=JSON.parse(line);seen.set(Number(c.t),c)}catch(_){}}return [...seen.values()].sort((a,b)=>a.t-b.t)}
}
module.exports={DatasetStore,validateCandle};
