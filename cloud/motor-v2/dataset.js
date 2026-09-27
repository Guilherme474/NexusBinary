'use strict';
const fs=require('fs');const path=require('path');const {normalizeCandles}=require('./engine');
const safe=s=>String(s||'UNKNOWN').toUpperCase().replace(/[^A-Z0-9_-]/g,'_');
function validateCandle(c){const x=normalizeCandles([c])[0];if(!x)throw new Error('INVALID_CANDLE');if(!Number.isFinite(x.t))throw new Error('INVALID_TIMESTAMP');if(x.h<Math.max(x.o,x.c)||x.l>Math.min(x.o,x.c)||x.h<x.l)throw new Error('INVALID_OHLC');return x}
class DatasetStore{
 constructor(root=path.join(__dirname,'data')){this.root=root}
 file(meta){return path.join(this.root,safe(meta.market||'OTC'),safe(meta.timeframe||'M1'),safe(meta.symbol)+'.jsonl')}
 append(meta,candle){const c=validateCandle(candle),f=this.file(meta);fs.mkdirSync(path.dirname(f),{recursive:true});if(fs.existsSync(f)){const lines=fs.readFileSync(f,'utf8').trim().split(/\r?\n/);if(lines.length){try{const last=JSON.parse(lines[lines.length-1]);if(Number(last.t)===Number(c.t))return c}catch(_){}}}fs.appendFileSync(f,JSON.stringify({...c,source:String(meta.source||'UNKNOWN'),market:safe(meta.market||'OTC'),assetClass:safe(meta.assetClass||'UNKNOWN'),symbol:safe(meta.symbol),timeframe:safe(meta.timeframe),receivedAt:Date.now()})+'\n');return c}
 read(meta){const f=this.file(meta);if(!fs.existsSync(f))return[];const seen=new Map();for(const line of fs.readFileSync(f,'utf8').split(/\r?\n/)){if(!line.trim())continue;try{const c=JSON.parse(line);seen.set(Number(c.t),c)}catch(_){}}return [...seen.values()].sort((a,b)=>a.t-b.t)}
}
module.exports={DatasetStore,validateCandle};
