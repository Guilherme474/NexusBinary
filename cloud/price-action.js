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
  const width=z.high-z.low, range=c.high-c.low, body=Math.abs(c.close-c.open);
  if(!(width>0 && range>0 && body/range>=.12))return false;
  // Rejeição precisa ter pavio dominante e fechamento no terço de saída.
  if(z.type==='support'){
    const wick=Math.min(c.open,c.close)-c.low;
    return c.low<=z.high && c.high>=z.low && c.low>=z.low &&
      c.close>z.high && c.close<=z.high+width*2 &&
      wick>=body*1.15 && (c.high-c.close)/range<=.38;
  }
  if(z.type==='resistance'){
    const wick=c.high-Math.max(c.open,c.close);
    return c.high>=z.low && c.low<=z.high && c.high<=z.high &&
      c.close<z.low && c.close>=z.low-width*2 &&
      wick>=body*1.15 && (c.close-c.low)/range<=.38;
  }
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
  // Reinício controlado do H1 Reteste: zera somente o estado deste motor
  // uma única vez. Os motores M1/M5 usam arquivos e históricos independentes.
  if (!state.priceActionFreshStartV2) {
    const removed = state.history.length;
    state = {operation:null,history:[],seen:{},priceActionFreshStartV2:true,startedAt:clock()};
    const tmp=file+'.tmp';
    fs.writeFileSync(tmp,JSON.stringify(state));
    fs.renameSync(tmp,file);
    console.log('NEXUS_PRICE_ACTION_FRESH_START',JSON.stringify({removedHistoryRecords:removed,active:true,retainedSignals:0}));
  }
  function cleanConsecutiveLosses(rows){
    const chronological=[...rows].sort((a,b)=>Number(a?.entryAt||a?.direct?.entryAt||a?.time||0)-Number(b?.entryAt||b?.direct?.entryAt||b?.time||0));
    const kept=[];let previousWasLoss=false,removed=0;
    for(const row of chronological){const loss=String(row?.result||row?.finalResult||'').toUpperCase()==='LOSS';if(loss&&previousWasLoss){removed++;continue;}kept.push(row);previousWasLoss=loss;}
    return {rows:kept.sort((a,b)=>Number(b?.entryAt||b?.direct?.entryAt||b?.time||0)-Number(a?.entryAt||a?.direct?.entryAt||a?.time||0)),removed};
  }
  const cleanedHistory=cleanConsecutiveLosses(state.history);
  if(cleanedHistory.removed || !state.consecutiveLossCleanupV1){state.history=cleanedHistory.rows;state.consecutiveLossCleanupV1=true;const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);if(cleanedHistory.removed)console.log('NEXUS_PRICE_ACTION_CONSECUTIVE_LOSSES_REMOVED',JSON.stringify({removed:cleanedHistory.removed,remaining:state.history.length}));}
  function save(){const tmp=file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state));fs.renameSync(tmp,file);onChange();}
  function row(op){return {...op,timeframe:'M1',analysisTimeframe:'M1',expirationTimeframe:'M5',engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',entryAt:op.direct.entryAt,expiryAt:op.direct.expiryAt,result:op.finalResult||'PENDING',phase:op.status};}
  function record(op){const r=row(op),i=state.history.findIndex(x=>x.id===r.id);if(i<0)state.history.unshift(r);else state.history[i]=r;const cleaned=cleanConsecutiveLosses(state.history);state.history=cleaned.rows.slice(0,10000);if(cleaned.removed)console.log('NEXUS_PRICE_ACTION_CONSECUTIVE_LOSSES_REMOVED',JSON.stringify({removed:cleaned.removed,remaining:state.history.length}));save();}
  function stage(asset,direction,entryAt,kind,id,zone,recoveryMode='NONE') {return {id:id+':'+kind,asset,direction,timeframe:'M1',analysisTimeframe:'M1',expirationTimeframe:'M5',engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',stage:kind,entryAt,expiryAt:entryAt+5*M,generatedAt:clock(),recoveryMode:'NONE',durationMs:5*M,zone,confirm:`Reteste confirmado no M1 • H1 ${zone.low.toPrecision(6)}–${zone.high.toPrecision(6)}`,momentum:'Rejeição confirmada',trend:zone.type==='support'?'Suporte H1':'Resistência H1',...metadata(asset)};}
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
      const maxRecovery=0;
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
    const candidates=[];
    for(const asset of available()) {
      if(state.seen[asset]>=boundary)continue;
      const c=(minute[asset]||[]).find(c=>c.to===boundary && c.confirmed);
      if(!c)continue;
      state.seen[asset]=boundary;
      const analysis=trend(asset,boundary);
      if(!analysis || analysis.trendAligned!==true || !['CALL','PUT'].includes(analysis.direction))continue;
      // Direção vem do nível efetivamente rejeitado, não de alternância:
      // suporte = CALL; resistência = PUT. A tendência só confirma a entrada.
      const hits=zones(hour[asset]||[],c.from).filter(z=>{
        const zoneDirection=z.type==='support'?'CALL':'PUT';
        return zoneDirection===analysis.direction && rejection(c,z);
      }).map(z=>{
          const touch=zoneRetest(minute[asset]||[],z,boundary);
          return touch && [2,3].includes(touch.number) ? {...z,touchNumber:touch.number,touchStartedAt:touch.startedAt} : null;
        }).filter(Boolean).filter(z=>!state.history.some(r=>r.asset===asset &&
          r.direct?.zone?.type===z.type && r.direct?.zone?.touchStartedAt===z.touchStartedAt));
      if(new Set(hits.map(z=>z.type)).size!==1)continue;
      if(Number(analysis.precisionRank||0)<70 || analysis.entryQuality?.blocked===true)continue;
      if(hits.length)candidates.push({asset,z:hits[0],c,analysis});
    }
    candidates.sort((a,b)=>b.z.touches-a.z.touches||Number(b.analysis.score||0)-Number(a.analysis.score||0)||b.z.lastTouch-a.z.lastTouch||a.asset.localeCompare(b.asset));
    if(!candidates.length)return;
    const {asset,z,c,analysis}=candidates[0],direction=analysis.direction,id=`PA:${asset}:${boundary}`;
    const direct=stage(asset,direction,boundary,'DIRECT',id,z);direct.price=c.close;direct.trend=analysis.trend;direct.executionMode="TREND_FOLLOWING";direct.trendAligned=true;direct.touchNumber=z.touchNumber;direct.reversalGuard=analysis.reversalGuard;
    state.operation={id,asset,direction,engine:'PRICE_ACTION',profileKey:'M1:PRICE_ACTION',market:asset.endsWith('-OTC')?'OTC':'REGULAR',isOtc:asset.endsWith('-OTC'),recoveryMode:'NONE',timeframe:'M1',analysisTimeframe:'M1',expirationTimeframe:'M5',status:'DIRECT',direct,g1:null,g2:null};
    record(state.operation);
  }
  function snapshot(){const op=state.operation,s=op?.status==='MG2'?op.g2:op?.status==='MG1'?op.g1:op?.direct;return {operation:op,historyResetAt:Number(state.startedAt||0),radar:{engine:'PRICE_ACTION',timeframe:'M1',marketMode:'PRICE_ACTION',notice:'H1 Reteste • análise M1 / expiração M5 • sem Gale',monitored:available().filter(a=>{const rows=(hour[a]||[]).filter(c=>c.confirmed&&c.to<=clock());return rows.length>=24&&clock()-rows.at(-1).to<=2*H;}).length,opportunities:s?[s]:[],best:s||null,signalAccepted:!!s,entryAt:s?.entryAt||0,generatedAt:clock()},history:state.history};}
  return {tick,snapshot,get operation(){return state.operation;}};
}
module.exports={zones,rejection,zoneRetest,createPriceAction};

