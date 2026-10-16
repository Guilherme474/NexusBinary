'use strict';
// Advisory only. Single writer, persistent reservations shared by both markets.
const fs=require('fs'),path=require('path'),crypto=require('crypto');
const terminal=r=>['WIN','LOSS','DRAW'].includes(r.status);
const duration=tf=>tf==='M5'?300000:60000;
function quoteTimestamp(value){
 const n=Number(value);if(!Number.isFinite(n)||n<=0)return null;
 return n>1e17?Math.floor(n/1e6):n>1e14?Math.floor(n/1e3):n<1e11?n*1000:n;
}
class RetracementTracker {
 constructor(limit=100000,file=process.env.NEXUS_RETRACEMENT_HISTORY_FILE||'/app/data/retracement-history-v4.json',options={}){
  this.file=file+'.radar-v5';this.legacyFile=file;this.records=new Map();this.legacy=[];
  this.quotes=new Map();this.diagnostics=new Map();this.log=options.log||((e)=>console.log('NEXUS_RETRACEMENT',JSON.stringify(e)));
  this.storageHealthy=true;this.revision=0;
  try{const data=JSON.parse(fs.readFileSync(file,'utf8'));if(!Array.isArray(data))throw Error('invalid legacy history');this.legacy=data;}catch(e){if(e.code!=='ENOENT'){this.storageHealthy=false;this.log({event:'storage_error',reason:'legacy_read_failed',message:e.message});}}
  try{const s=JSON.parse(fs.readFileSync(this.file,'utf8'));if(s.version!==5||!Array.isArray(s.records))throw Error('invalid radar state');for(const r of s.records)this.records.set(r.id,r);this.revision=s.revision||0;this.historyResetId=s.historyResetId||null;}catch(e){if(e.code!=='ENOENT'){this.storageHealthy=false;this.log({event:'storage_error',reason:'state_read_failed',message:e.message});}}
  // Legacy results are read-only. Pending legacy entries may only settle against
  // a confirmed candle; never reconstruct their touch from historical wicks.
  if(this.historyResetId)this.legacy=[];
  for(const r of this.legacy)if(r.status==='TOUCHED'&&Number.isFinite(r.touchedAt)&&!this.records.has(r.id))this.records.set(r.id,{...r,legacy:true});
  if(this.storageHealthy)this.save();
  this.log({event:'restored',version:5,records:this.records.size,legacyRecords:this.legacy.length,storageHealthy:this.storageHealthy});
 }
 save(){
  if(!this.storageHealthy)return false;
  try{fs.mkdirSync(path.dirname(this.file),{recursive:true});const tmp=this.file+'.tmp';
   const fd=fs.openSync(tmp,'w');try{fs.writeFileSync(fd,JSON.stringify({version:5,revision:this.revision,historyResetId:this.historyResetId,records:[...this.records.values()]}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
   fs.renameSync(tmp,this.file);return true;
  }catch(e){this.storageHealthy=false;this.log({event:'storage_error',reason:'write_failed',message:e.message});return false;}
 }
 resetHistoryOnce(id){
  if(!this.storageHealthy||this.historyResetId===id)return false;
  const cleared=[...this.records.values()].filter(terminal),legacyCount=this.legacy.filter(terminal).length;
  // Keep a recovery copy; the cleared results no longer feed history or counters.
  const backup=this.file+'.before-reset-'+id;
  try{if(!fs.existsSync(backup)){
   const fd=fs.openSync(backup,'wx');try{fs.writeFileSync(fd,JSON.stringify({records:[...this.records.values()],legacy:this.legacy}));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  }}catch(e){this.storageHealthy=false;this.log({event:'storage_error',reason:'reset_backup_failed',message:e.message});return false;}
  for(const r of cleared){r.status='CLEARED';delete r.closePrice;delete r.closeQuoteAt;}
  this.legacy=[];this.historyResetId=id;this.revision++;
  if(!this.save())return false;
  this.log({event:'history_reset',resetId:id,cleared:cleared.length,legacyCleared:legacyCount,storageHealthy:true});return true;
 }
 settleQuote(r,price,at,receivedAt){
  if(r.status!=='TOUCHED'||r.expiryMode!=='AFTER_TOUCH'||at<r.expiryAt)return;
  // Never substitute an arbitrarily late quote after a feed outage.
  if(at-r.expiryAt>1000){this.diagnostic(r,'missing_expiry_quote',receivedAt,{quoteAt:at});return;}
  if(!this.storageHealthy)return;
  r.closePrice=price;r.closeQuoteAt=at;r.closeSource='LIVE_QUOTE';r.closeDelayMs=at-r.expiryAt;
  r.status=price===r.price?'DRAW':((r.direction==='CALL')===(price>r.price)?'WIN':'LOSS');r.resolvedAt=receivedAt;
  this.revision++;this.save();this.event('resolved',r,{closePrice:price,closeQuoteAt:at,closeDelayMs:r.closeDelayMs,result:r.status});
 }
 event(event,r,extra={}){this.log({event,id:r.id,asset:r.asset,timeframe:r.timeframe,market:r.isOtc?'OTC':'REGULAR',direction:r.direction,price:r.price,publishedAt:r.publishedAt,touchedAt:r.touchedAt,expiryAt:r.expiryAt,...extra});}
 diagnostic(r,reason,at,extra={}){const key=r.id+':'+reason;if(at-(this.diagnostics.get(key)||0)<60000)return;this.diagnostics.set(key,at);this.event('limitation',r,{reason,at,...extra});}
 active(tf){return [...this.records.values()].filter(r=>(!tf||r.timeframe===tf)&&['WATCH','TOUCHED'].includes(r.status));}
 admit(candidates,now){
  if(!this.storageHealthy)return [];
  const added=[];
  // One M1 selection batch every three minutes, persisted via publication records.
  const lastM1Publication=Math.max(0,...[...this.records.values()].filter(r=>r.timeframe==='M1').map(r=>r.publishedAt||0));
  const m1Cooling=lastM1Publication>0&&now-lastM1Publication<180000;
  // Withdraw excess waiting rates when applying the reduced capacity; never
  // cancel an already touched trade or rewrite its outcome.
  while(this.active('M1').length>2){
   const waiting=this.active('M1').filter(r=>r.status==='WATCH').sort((a,b)=>(a.strength||0)-(b.strength||0)||b.publishedAt-a.publishedAt);
   if(!waiting.length)break;
   this.invalidate(waiting[0],'m1_capacity_reduced',now);
  }
  for(const a of candidates){
   if(!['M1','M5'].includes(a.timeframe)||!['CALL','PUT'].includes(a.direction)||![a.price,a.lower,a.upper,a.formedAt,a.touches].every(Number.isFinite)||a.price<=0||a.lower>a.price||a.upper<a.price||a.touches>3)continue;
   const active=this.active(a.timeframe);
   if(active.length>=(a.timeframe==='M1'?2:3)||active.some(r=>r.asset===a.asset)||(a.timeframe==='M1'&&m1Cooling))continue;
   // Neither a moving expiry nor a rolling pivot window can republish a used zone.
   if([...this.records.values()].some(r=>r.timeframe===a.timeframe&&r.asset===a.asset&&r.direction===a.direction&&
     (r.regionKey===a.regionKey||(Math.abs(r.price-a.price)<=Math.min(r.upper-r.lower,a.upper-a.lower)/2&&
       a.formedAt<=(r.resolvedAt||r.invalidatedAt||now)))))continue;
   const r={...a,id:crypto.randomUUID(),status:'WATCH',state:'WATCH',publishedAt:now,expiryAt:null,touchedAt:null,
    visits:a.touches,inside:a.observedPrice>=a.lower&&a.observedPrice<=a.upper,executions:0,lastVisitAt:now};
   delete r.next;delete r.watchUntil;
   this.records.set(r.id,r);this.revision++;
   if(!this.save()){this.records.delete(r.id);break;}
   this.event('published',r,{visits:r.visits,regionKey:r.regionKey});added.push(r);
  }
  return added;
 }
 invalidate(r,reason,now){if(r.status!=='WATCH')return;r.status='INVALIDATED';r.invalidatedAt=now;r.reason=reason;this.revision++;this.save();this.event('invalidated',r,{reason});}
 observe({asset,timeframe,price,at,receivedAt,from,to}){
  const watching=this.active(timeframe).filter(r=>r.asset===asset);
  if(!watching.length)return;
  if(!Number.isFinite(at)||!Number.isFinite(price)||price<=0||!Number.isFinite(receivedAt)||at>receivedAt+1000||receivedAt-at>2000||at<from||at>=to||to-from!==duration(timeframe)){
   for(const r of watching)this.diagnostic(r,'missing_or_stale_quote_timestamp',receivedAt,{quoteAt:at});return;
  }
  for(const r of watching){
   if(r.status==='TOUCHED'){this.settleQuote(r,price,at,receivedAt);continue;}
   if(at<r.publishedAt)continue;
   const previous=this.quotes.get(r.id);
   if(previous&&at<=previous.at)continue;
   const continuous=previous&&previous.from===from&&at-previous.at<=2000;
   const crossed=continuous&&((previous.price>r.price&&price<=r.price)||(previous.price<r.price&&price>=r.price));
   const exact=price===r.price&&(!previous||previous.price!==r.price);
   const inside=price>=r.lower&&price<=r.upper;
   if(!r.inside&&(inside||crossed||exact)){
    r.visits++;r.lastVisitAt=at;
    if(r.visits>3){this.invalidate(r,'fourth_structural_visit',at);continue;}
    this.revision++;this.save();this.event('region_visit',r,{visits:r.visits,at});
   }
   if(r.inside!==inside){r.inside=inside;this.save();}
   this.quotes.set(r.id,{price,at,from});
   if(!continuous&&previous&&price!==r.price)this.diagnostic(r,'quote_gap_no_inferred_touch',at);
   if(!crossed&&!exact)continue;
   const offset=at-from,valid=timeframe==='M1'?offset<=30000:offset<240000;
   if(!valid){r.lastRejectedAt=at;this.save();this.event('touch_rejected',r,{reason:'outside_entry_window',at,quotePrice:price,offset});continue;}
   if(!this.storageHealthy)return;
   r.status='TOUCHED';r.touchedAt=at;r.entryPrice=r.price;r.touchPrice=price;r.touchType=exact?'EXACT_QUOTE':'CONTIGUOUS_QUOTE_CROSS';
   r.expiryMode='AFTER_TOUCH';r.expiryDurationMs=timeframe==='M5'?600000:180000;r.expiryAt=at+r.expiryDurationMs;r.candleFrom=from;r.executions=1;this.revision++;this.save();
   this.event('touch_valid',r,{quotePrice:price,receivedAt,touchType:r.touchType});
  }
 }
 reconcile(asset,timeframe,rows,now){
  for(const r of this.active(timeframe).filter(r=>r.asset===asset)){
   if(r.status==='TOUCHED'){
    if(r.expiryMode==='AFTER_TOUCH'){if(now>r.expiryAt+1000)this.diagnostic(r,'missing_expiry_quote',now);continue;}
    const c=rows.find(c=>c.from===r.expiryAt-duration(timeframe)&&c.to===r.expiryAt&&c.confirmed===true&&c.retracementConfirmed===true&&c.to<=now&&Number.isFinite(c.close)&&c.close>0);
    if(!c){if(now>=r.expiryAt)this.diagnostic(r,'awaiting_confirmed_close',now);continue;}
    r.closePrice=c.close;r.status=c.close===r.price?'DRAW':((r.direction==='CALL')===(c.close>r.price)?'WIN':'LOSS');r.resolvedAt=now;
    this.revision++;this.save();this.event('resolved',r,{closePrice:c.close,result:r.status});continue;
   }
   const closed=rows.filter(c=>c.confirmed===true&&c.to<=now&&c.to>r.publishedAt&&c.to-c.from===duration(timeframe)).sort((a,b)=>a.from-b.from);
   const last=closed.slice(-2);
   const bound=c=>{
    const shift=r.diagonal&&Number.isFinite(r.slope)?r.slope*(c.from-r.projectionFrom)/duration(timeframe):0;
    return r.direction==='CALL'?c.close<r.lower+shift:c.close>r.upper+shift;
   };
   if(last.length===2&&last[0].to===last[1].from&&last.every(bound))this.invalidate(r,'confirmed_region_breakout',now);
  }
 }
 snapshot(timeframe,isOtc){
  const history=this.history(timeframe,isOtc),active=this.active(timeframe).filter(r=>isOtc===undefined||r.isOtc===isOtc);
  return {maxOpportunities:timeframe==='M1'?2:3,publicationIntervalMs:timeframe==='M1'?180000:0,revision:this.revision,storageHealthy:this.storageHealthy,alerts:active.map(r=>({...r,displayState:r.status,touchStatus:r.status==='TOUCHED'?'TOUCHED':'WAITING'})),
   retracementHistory:history,retracementStats:Object.fromEntries(['WIN','LOSS','DRAW'].map(s=>[s,history.filter(r=>r.status===s).length]))};
 }
 history(timeframe,isOtc){
  const all=new Map(this.legacy.filter(terminal).map(r=>[r.id,r]));for(const r of this.records.values())if(terminal(r))all.set(r.id,r);
  return [...all.values()].filter(r=>r.timeframe===timeframe&&(isOtc===undefined||r.isOtc===isOtc)).sort((a,b)=>b.expiryAt-a.expiryAt);
 }
}
module.exports={RetracementTracker,quoteTimestamp};
