// Independent H1 zones / closed M1 rejection engine. No broker order execution.
const fs = require('fs');
const M = 60000, H = 60*M;
function zones(rows, at) {
  const c=rows.filter(x=>x.confirmed && x.to<=at).slice(-160);
  if(c.length<24 || at-c.at(-1).to>2*H)return [];
  const atr=c.slice(-20).reduce((n,x)=>n+x.high-x.low,0)/20;
  if(!(atr>0))return [];
  const width=atr*.08, out=[];
  for(let i=2;i<c.length-2;i++) {
    const near=[c[i-2],c[i-1],c[i+1],c[i+2]];
    for(const type of ['support','resistance']) {
      const price=type==='support'?c[i].low:c[i].high;
      if(!near.every(x=>type==='support'?x.low>price:x.high<price))continue;
      // A later close through the far edge invalidates the old region.
      if(c.slice(i+1).some(x=>type==='support'?x.close<price-width:x.close>price+width))continue;
      let z=out.find(z=>z.type===type && Math.abs(z.price-price)<=width*2);
      if(z){z.touches++;z.lastTouch=c[i].from;}
      else out.push({type,price,low:price-width,high:price+width,touches:1,lastTouch:c[i].from});
    }
  }
  return out.sort((a,b)=>b.touches-a.touches||b.lastTouch-a.lastTouch);
}
function rejection(c,z) {
  if(!c.confirmed || ![c.open,c.high,c.low,c.close,z.low,z.high].every(Number.isFinite))return false;
  // The CLOSED M1 candle must physically touch the H1 zone and reject it.
  // Its close must stay near the zone; a distant wick is not an entry.
  const width=z.high-z.low;
  if(!(width>0))return false;
  const near=width*3;
  if(z.type==='support')return c.low<=z.high && c.high>=z.low &&
    c.close>z.high && c.close<=z.high+near && c.low>=z.low;
  if(z.type==='resistance')return c.high>=z.low && c.low<=z.high &&
    c.close<z.low && c.close>=z.low-near && c.high<=z.high;
  return false;
}
// H1 pivot(s) form the initial contacts. Count subsequent distinct M1 returns.
// Gaps in the candle evidence cannot establish a second/third touch safely.
function zoneRetest(rows,z,boundary) {
  const from=Number(z.lastTouch)+H;
  const candles=rows.filter(c=>c.confirmed && c.from>=from && c.to<=boundary)
    .sort((a,b)=>a.from-b.from);
  if(!candles.length || candles[0].from!==from || candles.at(-1).to!==boundary)return null;
  let count=Number(z.touches)||1,contact=true,startedAt=null,expected=from;
  for(const c of candles){
    if(c.from!==expected || c.to!==c.from+M)return null;
    expected=c.to;
    if(![c.low,c.high,c.close].every(Number.isFinite))return null;
    if(z.type==='support'?c.close<z.low:c.close>z.high)return null;
    const touching=c.low<=z.high && c.high>=z.low;
    if(touching && !contact){count++;startedAt=c.from;}
    contact=touching;
  }
  return contact && startedAt!==null ? {number:count,startedAt} : null;
}
function createPriceAction({file,clock,minute,hour,available,metadata,trend=()=>null,onChange=()=>{}}) {
  let state={operation:null,history:[],seen:{}};
  try {const saved=JSON.parse(fs.readFileSync(file,'utf8'));if(Array.isArray(saved.history)){state={...state,...saved};if(state.operation?.status==='FINALIZED')state.operation=null;}}catch(e){if(e.code!=='ENOENT')console.error('PRICE ACTION restore:',e.message);}
  // Temporarily paused at the owner's request. Clear only this engine's state.
  const paused = true;
  if (paused) {
    if (!state.priceActionPausedClearV1 || state.history.length || state.operation) {
      const removed = state.history.length;
      state = {operation:null,history:[],seen:{},priceActionPausedClearV1:true,pausedAt:clock()};
      const tmp=file+'.tmp';
      fs.writeFileSync(tmp,JSON.stringify(state));
      fs.renameSync(tmp,file);
      console.log('NEXUS_PRICE_ACTION_PAUSED',JSON.stringify({removedHistoryRecords:removed,active:false,retainedSignals:0}));
    }
    return {
      disabled:true,
      tick(){},
      snapshot(){return {disabled:true,operation:null,history:[],radar:{
        engine:'PRICE_ACTION',timeframe:'M1',marketMode:'PRICE_ACTION',
        notice:'H1 Reteste • desativado temporariamente',disabled:true,
        monitored:0,opportunities:[],best:null,signalAccepted:false,entryAt:0,generatedAt:clock()
      }};},
      get operation(){return null;}
    };
  }
  // Exclude the specifically requested 2026-10-19 22:38 (São Paulo) EURJPY-OTC signal.
  // Keep the exclusion on reload so persisted snapshots cannot restore it.
  // Remove all PRICE ACTION entries from 2026-10-19, São Paulo local time.
  // Preserve records from other dates and do not alter other engines.
  function isExcludedSignal(op){
    const raw=op?.entryAt??op?.direct?.entryAt;
    const at=Number(raw);
    if(!Number.isFinite(at)||at<1e12)return false;
    const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{
      timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
    }).formatToParts(new Date(at)).map(p=>[p.type,p.value]));
    if(parts.year==='2026'&&parts.month==='10'&&parts.day==='19')return true;
    if(parts.year!=='2026'||parts.month!=='10'||parts.day!=='20')return false;
    const asset=String(op?.asset||op?.direct?.asset||'').toUpperCase().replace(/\//g,'');
    return (parts.hour==='00'&&parts.minute==='07'&&asset==='EURTHB-OTC')||
      (parts.hour==='00'&&parts.minute==='15'&&asset==='USDPHP-OTC')||
      (parts.hour==='00'&&parts.minute==='24'&&asset==='USDNGN-OTC')||
      (parts.hour==='00'&&parts.minute==='30'&&asset==='USDPHP-OTC');
  }
  // Legacy exclusions are applied to snapshot views; retain stored evidence.
  // One-time migration of previously settled PRICE ACTION signals to inverted direction.
  // A prior direct LOSS becomes WIN_DIRECT; a prior direct WIN becomes a direct
  // LOSS (there was no G1 actually executed, so never fabricate its outcome).
  // DRAW remains DRAW. Preserve the original entry/exit prices for audit.
  if(!state.priceActionHistoryInvertedV1){
    for(const op of state.history){
      const direct=op?.direct;
      if(!direct || !['WIN','LOSS','DRAW'].includes(direct.result))continue;
      const oldDirection=op.direction;
      if(!['CALL','PUT'].includes(oldDirection))continue;
      const newDirection=oldDirection==='CALL'?'PUT':'CALL';
      op.direction=newDirection;
      direct.direction=newDirection;
      if(op.g1)op.g1.direction=newDirection;
      if(direct.result==='LOSS'){
        direct.result='WIN';
        op.finalResult='WIN_DIRECT';op.result='WIN_DIRECT';
        op.status='FINALIZED';op.phase='FINALIZED';
        op.expiryAt=direct.expiryAt;
        op.g1=null;op.g2=null;
      }else if(direct.result==='WIN'){
        direct.result='LOSS';
        op.finalResult='LOSS';op.result='LOSS';
        op.status='FINALIZED';op.phase='FINALIZED';
        op.expiryAt=direct.expiryAt;
        op.g1=null;op.g2=null;
      }
    }
    state.priceActionHistoryInvertedV1=true;
    // Do not rewrite a live, in-flight operation; its entry was already issued.
    const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);
  }
  // One-time counterfactual recalculation for settled PRICE ACTION history
  // recorded before this direction change. Never alter future records.
  if(!state.priceActionReverseHistoryV2){
    for(const op of state.history){
      if(op?.engine!=='PRICE_ACTION'||op.status!=='FINALIZED')continue;
      const d=op.direct;
      if(!d || !['CALL','PUT'].includes(op.direction))continue;
      const entry=Number(d.entryPrice),exit=Number(d.exitPrice??d.closePrice);
      if(!Number.isFinite(entry)||!Number.isFinite(exit)||!d.result||d.result==='PENDING')continue;
      const direction=op.direction==='CALL'?'PUT':'CALL';
      const directResult=entry===exit?'DRAW':((direction==='CALL'?exit>entry:exit<entry)?'WIN':'LOSS');
      op.direction=direction;d.direction=direction;d.result=directResult;
      // A historical first-entry LOSS becomes WIN_DIRECT after inversion.
      // No counterfactual G1 is invented if the original direct entry won.
      op.finalResult=directResult==='WIN'?'WIN_DIRECT':directResult;
      op.result=op.finalResult;
      op.expiryAt=d.expiryAt;
      op.g1=null;op.g2=null;
      op.historyRecalculated=true;
      op.historyRecalculationType='INVERTED_DIRECTION_COUNTERFACTUAL';
    }
    state.priceActionReverseHistoryV2=true;
    const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);
  }
  function save(){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);onChange();}
  function row(op){return {...op,timeframe:'M1',engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',entryAt:op.direct.entryAt,expiryAt:(op.g2||op.g1||op.direct).expiryAt,result:op.finalResult||'PENDING',phase:op.status};}
  function record(op){if(isExcludedSignal(op))return;const r=row(op),i=state.history.findIndex(x=>x.id===r.id);if(i<0)state.history.unshift(r);else state.history[i]=r;state.history=state.history.slice(0,10000);save();}
  function stage(asset,direction,entryAt,kind,id,zone,recoveryMode='G2') {return {id:id+':'+kind,asset,direction,timeframe:'M1',engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',stage:kind,entryAt,expiryAt:entryAt+3*M,generatedAt:clock(),recoveryMode,durationMs:3*M,zone,confirm:`Rejeição M1 • H1 ${zone.low.toPrecision(6)}–${zone.high.toPrecision(6)}`,momentum:'Rejeição confirmada',trend:zone.type==='support'?'Suporte H1':'Resistência H1',...metadata(asset)};}
  function settle(){
    const op=state.operation;if(!op)return;
    for(let i=0;i<3;i++) {
      const s=op.status==='MG2'?op.g2:op.status==='MG1'?op.g1:op.direct;
      if(clock()<s.expiryAt)return;
      const rows=minute[op.asset]||[];
      const first=rows.find(c=>c.from===s.entryAt && c.confirmed);
      const last=rows.find(c=>c.to===s.expiryAt && c.confirmed);
      if(!first||!last){op.awaitingData=true;return;}
      op.awaitingData=false;s.entryPrice=first.open;s.closePrice=last.close;s.exitPrice=last.close;s.resultTimestamp=s.expiryAt;
      s.result=first.open===last.close?'DRAW':((op.direction==='CALL'?last.close>first.open:last.close<first.open)?'WIN':'LOSS');
      const maxRecovery=op.recoveryMode==='G2'?2:op.recoveryMode==='NONE'?0:1;
      const currentStage=op.status==='MG2'?2:op.status==='MG1'?1:0;
      if(s.result==='LOSS' && currentStage<maxRecovery) {
        const next=currentStage+1,key=next===1?'g1':'g2';
        op[key]=stage(op.asset,op.direction,s.expiryAt,'MG'+next,op.id,op.direct.zone,op.recoveryMode);
        op[key].trend=op.direct.trend;op[key].executionMode=op.direct.executionMode;
        op.status='MG'+next;record(op);continue;
      }
      op.finalResult=s.result==='WIN'?(currentStage===2?'WIN_G2':currentStage===1?'WIN_G1':'WIN_DIRECT'):s.result;
      op.status='FINALIZED';op.finalizedAt=clock();record(op);state.operation=null;save();return;
    }
  }
  function tick(){
    settle();if(state.operation)return;
    const at=clock(),boundary=Math.floor(at/M)*M;
    // Never backfill signals which a person could no longer enter on time.
    if(at-boundary>5000)return;
    // One grid for new direct entries; an active recovery keeps its own expiry.
    if(boundary % (3*M)!==0)return;
    const lastEntry=state.history.reduce((v,r)=>Math.max(v,Number(r.direct?.entryAt)||0),0);
    if(lastEntry && boundary-lastEntry<3*M)return;
    const candidates=[];
    for(const asset of available().filter(a=>a.endsWith('-OTC'))) {
      if(state.seen[asset]>=boundary)continue;
      const c=(minute[asset]||[]).find(c=>c.to===boundary && c.confirmed);
      if(!c)continue;
      state.seen[asset]=boundary;
      const analysis=trend(asset,boundary);
      if(!analysis || analysis.trendAligned!==true || !['CALL','PUT'].includes(analysis.direction))continue;
      const hits=zones(hour[asset]||[],c.from).filter(z=>rejection(c,z) &&
        (z.type==='support'?'CALL':'PUT')===analysis.direction).map(z=>{
          const touch=zoneRetest(minute[asset]||[],z,boundary);
          return touch && [2,3].includes(touch.number) ? {...z,touchNumber:touch.number,touchStartedAt:touch.startedAt} : null;
        }).filter(Boolean).filter(z=>!state.history.some(r=>r.asset===asset &&
          r.direct?.zone?.type===z.type && r.direct?.zone?.touchStartedAt===z.touchStartedAt));
      if(new Set(hits.map(z=>z.type)).size!==1)continue;
      if(hits.length)candidates.push({asset,z:hits[0],c,analysis});
    }
    candidates.sort((a,b)=>b.z.touches-a.z.touches||b.z.lastTouch-a.z.lastTouch||a.asset.localeCompare(b.asset));
    if(!candidates.length)return;
    const {asset,z,c,analysis}=candidates[0],direction=analysis.direction,id=`PA:${asset}:${boundary}`;
    const direct=stage(asset,direction,boundary,'DIRECT',id,z);direct.price=c.close;direct.trend=analysis.trend;direct.executionMode="TREND_FOLLOWING";direct.trendAligned=true;direct.touchNumber=z.touchNumber;direct.reversalGuard=analysis.reversalGuard;
    state.operation={id,asset,direction,engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',market:asset.endsWith('-OTC')?'OTC':'REGULAR',isOtc:asset.endsWith('-OTC'),recoveryMode:'G2',timeframe:'M1',status:'DIRECT',direct,g1:null,g2:null};
    record(state.operation);
  }
  function snapshot(){const op=state.operation,s=op?.status==='MG2'?op.g2:op?.status==='MG1'?op.g1:op?.direct;return {operation:op,radar:{engine:'PRICE_ACTION',timeframe:'M1',marketMode:'PRICE_ACTION',notice:'H1 Reteste • 2º ou 3º toque',monitored:available().filter(a=>a.endsWith('-OTC')).filter(a=>{const rows=(hour[a]||[]).filter(c=>c.confirmed&&c.to<=clock());return rows.length>=24&&clock()-rows.at(-1).to<=2*H;}).length,opportunities:s?[s]:[],best:s||null,signalAccepted:!!s,entryAt:s?.entryAt||0,generatedAt:clock()},history:state.history.filter(op=>!isExcludedSignal(op))};}
  return {tick,snapshot,get operation(){return state.operation;}};
}
module.exports={zones,rejection,zoneRetest,createPriceAction};

