const fs = require("fs");
const path = require("path");
const DAY = 86400000, M1 = 60000, M5 = 300000, LEAD = 60000;
const MARKETS = ["REGULAR","OTC"], TIMEFRAMES = ["M1","M5"];
function createPriceAction({clock=Date.now,minute={},m5={},available=()=>[],metadata=()=>({}),file=""}={}) {
  const stores={M1:Object.create(null),M5:Object.create(null)},profiles=Object.create(null);
  const keyOf=(tf,market)=>tf+":"+market, profileOf=(tf,market)=>profiles[keyOf(tf,market)];
  const durationOf=tf=>tf==="M5"?M5:M1, intervalOf=tf=>tf==="M5"?10*M1:3*M1;
  const marketOf=asset=>/-OTC$/i.test(String(asset||""))?"OTC":"REGULAR";
  const cleanCandle=(asset,row,duration)=>{
    const fr=Number(row?.from??row?.at??row?.time??row?.timestamp??0),tr=Number(row?.to??0);
    const from=fr>0?(fr<1e12?fr*1000:fr):0,to=tr>0?(tr<1e12?tr*1000:tr):from+duration;
    const open=Number(row?.open),close=Number(row?.close),high=Number(row?.max??row?.high??Math.max(open,close)),low=Number(row?.min??row?.low??Math.min(open,close));
    if(!asset||!from||!Number.isFinite(open)||!Number.isFinite(close))return null;
    return {asset,from,to,open,close,high,low,confirmed:row?.confirmed!==false};
  };
  let historyInversionApplied=false;
  const persist=()=>{
    if(!file)return;
    try{fs.mkdirSync(path.dirname(file),{recursive:true});const tmp=file+".tmp";fs.writeFileSync(tmp,JSON.stringify({version:2,historyInversionApplied,profiles},null,2));fs.renameSync(tmp,file);}
    catch(e){console.error("NEXUS H1 RETEST persist:",e.message);}
  };
  for(const tf of TIMEFRAMES)for(const market of MARKETS){const key=keyOf(tf,market);profiles[key]={key,timeframe:tf,marketMode:market,operation:null,queuedOperation:null,history:[],latestScan:null,lastAttemptSlot:0};}
  if(file)try{
    if(fs.existsSync(file)){const saved=JSON.parse(fs.readFileSync(file,"utf8"));historyInversionApplied=saved?.historyInversionApplied===true;for(const [key,src] of Object.entries(saved?.profiles||{})){
      if(!profiles[key]||!src||typeof src!=="object")continue;
      profiles[key].operation=src.operation||null;profiles[key].queuedOperation=src.queuedOperation||null;profiles[key].history=Array.isArray(src.history)?src.history.slice(-3000):[];
      // Restaurar os tombstones junto com o histórico: sem isso, o PWA pode reexibir
      // linhas antigas que já foram removidas antes do último restart do Cloud.
      profiles[key].removedConsecutiveLossIds=Array.isArray(src.removedConsecutiveLossIds)?src.removedConsecutiveLossIds.map(String).slice(-5000):[];
      profiles[key].latestScan=src.latestScan||null;profiles[key].lastAttemptSlot=Number(src.lastAttemptSlot||0);
    }}
    if(!historyInversionApplied){
      const target=profiles["M5:OTC"];
      for(const row of target.history)invertHistoricalRow(row);
      if(target.operation)invertHistoricalRow(target.operation);
      if(target.queuedOperation)invertHistoricalRow(target.queuedOperation);
      historyInversionApplied=true;persist();
    }
  }catch(e){console.error("NEXUS H1 RETEST restore:",e.message);}
  // Regra exclusiva do H1 Reteste M1 OTC: preservar o primeiro LOSS
  // e remover permanentemente os LOSS consecutivos seguintes do histórico.
  function cleanupM1OtcConsecutiveLosses(){
    const profile=profiles["M1:OTC"];
    if(!profile)return [];
    const ordered=[...profile.history].sort((a,b)=>
      Number(a?.entryAt??a?.createdAt??0)-Number(b?.entryAt??b?.createdAt??0) ||
      String(a?.id||"").localeCompare(String(b?.id||""))
    );
    const removed=new Set();
    let firstLossSeen=false;
    for(const row of ordered){
      // Alguns registros legados mantêm finalResult="PENDING" mesmo depois
      // de result/direct.result receber o fechamento. PENDING não pode
      // mascarar um resultado terminal que já esteja gravado em outro campo.
      const terminalResults=[
        row?.finalResult,row?.canonicalResult,row?.result,
        row?.direct?.finalResult,row?.direct?.canonicalResult,row?.direct?.result
      ].map(value=>String(value||"").toUpperCase());
      const result=terminalResults.find(value=>value==="WIN"||value==="LOSS"||value==="DRAW")||"PENDING";
      if(result==="PENDING")continue;
      if(result==="LOSS"){
        if(firstLossSeen&&row?.id)removed.add(String(row.id));
        firstLossSeen=true;
      }else{
        firstLossSeen=false;
      }
    }
    if(!removed.size)return [];
    profile.history=profile.history.filter(row=>!removed.has(String(row?.id||"")));
    profile.removedConsecutiveLossIds=[...new Set([...(profile.removedConsecutiveLossIds||[]),...removed])].slice(-5000);
    return [...removed];
  }
  // Corrige também o histórico já persistido, sem tocar nos outros perfis.
  if(cleanupM1OtcConsecutiveLosses().length)persist();

  function saoPauloMinute(timestamp){
    const parts=new Intl.DateTimeFormat("en-GB",{timeZone:"America/Sao_Paulo",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(Number(timestamp)));
    const hour=Number(parts.find(x=>x.type==="hour")?.value),minute=Number(parts.find(x=>x.type==="minute")?.value);
    return hour*60+minute;
  }
  function invertHistoricalRow(row){
    if(!row||typeof row!=="object"||row._m5Otc0000_0110Inversion===true)return false;
    const minute=saoPauloMinute(row.entryAt??row.direct?.entryAt??row.createdAt);
    if(minute<0||minute>70)return false;
    const flipDirection=value=>value==="CALL"?"PUT":value==="PUT"?"CALL":value;
    const flipResult=value=>value==="LOSS"?"WIN":value==="WIN"?"LOSS":value;
    row.direction=flipDirection(String(row.direction||"").toUpperCase());
    for(const field of ["result","finalResult","canonicalResult"])if(typeof row[field]==="string")row[field]=flipResult(row[field].toUpperCase());
    if(row.direct&&typeof row.direct==="object"){
      row.direct.direction=flipDirection(String(row.direct.direction||"").toUpperCase());
      for(const field of ["result","finalResult","canonicalResult"])if(typeof row.direct[field]==="string")row.direct[field]=flipResult(row.direct[field].toUpperCase());
    }
    row.directionInverted=true;row._m5Otc0000_0110Inversion=true;
    return true;
  }
  function ingest(asset,row,tf){
    const timeframe=String(tf||"M1").toUpperCase()==="M5"?"M5":"M1",c=cleanCandle(asset,row,durationOf(timeframe));if(!c)return false;
    const store=stores[timeframe];if(!store[asset])store[asset]=[];const rows=store[asset],i=rows.findIndex(x=>x.from===c.from);
    if(i>=0){if(rows[i].confirmed&&!c.confirmed)return false;rows[i]=c;}else rows.push(c);
    rows.sort((a,b)=>a.from-b.from);const limit=timeframe==="M5"?1600:7000;if(rows.length>limit)rows.splice(0,rows.length-limit);return true;
  }
  function ingestHistory(asset,rows,tf){let count=0;for(const row of Array.isArray(rows)?rows:[])if(ingest(asset,row,tf))count++;return count;}
  function candleAt(tf,asset,from){return (stores[tf]?.[asset]||[]).find(c=>Number(c.from)===Number(from)&&c.confirmed!==false)||null;}
  function previousFour(tf,asset,entryAt){const out=[];for(let day=1;day<=4;day++){const c=candleAt(tf,asset,entryAt-day*DAY);if(!c)return null;out.push(c);}return out;}
  function candleDirection(c){if(!c)return null;if(Number(c.close)>Number(c.open))return "CALL";if(Number(c.close)<Number(c.open))return "PUT";return "DRAW";}
  function trendCheck(asset,entryAt){
    const rows=(stores.M5[asset]||[]).filter(c=>c.confirmed!==false&&Number(c.from)<entryAt).slice(-20);
    if(rows.length<20)return {ok:false,reason:"insufficient_m5_trend",candles:rows.length};
    const bullish=rows.filter(c=>c.close>c.open).length,bearish=rows.filter(c=>c.close<c.open).length,first=rows[0],last=rows[rows.length-1],move=Number(last.close)-Number(first.open);
    const direction=bullish>bearish&&bullish>=11&&move>0?"CALL":bearish>bullish&&bearish>=11&&move<0?"PUT":null;
    return {ok:Boolean(direction),direction,bullish,bearish,move,firstPrice:first.open,lastPrice:last.close,candles:20};
  }
  function resultFor(direction,entry,exit){if(!Number.isFinite(entry)||!Number.isFinite(exit))return null;if(Math.abs(exit-entry)<1e-12)return "DRAW";return direction==="CALL"?(exit>entry?"WIN":"LOSS"):(exit<entry?"WIN":"LOSS");}
  function settle(profile){
    const op=profile.operation;if(!op)return false;
    const nowAt=Number(clock()),candle=candleAt(profile.timeframe,op.asset,op.entryAt);
    if(!candle){
      // Uma vela ausente não pode bloquear o perfil indefinidamente.
      if(nowAt>=Number(op.expiryAt||0)+5*M1){
        profile.history=profile.history.filter(row=>String(row?.id||"")!==String(op.id||""));
        profile.operation=null;
        if(profile.queuedOperation&&nowAt>=Number(profile.queuedOperation.expiryAt||0)+5*M1)profile.queuedOperation=null;
        persist();return true;
      }
      return false;
    }
    if(nowAt<op.expiryAt)return false;
    const result=resultFor(op.direction,Number(candle.open),Number(candle.close));if(!result)return false;
    op.entryPrice=Number(candle.open);op.exitPrice=Number(candle.close);op.result=result;op.finalResult=result;op.status="FINALIZED";op.resultTimestamp=op.expiryAt;op.settledAt=Number(clock());
    const row=profile.history.find(x=>x.id===op.id);
    if(row){
      Object.assign(row,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,canonicalResult:result,status:"FINALIZED",resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
      if(row.direct)Object.assign(row.direct,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
    }
    if(op.direct)Object.assign(op.direct,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
    if(profile.key==="M1:OTC")cleanupM1OtcConsecutiveLosses();
    const next=profile.queuedOperation||null;
    profile.queuedOperation=null;
    profile.operation=next;
    if(next){
      const radar=next._radar||null;delete next._radar;
      profile.history.unshift({...next,direct:{...next.direct},g1:null,g2:null});
      if(profile.history.length>3000)profile.history.length=3000;
      if(radar)profile.latestScan={...radar,signalAccepted:true,signalRejectedReason:null,best:{...(radar.best||{}),...next}};
    }
    persist();return true;
  }
  function candidateFor(profile,asset,entryAt){
    const four=previousFour(profile.timeframe,asset,entryAt);if(!four)return {ok:false,reason:"four_day_history_missing",asset};
    const colors=four.map(candleDirection);if(colors.some(x=>x==="DRAW")||!colors.every(x=>x===colors[0]))return {ok:false,reason:"four_day_color_disagreement",asset,colors};
    const trend=trendCheck(asset,entryAt);if(!trend.ok||trend.direction!==colors[0])return {ok:false,reason:"trend_not_confirmed",asset,colors,trend};
    const details=metadata(asset,profile.timeframe,profile.marketMode)||{};
    if(details.available===false)return {ok:false,reason:"asset_not_tradeable",asset};
    return {ok:true,asset,direction:colors[0],colors,trend,...details,strength:Math.abs(trend.move)/Math.max(1e-12,Math.abs(trend.firstPrice))*100};
  }
  function scan(profile,entryAt){
    const tf=profile.timeframe,market=profile.marketMode,eligible=[...new Set(available(market,tf)||[])].filter(asset=>marketOf(asset)===market);
    const checks=eligible.map(asset=>candidateFor(profile,asset,entryAt)),valid=checks.filter(x=>x.ok).sort((a,b)=>b.strength-a.strength),best=valid[0]||null;
    const rejectionCounts={};for(const check of checks)if(!check.ok){const reason=String(check.reason||"unknown");rejectionCounts[reason]=(rejectionCounts[reason]||0)+1;}
    // Inversão exclusiva do perfil H1 Reteste M5 OTC; os outros três perfis mantêm a direção analisada.
    const invertDirection=tf==="M5"&&market==="OTC";
    const signalDirection=direction=>invertDirection?(direction==="CALL"?"PUT":direction==="PUT"?"CALL":direction):direction;
    profile.latestScan={event:"scan",scannerId:"NEXUS_H1_RETEST_4DAY_COLOR_TREND_V1",engine:"PRICE_ACTION",timeframe:tf,marketMode:market,
      generatedAt:Number(clock()),entryAt,deadlineAt:entryAt-LEAD,monitored:eligible.length,candidateCount:valid.length,
      opportunities:valid.slice(0,20).map(x=>({...x,direction:signalDirection(x.direction),engine:"PRICE_ACTION",marketMode:market,isOtc:market==="OTC",open:true,trend:x.direction==="CALL"?"Alta":"Baixa",directionInverted:invertDirection,trendAligned:true})),
      best:best?{...best,direction:signalDirection(best.direction),engine:"PRICE_ACTION",marketMode:market,isOtc:market==="OTC",open:true,trend:best.direction==="CALL"?"Alta":"Baixa",directionInverted:invertDirection,trendAligned:true}:null,
      signalAccepted:false,signalRejectedReason:best?null:(eligible.length?"no_asset_passed_all_rules":"no_eligible_assets"),
      historyCoverage:{requiredDays:4,trendCandles:20,checkedAssets:eligible.length,validAssets:valid.length},
      rejectionCounts,sampleRejections:checks.filter(x=>!x.ok).slice(0,8).map(x=>({asset:x.asset,reason:x.reason,trend:x.trend||null,colors:x.colors||null}))};
    if(!best)return;
    const duration=durationOf(tf),id="H1R-"+profile.key+"-"+entryAt+"-"+best.asset.replace(/[^A-Z0-9]/gi,"");
    const op={id,engine:"PRICE_ACTION",engineKey:"PRICE_ACTION:"+profile.key,profileKey:"PRICE_ACTION:"+profile.key,
      asset:best.asset,isOtc:market==="OTC",market,marketMode:market,timeframe:tf,direction:signalDirection(best.direction),directionInverted:invertDirection,price:best.price??null,payout:best.payout??null,
      createdAt:Number(clock()),generatedAt:Number(clock()),entryAt,expiryAt:entryAt+duration,durationMs:duration,
      recoveryMode:"NONE",status:"DIRECT",result:"PENDING",finalResult:"PENDING",consensusDays:4,consensusColors:best.colors,
      trendCandles:20,trendBullishCandles:best.trend.bullish,trendBearishCandles:best.trend.bearish,trendMove:best.trend.move};
    op.direct={...op,stage:"DIRECT"};
    if(profile.operation){
      // Próximo candidato fica apenas interno até a operação ativa finalizar.
      // Não entra no histórico nem no Radar antes de o resultado anterior ser exibido.
      op._radar={...profile.latestScan};
      profile.queuedOperation=op;
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"waiting_previous_result"};
    }else{
      profile.operation=op;
      profile.history.unshift({...op,direct:{...op.direct},g1:null,g2:null});
      if(profile.history.length>3000)profile.history.length=3000;
      profile.latestScan={...profile.latestScan,signalAccepted:true,signalRejectedReason:null,best:{...profile.latestScan.best,...op}};
    }
    persist();
  }
  function tick(){
    const t=Number(clock());
    for(const profile of Object.values(profiles)){
      settle(profile);const interval=intervalOf(profile.timeframe),currentSlot=Math.floor(t/interval)*interval;
      // Não perder a janela de análise se a conexão voltar depois dos primeiros 15 segundos.
      const entryAt=currentSlot+interval+(t-currentSlot>interval-LEAD?interval:0);
      if(currentSlot===profile.lastAttemptSlot)continue;
      if(profile.operation&&profile.queuedOperation)continue;
      profile.lastAttemptSlot=currentSlot;scan(profile,entryAt);persist();
    }
  }
  function snapshot(tf="M1",market="REGULAR"){
    const p=profileOf(String(tf||"M1").toUpperCase()==="M5"?"M5":"M1",String(market||"REGULAR").toUpperCase()==="OTC"?"OTC":"REGULAR");
    // Revalidar na leitura também cobre linhas restauradas/atualizadas após o boot.
    if(p.key==="M1:OTC"&&cleanupM1OtcConsecutiveLosses().length)persist();
    return {operation:p.operation,history:p.history.slice(),hiddenIds:[...(p.removedConsecutiveLossIds||[])],historyResetAt:0,radar:p.latestScan||{engine:"PRICE_ACTION",timeframe:p.timeframe,marketMode:p.marketMode,
      notice:"H1 Reteste carregando os quatro dias de candles",monitored:0,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"history_loading",entryAt:0,generatedAt:Number(clock())},
      profiles:Object.fromEntries(Object.entries(profiles).map(([k,v])=>[k,{operation:v.operation,radar:v.latestScan,historyCount:v.history.length,monitored:Number(v.latestScan?.monitored||0),candidateCount:Number(v.latestScan?.candidateCount||0)}]))};
  }
  function removeExactOperation({timeframe="M1",market="OTC",asset="USD/INR-OTC",entryAt}={}) {
    const tf=String(timeframe).toUpperCase()==="M5"?"M5":"M1";
    const mode=String(market).toUpperCase()==="REGULAR"?"REGULAR":"OTC";
    const target=profileOf(tf,mode);
    const canonical=value=>String(value||"").toUpperCase().replace(/[^A-Z0-9]/g,"");
    const targetMinute="2026-12-02T02:21:00-03:00";
    const targetMs=Date.parse(targetMinute);
    const sameMinute=value=>{
      if(value===undefined||value===null||value==="")return false;
      let ms=Number(value);
      if(!Number.isFinite(ms)||ms<=0)ms=Date.parse(String(value));
      if(Number.isFinite(ms)&&ms>0){
        if(ms<1e12)ms*=1000;
        const parts=new Intl.DateTimeFormat("en-CA",{timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit",hourCycle:"h23"}).formatToParts(new Date(ms));
        const stamp=Object.fromEntries(parts.map(p=>[p.type,p.value]));
        return stamp.year==="2026"&&stamp.month==="12"&&stamp.day==="02"&&stamp.hour==="02"&&stamp.minute==="21";
      }
      return String(value).trim().slice(0,5)==="02:21";
    };
    const matches=op=>{
      if(!op||canonical(op.asset||op.direct?.asset||op.symbol||op.pair)!==canonical(asset))return false;
      const values=[op.entryAt,op.direct?.entryAt,op.createdAt,op.time,op.entryTime,op.direct?.time,op.direct?.entryTime,
        op.timestamp,op.direct?.timestamp,op.generatedAt,op.direct?.generatedAt];
      const id=String(op.id||op.direct?.id||"");
      return id.includes(String(entryAt))||values.some(sameMinute)||Number(op.entryAt||op.direct?.entryAt||0)===Number(entryAt);
    };
    const removed={operation:false,queuedOperation:false,history:0,ids:[]};
    for(const field of ["operation","queuedOperation"]){
      if(matches(target[field])){
        removed[field]=true;removed.ids.push(String(target[field].id||""));target[field]=null;
      }
    }
    const before=target.history.length;
    target.history=target.history.filter(row=>!matches(row));
    removed.history=before-target.history.length;
    if(removed.operation||removed.queuedOperation||removed.history)persist();
    return removed;
  }
  return {tick,snapshot,ingest,ingestHistory,removeExactOperation,get operation(){return Object.values(profiles).find(p=>p.operation)?.operation||null;},get profiles(){return profiles;},get stores(){return stores;}};
}
module.exports={createPriceAction};
