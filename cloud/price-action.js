const fs = require("fs");
const path = require("path");
const DAY = 86400000, M1 = 60000, M5 = 300000, LEAD = 60000;
const MARKETS = ["REGULAR","OTC"], TIMEFRAMES = ["M1","M5"];
function createPriceAction({clock=Date.now,minute={},m5={},available=()=>[],metadata=()=>({}),onResult=()=>{},file=""}={}) {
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
  for(const tf of TIMEFRAMES)for(const market of MARKETS){const key=keyOf(tf,market);profiles[key]={key,timeframe:tf,marketMode:market,operation:null,queuedOperation:null,validationRequired:false,history:[],latestScan:null,lastAttemptSlot:0,lastAttemptAt:0};}
  // Gate pós-LOSS reforçado: vale exclusivamente para H1 Reteste M1 OTC.
  // Os outros três perfis mantêm exatamente o comportamento anterior.
  const hardGated=profile=>Boolean(profile)&&profile.key==="M1:OTC";
  const resultOfRow=row=>{
    const found=[row?.result,row?.canonicalResult,row?.finalResult,row?.direct?.result,row?.direct?.canonicalResult,row?.direct?.finalResult]
      .map(x=>String(x||"").toUpperCase()).find(x=>["WIN","LOSS","DRAW"].includes(x));
    return found||"PENDING";
  };
  // Operação pública = a única que pode aparecer em Radar, Histórico, push, toast e Nexus Bot.
  function isPublicOperation(profile,op){
    if(!op||op.internalValidation===true)return false;
    if(hardGated(profile)){
      if(profile.validationRequired===true)return false;
      if(profile.operation!==op)return false;
    }
    return true;
  }
  // Estado salvo sem a flag (versão anterior ao gate) ou com linhas internas no histórico:
  // reconstrói a obrigação de validação a partir do último resultado público.
  function restoreM1OtcGate(profile,src){
    if(!hardGated(profile))return;
    profile.history=profile.history.filter(row=>row?.internalValidation!==true);
    if(typeof src?.validationRequired!=="boolean"){
      const settled=[...profile.history].map(row=>({row,at:Number(row?.entryAt||row?.direct?.entryAt||row?.createdAt||0),result:resultOfRow(row)}))
        .filter(x=>x.result!=="PENDING").sort((a,b)=>a.at-b.at).pop();
      if(settled?.result==="LOSS")profile.validationRequired=true;
    }
    // Operação ainda pendente após um LOSS público nunca pode ser pública.
    if(profile.validationRequired===true&&profile.operation&&profile.operation.internalValidation!==true&&resultOfRow(profile.operation)==="PENDING"){
      const id=String(profile.operation.id||"");
      profile.history=profile.history.filter(row=>String(row?.id||"")!==id);
      profile.operation.internalValidation=true;
    }
    if(profile.queuedOperation)delete profile.queuedOperation.internalValidation;
  }
  function normalizeLegacyRecord(src){
    if(!src||typeof src!=="object")return null;
    const direct=src.direct&&typeof src.direct==="object"?src.direct:{};
    const asset=String(src.asset||direct.asset||src.pair||direct.pair||"");
    if(!asset)return null;
    const entryAt=Number(src.entryAt||direct.entryAt||src.createdAt||direct.createdAt||0);
    const expiryAtRaw=Number(src.expiryAt||direct.expiryAt||0);
    const duration=expiryAtRaw>entryAt?expiryAtRaw-entryAt:Number(src.durationMs||direct.durationMs||0);
    const tf=String(src.timeframe||direct.timeframe||(duration>=M5?"M5":"M1")).toUpperCase()==="M5"?"M5":"M1";
    const market=String(src.market||src.marketMode||direct.market||direct.marketMode||marketOf(asset)).toUpperCase()==="OTC"?"OTC":"REGULAR";
    const expiryAt=expiryAtRaw>entryAt?expiryAtRaw:(entryAt?entryAt+durationOf(tf):0);
    const direction=String(src.direction||direct.direction||"").toUpperCase();
    const profileKey="PRICE_ACTION:"+tf+":"+market;
    const row={...src,id:String(src.id||"H1R-LEGACY-"+tf+"-"+market+"-"+entryAt+"-"+asset.replace(/[^A-Z0-9]/gi,"")),
      engine:"PRICE_ACTION",engineKey:profileKey,profileKey,asset,timeframe:tf,market,marketMode:market,
      isOtc:market==="OTC",direction,entryAt,expiryAt,durationMs:durationOf(tf),
      recoveryMode:"NONE",g1:null,g2:null};
    row.direct={...direct,asset,timeframe:tf,market,marketMode:market,direction,entryAt,expiryAt,
      durationMs:durationOf(tf),stage:"DIRECT"};
    if(!row.result)row.result="PENDING";
    if(!row.finalResult)row.finalResult=row.result;
    if(!row.status)row.status=row.result==="PENDING"?"DIRECT":"FINALIZED";
    return row;
  }
  function mergeLegacyHistory(rows){
    for(const raw of Array.isArray(rows)?rows:[]){
      const marker=String(raw?.engine||raw?.engineKey||raw?.profileKey||raw?.scannerId||"").toUpperCase();
      if(marker&&!marker.includes("PRICE_ACTION")&&!marker.includes("H1_RETEST"))continue;
      const row=normalizeLegacyRecord(raw);if(!row)continue;
      const target=profileOf(row.timeframe,row.market);
      if(!target.history.some(existing=>String(existing?.id||"")===row.id))target.history.push(row);
    }
    for(const profile of Object.values(profiles))
      if(profile.history.length>3000)profile.history.length=3000;
  }
  if(file)try{
    let saved={};
    if(fs.existsSync(file)){saved=JSON.parse(fs.readFileSync(file,"utf8"));historyInversionApplied=saved?.historyInversionApplied===true;for(const [key,src] of Object.entries(saved?.profiles||{})){
      if(!profiles[key]||!src||typeof src!=="object")continue;
      profiles[key].operation=src.operation||null;profiles[key].queuedOperation=src.queuedOperation||null;profiles[key].validationRequired=src.validationRequired===true;profiles[key].history=Array.isArray(src.history)?src.history.slice(-3000):[];
      // Restaurar os tombstones junto com o histórico: sem isso, o PWA pode reexibir
      // linhas antigas que já foram removidas antes do último restart do Cloud.
      profiles[key].removedConsecutiveLossIds=Array.isArray(src.removedConsecutiveLossIds)?src.removedConsecutiveLossIds.map(String).slice(-5000):[];
      profiles[key].latestScan=src.latestScan||null;profiles[key].lastAttemptSlot=Number(src.lastAttemptSlot||0);
      restoreM1OtcGate(profiles[key],src);
    }}
    // Migra o formato antigo de estado (history/operation no nível raiz) para
    // os quatro perfis isolados, sem descartar histórico H1 Reteste legado.
    mergeLegacyHistory(saved?.history);
    const migratePending=(raw,field)=>{
      if(!raw||typeof raw!=="object")return;
      const normalized=normalizeLegacyRecord(raw);if(!normalized)return;
      const target=profileOf(normalized.timeframe,normalized.market);
      if(field==="operation"&&target.operation)return;
      if(field==="queuedOperation"&&target.queuedOperation)return;
      if(field==="operation")target.operation=normalized;
      else target.queuedOperation=normalized;
      if(!target.history.some(row=>String(row?.id||"")===normalized.id))
        target.history.unshift({...normalized,direct:{...normalized.direct},g1:null,g2:null});
    };
    migratePending(saved?.operation,"operation");
    migratePending(saved?.queuedOperation,"queuedOperation");
    if(!historyInversionApplied){
      const target=profiles["M5:OTC"];
      for(const row of target.history)invertHistoricalRow(row);
      if(target.operation)invertHistoricalRow(target.operation);
      if(target.queuedOperation)invertHistoricalRow(target.queuedOperation);
      historyInversionApplied=true;persist();
    }
  }catch(e){console.error("NEXUS H1 RETEST restore:",e.message);}
  // H1 Reteste M1 OTC: mantém o primeiro LOSS de cada sequência e oculta
  // os LOSS consecutivos seguintes. Os IDs ocultados persistem como tombstones
  // para que snapshots e paginação do histórico não os reintroduzam após restart.
  function cleanupM1OtcConsecutiveLosses(profile){
    if(!profile || profile.key!=="M1:OTC")return [];
    const hidden=new Set((profile.removedConsecutiveLossIds||[]).map(String));
    const ordered=[...profile.history].sort((a,b)=>
      Number(a.entryAt||a.direct?.entryAt||a.createdAt||0)-Number(b.entryAt||b.direct?.entryAt||b.createdAt||0));
    let previousWasLoss=false;
    for(const row of ordered){
      const candidates=[row?.result,row?.canonicalResult,row?.finalResult,
        row?.direct?.result,row?.direct?.canonicalResult,row?.direct?.finalResult];
      const result=candidates.map(x=>String(x||"").toUpperCase())
        .find(x=>["WIN","LOSS","DRAW"].includes(x))||"PENDING";
      if(result==="LOSS"){
        const id=String(row?.id||"");
        if(previousWasLoss&&id)hidden.add(id);
        previousWasLoss=true;
      }else if(result==="WIN"||result==="DRAW")previousWasLoss=false;
    }
    profile.removedConsecutiveLossIds=[...hidden].slice(-5000);
    return profile.removedConsecutiveLossIds;
  }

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
  function hideInternalScan(profile,reason="internal_validation"){
    profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:reason};
  }
  // Ponto único de decisão: todo candidato passa por aqui antes de virar operação.
  // Com validação pendente ele vira operação interna (nunca em histórico/radar/push/bot).
  function placeOperation(profile,op){
    if(!op)return;
    if(profile.validationRequired===true){
      op.internalValidation=true;delete op._radar;profile.operation=op;hideInternalScan(profile);
    }else exposeOperation(profile,op);
  }
  function exposeOperation(profile,op){
    if(!op)return;
    if(hardGated(profile)&&profile.validationRequired===true){
      op.internalValidation=true;delete op._radar;profile.operation=op;hideInternalScan(profile);return;
    }
    op.internalValidation=false;profile.operation=op;
    profile.history.unshift({...op,direct:{...op.direct},g1:null,g2:null});
    if(profile.history.length>3000)profile.history.length=3000;
    const radar=op._radar||null;delete op._radar;
    if(radar)profile.latestScan={...radar,signalAccepted:true,signalRejectedReason:null,best:{...(radar.best||{}),...op}};
  }
  function settle(profile){
    const op=profile.operation;if(!op)return false;
    const nowAt=Number(clock()),candle=candleAt(profile.timeframe,op.asset,op.entryAt);
    if(!candle){
      if(nowAt>=Number(op.expiryAt||0)+5*M1){
        if(!op.internalValidation)profile.history=profile.history.filter(row=>String(row?.id||"")!==String(op.id||""));
        profile.operation=null;
        if(profile.queuedOperation&&nowAt>=Number(profile.queuedOperation.expiryAt||0)+5*M1)profile.queuedOperation=null;
        persist();return true;
      }
      return false;
    }
    if(nowAt<op.expiryAt)return false;
    const result=resultFor(op.direction,Number(candle.open),Number(candle.close));if(!result)return false;
    op.entryPrice=Number(candle.open);op.exitPrice=Number(candle.close);op.result=result;op.finalResult=result;op.status="FINALIZED";op.resultTimestamp=op.expiryAt;op.settledAt=Number(clock());
    const internal=op.internalValidation===true;
    if(!internal){try{onResult({profile,operation:op,result,internal:false});}catch(e){console.error("NEXUS H1 RETEST result callback:",e.message);}}
    if(internal){
      // Resultado de validação nunca é publicado; LOSS mantém validação ativa.
      profile.validationRequired=result!=="WIN";
    }else{
      const row=profile.history.find(x=>x.id===op.id);
      if(row){
        Object.assign(row,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,canonicalResult:result,status:"FINALIZED",resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
        if(row.direct)Object.assign(row.direct,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
      }
      if(result==="LOSS")profile.validationRequired=true;
    }
    const queued=profile.queuedOperation||null;profile.queuedOperation=null;profile.operation=null;
    if(queued)placeOperation(profile,queued);
    else if(profile.validationRequired)hideInternalScan(profile);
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
    const tf=profile.timeframe,market=profile.marketMode;
    let eligible=[];
    try {
      eligible=[...new Set(available(market,tf)||[])].filter(asset=>marketOf(asset)===market);
    } catch(error) {
      const message=String(error?.message||error).slice(0,240);
      profile.lastError={at:Number(clock()),stage:"available",message};
      profile.latestScan={event:"scan",engine:"PRICE_ACTION",timeframe:tf,marketMode:market,
        generatedAt:Number(clock()),entryAt,monitored:0,candidateCount:0,opportunities:[],best:null,
        signalAccepted:false,signalRejectedReason:"asset_catalog_error",
        rejectionCounts:{asset_catalog_error:1},sampleRejections:[],error:message};
      console.error("NEXUS H1 RETEST PROFILE CATALOG ERROR",JSON.stringify({profile:profile.key,message}));
      return;
    }
    const checks=[];
    for(const asset of eligible){
      try { checks.push(candidateFor(profile,asset,entryAt)); }
      catch(error) {
        const message=String(error?.message||error).slice(0,240);
        checks.push({ok:false,reason:"asset_scan_error",asset,error:message});
        console.error("NEXUS H1 RETEST ASSET SCAN ERROR",JSON.stringify({profile:profile.key,asset,message}));
      }
    }
    const valid=checks.filter(x=>x.ok).sort((a,b)=>b.strength-a.strength),best=valid[0]||null;
    const rejectionCounts={};for(const check of checks)if(!check.ok){const reason=String(check.reason||"unknown");rejectionCounts[reason]=(rejectionCounts[reason]||0)+1;}
    profile.lastError=null;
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
      op._radar={...profile.latestScan};profile.queuedOperation=op;
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"waiting_previous_result"};
    }else{
      placeOperation(profile,op);
      if(profile.operation===op&&op.internalValidation!==true)
        profile.latestScan={...profile.latestScan,signalAccepted:true,signalRejectedReason:null,best:{...profile.latestScan.best,...op}};
    }
    persist();
  }
  function tick(){
    const t=Number(clock());
    // Cada perfil tem sua própria fronteira de falha: uma exceção em Mercado
    // não pode interromper OTC, e M1 não pode interromper M5 (ou vice-versa).
    for(const profile of Object.values(profiles)){
      try {
        settle(profile);
        const interval=intervalOf(profile.timeframe),currentSlot=Math.floor(t/interval)*interval;
        // Não perder a janela de análise se a conexão voltar depois dos primeiros 15 segundos.
        const entryAt=currentSlot+interval+(t-currentSlot>interval-LEAD?interval:0);
        // Se a primeira varredura ocorreu antes do histórico/feed chegar,
        // reavalia o mesmo slot sem alterar a janela nem os critérios do sinal.
        // Perfis com operação pública ou validação interna aguardam a liquidação.
        if(currentSlot===profile.lastAttemptSlot){
          if(profile.operation||profile.queuedOperation)continue;
          if(t-Number(profile.lastAttemptAt||0)<5000)continue;
        }
        if(profile.operation&&profile.queuedOperation)continue;
        profile.lastAttemptSlot=currentSlot;profile.lastAttemptAt=t;
        scan(profile,entryAt);persist();
      } catch(error) {
        const message=String(error?.message||error).slice(0,240);
        profile.lastError={at:t,stage:"profile_tick",message};
        console.error("NEXUS H1 RETEST PROFILE TICK ERROR",JSON.stringify({
          profile:profile.key,timeframe:profile.timeframe,market:profile.marketMode,message
        }));
        // O próximo tick tenta novamente este perfil de forma isolada.
      }
    }
  }
  function snapshot(tf="M1",market="REGULAR"){
    const p=profileOf(String(tf||"M1").toUpperCase()==="M5"?"M5":"M1",String(market||"REGULAR").toUpperCase()==="OTC"?"OTC":"REGULAR");
    const hiddenIds=cleanupM1OtcConsecutiveLosses(p);
    if(hiddenIds.length)persist();
    const hidden=new Set(hiddenIds);
    const publicOp=profile=>isPublicOperation(profile,profile.operation)?profile.operation:null;
    // Última barreira (somente M1 OTC): com validação pendente o radar não carrega candidato.
    const publicRadar=profile=>{
      const scan=profile.latestScan;
      if(!hardGated(profile)||!scan||(profile.validationRequired!==true&&profile.operation?.internalValidation!==true))return scan;
      return {...scan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:scan.signalRejectedReason||"internal_validation"};
    };
    const rows=p.history.filter(row=>!hidden.has(String(row?.id||""))&&row?.internalValidation!==true);
    // Operações de validação são internas: não podem vazar por operação, radar ou perfis.
    return {operation:publicOp(p),history:rows.slice(),hiddenIds:[...hiddenIds],historyResetAt:0,radar:publicRadar(p)||{engine:"PRICE_ACTION",timeframe:p.timeframe,marketMode:p.marketMode,
      notice:"H1 Reteste carregando os quatro dias de candles",monitored:0,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"history_loading",entryAt:0,generatedAt:Number(clock())},
      profiles:Object.fromEntries(Object.entries(profiles).map(([k,v])=>[k,{operation:publicOp(v),radar:publicRadar(v),historyCount:v.history.length,monitored:Number(v.latestScan?.monitored||0),candidateCount:Number(v.latestScan?.candidateCount||0)}]))};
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
  return {tick,snapshot,isPublicOperation,ingest,ingestHistory,removeExactOperation,get operation(){return Object.values(profiles).find(p=>p.operation)?.operation||null;},get profiles(){return profiles;},get stores(){return stores;}};
}
module.exports={createPriceAction};
