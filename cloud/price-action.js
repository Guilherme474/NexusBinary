const fs = require("fs");
const path = require("path");
const DAY = 86400000, M1 = 60000, M5 = 300000, LEAD = 60000;
const SIGNAL_SEND_TOLERANCE_MS = {
  M1:Math.max(0,Number(process.env.NEXUS_SIGNAL_TOLERANCE_M1_MS)||5000),
  M5:Math.max(0,Number(process.env.NEXUS_SIGNAL_TOLERANCE_M5_MS)||15000)
};
const { updateQualityGate, seedQualityWindow } = require("./engine-quality-gate");
const { updateLearningState, seedLearningState, evaluateSignalRisk } = require("./engine-intelligence");
const MARKETS = ["REGULAR","OTC"], TIMEFRAMES = ["M1"];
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
  for(const tf of TIMEFRAMES)for(const market of MARKETS){const key=keyOf(tf,market);profiles[key]={key,timeframe:tf,marketMode:market,operation:null,queuedOperation:null,validationRequired:false,qualityPaused:false,qualityWindow:[],history:[],latestScan:null,lastAttemptSlot:0,lastAttemptAt:0,aiLearning:{}};}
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
      if(row.timeframe!=="M1")continue;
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
      profiles[key].operation=src.operation||null;profiles[key].queuedOperation=src.queuedOperation||null;
      // Restaurar operações internas em qualquer perfil H1 Reteste, sem reexpor após restart.
      profiles[key].history=Array.isArray(src.history)?src.history.slice(-3000):[];
      profiles[key].qualityWindow=Array.isArray(src.qualityWindow)?src.qualityWindow.map(x=>String(x).toUpperCase()).filter(x=>x==="WIN"||x==="LOSS").slice(-4):[];
      if(!profiles[key].qualityWindow.length)profiles[key].qualityWindow=seedQualityWindow(
        profiles[key].history.filter(row=>String(row?.result||row?.finalResult||"").toUpperCase()!=="PENDING")
          .sort((a,b)=>Number(a?.resultTimestamp||a?.entryAt||a?.createdAt||0)-Number(b?.resultTimestamp||b?.entryAt||b?.createdAt||0)));
      profiles[key].aiLearning=src.aiLearning&&typeof src.aiLearning==="object"?src.aiLearning:{};
      profiles[key].qualityPaused=src.qualityPaused===true||src.validationRequired===true;
      profiles[key].validationRequired=profiles[key].qualityPaused;
      // Restaurar os tombstones junto com o histórico: sem isso, o PWA pode reexibir
      // linhas antigas que já foram removidas antes do último restart do Cloud.
      profiles[key].removedConsecutiveLossIds=Array.isArray(src.removedConsecutiveLossIds)?src.removedConsecutiveLossIds.map(String).slice(-5000):[];
      profiles[key].latestScan=src.latestScan||null;profiles[key].lastAttemptSlot=Number(src.lastAttemptSlot||0);
    }}
    // Migra somente o perfil H1 Reteste M1; o motor M5 foi descontinuado.
    mergeLegacyHistory(saved?.history);
    for(const profile of Object.values(profiles)){
      if(!Array.isArray(profile.aiLearning?.outcomes)||!profile.aiLearning.outcomes.length){
        const settled=profile.history.filter(row=>["WIN","WIN_DIRECT","WIN_G1","LOSS"].includes(String(row?.result||row?.finalResult||"").toUpperCase()))
          .sort((a,b)=>Number(a?.resultTimestamp||a?.entryAt||a?.createdAt||0)-Number(b?.resultTimestamp||b?.entryAt||b?.createdAt||0));
        profile.aiLearning=seedLearningState(settled);
      }
    }
    for(const profile of Object.values(profiles)){
      if(!profile.qualityWindow.length){
        const settled=profile.history.filter(row=>String(row?.result||row?.finalResult||"").toUpperCase()!=="PENDING")
          .sort((a,b)=>Number(a?.resultTimestamp||a?.entryAt||a?.createdAt||0)-Number(b?.resultTimestamp||b?.entryAt||b?.createdAt||0));
        profile.qualityWindow=seedQualityWindow(settled);
      }
    }
    const migratePending=(raw,field)=>{
      if(!raw||typeof raw!=="object")return;
      const normalized=normalizeLegacyRecord(raw);if(!normalized)return;
      if(normalized.timeframe!=="M1")return;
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
    // A inversão histórica do antigo H1 Reteste M5 OTC não é mais aplicada:
    // esse motor foi removido e seus registros legados não são reativados.
  }catch(e){console.error("NEXUS H1 RETEST restore:",e.message);}
  // Todos os perfis do H1 Reteste usam recuperação interna após LOSS público.
  function requiresSilentPostLoss(profile){
    return ["M1:OTC","M1:REGULAR"].includes(profile?.key);
  }
  function updateProfileQuality(profile,result){
    const state={qualityWindow:profile.qualityWindow,qualityPaused:profile.qualityPaused,recoveryPublicationBlocked:profile.qualityPaused};
    const quality=updateQualityGate(state,result);
    profile.qualityWindow=quality.window;profile.qualityPaused=quality.paused;profile.validationRequired=quality.paused;
    return quality;
  }
  function cleanupConsecutiveLosses(profile){
    // Nunca ocultar nem remover resultados que já foram públicos.
    return [];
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
  function previousFour(tf,asset,entryAt){
    // Mercado regular: quatro candles diários de negociação, ignorando sábado e domingo.
    // OTC permanece com quatro dias corridos.
    const out=[],regular=marketOf(asset)==="REGULAR";
    for(let day=1;day<=10&&out.length<4;day++){
      const at=entryAt-day*DAY;
      if(regular){const weekday=new Date(at).getUTCDay();if(weekday===0||weekday===6)continue;}
      const c=candleAt(tf,asset,at);if(!c)return null;out.push(c);
    }
    return out.length===4?out:null;
  }
  function candleDirection(c){if(!c)return null;if(Number(c.close)>Number(c.open))return "CALL";if(Number(c.close)<Number(c.open))return "PUT";return "DRAW";}
  function trendCheck(asset,entryAt){
    const rows=(stores.M5[asset]||[]).filter(c=>c.confirmed!==false&&Number(c.from)<entryAt).slice(-20);
    if(rows.length<20)return {ok:false,reason:"insufficient_m5_trend",candles:rows.length};
    const bullish=rows.filter(c=>c.close>c.open).length,bearish=rows.filter(c=>c.close<c.open).length,first=rows[0],last=rows[rows.length-1],move=Number(last.close)-Number(first.open);
    const direction=bullish>bearish&&bullish>=11&&move>0?"CALL":bearish>bullish&&bearish>=11&&move<0?"PUT":null;
    return {ok:Boolean(direction),direction,bullish,bearish,move,firstPrice:first.open,lastPrice:last.close,candles:20};
  }
  function resultFor(direction,entry,exit){if(!Number.isFinite(entry)||!Number.isFinite(exit))return null;if(Math.abs(exit-entry)<1e-12)return "DRAW";return direction==="CALL"?(exit>entry?"WIN":"LOSS"):(exit<entry?"WIN":"LOSS");}
  function analyzeM5Otc45(asset,entryAt){
    const rows=(stores.M5[asset]||[]).filter(c=>c&&c.confirmed!==false&&Number(c.from)<Number(entryAt)).slice(-45);
    if(rows.length<45)return {ok:false,reason:"analysis_45_candles_missing",candles:rows.length,required:45};
    const avgRange=rows.reduce((sum,c)=>sum+Math.max(0,Number(c.high)-Number(c.low)),0)/45;
    if(!Number.isFinite(avgRange)||avgRange<=0)return {ok:false,reason:"analysis_45_invalid_candles",candles:45};
    const first=rows[0],last=rows[44],current=Number(last.close);
    let call=50,put=50;
    const evidence=[];
    const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
    const net=Number(last.close)-Number(first.open);
    const normalizedMove=net/(avgRange*45);
    const trendPoints=clamp(Math.abs(normalizedMove)*180,0,12);
    if(net>0){call+=trendPoints;put-=trendPoints;evidence.push("tendencia_45_alta");}
    else if(net<0){put+=trendPoints;call-=trendPoints;evidence.push("tendencia_45_baixa");}
    const bullish=rows.filter(c=>Number(c.close)>Number(c.open)).length;
    const bearish=rows.filter(c=>Number(c.close)<Number(c.open)).length;
    const candlePoints=clamp(Math.abs(bullish-bearish)/45*18,0,9);
    if(bullish>bearish){call+=candlePoints;put-=candlePoints;evidence.push("predominio_candles_alta");}
    else if(bearish>bullish){put+=candlePoints;call-=candlePoints;evidence.push("predominio_candles_baixa");}
    const recent=rows.slice(-10);
    const recentBody=recent.reduce((sum,c)=>sum+Math.abs(Number(c.close)-Number(c.open)),0);
    const recentNet=recent.reduce((sum,c)=>sum+(Number(c.close)-Number(c.open)),0);
    const momentum=recentBody>0?recentNet/recentBody:0;
    const momentumPoints=clamp(Math.abs(momentum)*10,0,10);
    if(momentum>0.12){call+=momentumPoints;put-=momentumPoints;evidence.push("momentum_recente_compra");}
    else if(momentum< -0.12){put+=momentumPoints;call-=momentumPoints;evidence.push("momentum_recente_venda");}
    const lows=rows.map(c=>Number(c.low)),highs=rows.map(c=>Number(c.high));
    const support=Math.min(...lows),resistance=Math.max(...highs);
    const nearSupport=current-support<=avgRange*1.5;
    const nearResistance=resistance-current<=avgRange*1.5;
    const recentFive=rows.slice(-5);
    const upperReject=recentFive.filter(c=>{
      const body=Math.abs(Number(c.close)-Number(c.open));
      const wick=Number(c.high)-Math.max(Number(c.open),Number(c.close));
      return wick>Math.max(body*1.2,avgRange*0.15);
    }).length;
    const lowerReject=recentFive.filter(c=>{
      const body=Math.abs(Number(c.close)-Number(c.open));
      const wick=Math.min(Number(c.open),Number(c.close))-Number(c.low);
      return wick>Math.max(body*1.2,avgRange*0.15);
    }).length;
    if(nearSupport&&lowerReject>=2){call+=9;evidence.push("rejeicao_suporte_pavio_inferior");}
    if(nearResistance&&upperReject>=2){put+=9;evidence.push("rejeicao_resistencia_pavio_superior");}
    const prior=rows.slice(-11,-1);
    const priorHigh=Math.max(...prior.map(c=>Number(c.high)));
    const priorLow=Math.min(...prior.map(c=>Number(c.low)));
    if(Number(last.high)>priorHigh&&current<priorHigh){put+=16;evidence.push("varredura_liquidez_acima");}
    if(Number(last.low)<priorLow&&current>priorLow){call+=16;evidence.push("varredura_liquidez_abaixo");}
    const callScore=Math.round(clamp(call,0,100)),putScore=Math.round(clamp(put,0,100));
    const direction=callScore>putScore?"CALL":putScore>callScore?"PUT":null;
    const score=Math.max(callScore,putScore),gap=Math.abs(callScore-putScore);
    if(!direction||score<58||gap<9)return {ok:false,reason:"analysis_45_no_clear_edge",candles:45,callScore,putScore,gap,evidence};
    return {ok:true,direction,score,callScore,putScore,gap,candles:45,
      bullish,bearish,netMove:net,avgRange,nearSupport,nearResistance,upperReject,lowerReject,evidence};
  }
  function exposeOperation(profile,op){
    if(!op)return false;
    const sentAt=Number(clock()),entryTime=Number(op.entry_time??op.entryAt),detectedAt=Number(op.detected_at??entryTime);
    const delayMs=sentAt-entryTime,tolerance=SIGNAL_SEND_TOLERANCE_MS[profile.timeframe]||5000;
    if(!entryTime||detectedAt!==entryTime||delayMs<0||delayMs>tolerance){
      console.warn("NEXUS H1 RETEST descartado: atrasado "+Math.max(0,delayMs/1000).toFixed(3)+" segundos",JSON.stringify({
        profile:profile.key,asset:op.asset,detected_at:detectedAt,entry_time:entryTime,
        checked_at:sentAt,delay_seconds:Number((delayMs/1000).toFixed(3)),tolerance_ms:tolerance,
        reason:delayMs>tolerance?"late_signal":"invalid_entry_timestamp"
      }));
      delete op._radar;
      profile.latestScan={...(profile.latestScan||{}),opportunities:[],best:null,signalAccepted:false,
        signalRejectedReason:delayMs>tolerance?"late_signal":"invalid_entry_timestamp"};
      return false;
    }
    op.sent_at=sentAt;op.delay_seconds=Number((delayMs/1000).toFixed(3));
    console.log("NEXUS H1 RETEST TIMING",JSON.stringify({profile:profile.key,asset:op.asset,
      detected_at:op.detected_at,entry_time:op.entry_time,sent_at:sentAt,delay_seconds:op.delay_seconds,
      broker_clock_skew_ms:delayMs,clock_source:"server_utc_epoch_ms"}));
    // A leitura de 45 candles só é aplicada ao sinal público do H1 Reteste M5 OTC.
    // Validações internas pós-LOSS nunca passam por esta análise nem são publicadas.
    let analysis45=null;
    if(profile.key==="M5:OTC"&&op.internalValidation!==true){
      analysis45=analyzeM5Otc45(op.asset,op.entryAt);
      if(!analysis45.ok){
        profile.latestScan={...(op._radar||profile.latestScan||{}),opportunities:[],best:null,
          signalAccepted:false,signalRejectedReason:analysis45.reason,analysis45};
        delete op._radar;
        return false;
      }
      const previousDirection=String(op.direction||"").toUpperCase();
      op.directionBefore45Analysis=previousDirection;
      op.direction=analysis45.direction;
      op.directionInvertedBy45Analysis=previousDirection!==op.direction;
      op.analysis45=analysis45;
      if(op.direct){op.direct.direction=op.direction;op.direct.directionBefore45Analysis=previousDirection;
        op.direct.directionInvertedBy45Analysis=op.directionInvertedBy45Analysis;op.direct.analysis45=analysis45;}
    }
    op.internalValidation=false;profile.operation=op;
    profile.history.unshift({...op,direct:{...op.direct},g1:null,g2:null});
    if(profile.history.length>3000)profile.history.length=3000;
    const radar=op._radar||null;delete op._radar;
    if(radar)profile.latestScan={...radar,signalAccepted:true,signalRejectedReason:null,
      analysis45:analysis45||radar.analysis45||null,best:{...(radar.best||{}),...op}};
    else if(analysis45)profile.latestScan={...profile.latestScan,signalAccepted:true,
      signalRejectedReason:null,analysis45,best:{...(profile.latestScan?.best||{}),...op}};
    return true;
  }
  function settle(profile){
    const op=profile.operation;if(!op)return false;
    const nowAt=Number(clock()),candle=candleAt(profile.timeframe,op.asset,op.entryAt);
    if(!candle){
      // Não manter uma operação expirada indefinidamente se a corretora não
      // entregar o candle exato. O coletor tenta novamente a cada 15s; após
      // 2 minutos de tolerância, liberar o perfil e retirar o PENDING sem
      // fabricar WIN/LOSS a partir de candle ausente.
      const settlementDeadline=Number(op.expiryAt||0)+2*M1;
      if(nowAt>=settlementDeadline){
        if(!op.internalValidation)profile.history=profile.history.filter(row=>String(row?.id||"")!==String(op.id||""));
        profile.operation=null;
        if(profile.queuedOperation&&nowAt>=Number(profile.queuedOperation.expiryAt||0)+2*M1)profile.queuedOperation=null;
        persist();return true;
      }
      return false;
    }
    if(nowAt<op.expiryAt)return false;
    const result=resultFor(op.direction,Number(candle.open),Number(candle.close));if(!result)return false;
    op.entryPrice=Number(candle.open);op.exitPrice=Number(candle.close);op.result=result;op.finalResult=result;op.status="FINALIZED";op.resultTimestamp=op.expiryAt;op.settledAt=Number(clock());
    const internal=op.internalValidation===true;
    profile.aiLearning=updateLearningState(profile.aiLearning,result);
    if(!internal){try{onResult({profile,operation:op,result,internal:false});}catch(e){console.error("NEXUS H1 RETEST result callback:",e.message);}}
    if(internal){
      // Resultado de validação nunca é publicado; LOSS mantém validação ativa.
      updateProfileQuality(profile,result);
    }else{
      const row=profile.history.find(x=>x.id===op.id);
      if(row){
        Object.assign(row,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,canonicalResult:result,status:"FINALIZED",resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
        if(row.direct)Object.assign(row.direct,{entryPrice:op.entryPrice,exitPrice:op.exitPrice,result,finalResult:result,resultTimestamp:op.resultTimestamp,settledAt:op.settledAt});
      }
      updateProfileQuality(profile,result);
    }
    // Nunca promover sinal enfileirado: entradas vencidas não são reavaliadas.
    if(profile.queuedOperation){
      console.warn("NEXUS H1 RETEST descartado: fila desativada",JSON.stringify({
        profile:profile.key,id:profile.queuedOperation.id,entry_time:profile.queuedOperation.entry_time||profile.queuedOperation.entryAt
      }));
      profile.queuedOperation=null;
    }
    profile.operation=null;
    if(profile.validationRequired){
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"internal_validation"};
    }
    persist();return true;
  }
  function candidateFor(profile,asset,entryAt){
    const detectedAt=Number(entryAt);
    const trigger=candleAt("M1",asset,detectedAt-M1);
    if(!trigger||Number(trigger.to)!==detectedAt||trigger.confirmed!==true)
      return {ok:false,reason:"trigger_candle_not_closed",asset,detected_at:detectedAt};
    const four=previousFour(profile.timeframe,asset,entryAt);if(!four)return {ok:false,reason:"four_day_history_missing",asset};
    const colors=four.map(candleDirection);if(colors.some(x=>x==="DRAW")||!colors.every(x=>x===colors[0]))return {ok:false,reason:"four_day_color_disagreement",asset,colors};
    const trend=trendCheck(asset,entryAt);if(!trend.ok||trend.direction!==colors[0])return {ok:false,reason:"trend_not_confirmed",asset,colors,trend};
    const details=metadata(asset,profile.timeframe,profile.marketMode)||{};
    if(details.available===false)return {ok:false,reason:"asset_not_tradeable",asset};
    return {ok:true,asset,direction:colors[0],colors,trend,...details,detected_at:detectedAt,entry_time:detectedAt,
      strength:Math.abs(trend.move)/Math.max(1e-12,Math.abs(trend.firstPrice))*100};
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
      generatedAt:Number(clock()),entryAt,detected_at:entryAt,entry_time:entryAt,deadlineAt:entryAt,monitored:eligible.length,candidateCount:valid.length,
      opportunities:valid.slice(0,20).map(x=>({...x,direction:signalDirection(x.direction),engine:"PRICE_ACTION",marketMode:market,isOtc:market==="OTC",open:true,trend:x.direction==="CALL"?"Alta":"Baixa",directionInverted:invertDirection,trendAligned:true})),
      best:best?{...best,direction:signalDirection(best.direction),engine:"PRICE_ACTION",marketMode:market,isOtc:market==="OTC",open:true,trend:best.direction==="CALL"?"Alta":"Baixa",directionInverted:invertDirection,trendAligned:true}:null,
      signalAccepted:false,signalRejectedReason:best?null:(eligible.length?"no_asset_passed_all_rules":"no_eligible_assets"),
      historyCoverage:{requiredDays:4,trendCandles:20,checkedAssets:eligible.length,validAssets:valid.length},
      rejectionCounts,sampleRejections:checks.filter(x=>!x.ok).slice(0,8).map(x=>({asset:x.asset,reason:x.reason,trend:x.trend||null,colors:x.colors||null}))};
    if(!best)return;
    const riskRows=(stores[tf]?.[best.asset]||[]).filter(c=>Number(c.to)<=Number(entryAt)-LEAD&&c.confirmed!==false).slice(-30);
    const aiRisk=evaluateSignalRisk({candles:riskRows,direction:signalDirection(best.direction),learning:profile.aiLearning,timeframe:tf});
    if(aiRisk.blocked){
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,
        signalRejectedReason:"ai_risk_pause",aiRisk:{score:aiRisk.score,reasons:aiRisk.reasons}};
      return;
    }
    const duration=durationOf(tf),id="H1R-"+profile.key+"-"+entryAt+"-"+best.asset.replace(/[^A-Z0-9]/gi,"");
    const op={id,engine:"PRICE_ACTION",engineKey:"PRICE_ACTION:"+profile.key,profileKey:"PRICE_ACTION:"+profile.key,
      asset:best.asset,isOtc:market==="OTC",market,marketMode:market,timeframe:tf,direction:signalDirection(best.direction),directionInverted:invertDirection,price:best.price??null,payout:best.payout??null,
      createdAt:Number(clock()),generatedAt:Number(clock()),entryAt,detected_at:Number(best.detected_at||entryAt),
      entry_time:Number(best.entry_time||entryAt),expiryAt:entryAt+duration,durationMs:duration,
      recoveryMode:"NONE",status:"DIRECT",result:"PENDING",finalResult:"PENDING",consensusDays:4,consensusColors:best.colors,
      trendCandles:20,trendBullishCandles:best.trend.bullish,trendBearishCandles:best.trend.bearish,trendMove:best.trend.move,aiRisk};
    op.direct={...op,stage:"DIRECT"};
    if(profile.operation){
      console.warn("NEXUS H1 RETEST descartado: operação anterior ativa",JSON.stringify({
        profile:profile.key,id:op.id,entry_time:op.entry_time,reason:"active_operation_no_queue"
      }));
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"active_operation_no_queue"};
      persist();return;
    }else if(requiresSilentPostLoss(profile)&&profile.qualityPaused){
      op.internalValidation=true;profile.operation=op;
      profile.latestScan={...profile.latestScan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"internal_validation"};
    }else{
      const exposed=exposeOperation(profile,op);
      if(exposed)profile.latestScan={...profile.latestScan,signalAccepted:true,signalRejectedReason:null,best:{...profile.latestScan.best,...op}};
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
        const entryAt=currentSlot,delayMs=t-entryAt,tolerance=SIGNAL_SEND_TOLERANCE_MS[profile.timeframe]||5000;
        // Um único disparo na abertura do slot. Se o processo chegar atrasado,
        // consome o slot e descarta; não existe retry nem fila retroativa.
        if(currentSlot===profile.lastAttemptSlot)continue;
        profile.lastAttemptSlot=currentSlot;profile.lastAttemptAt=t;
        if(delayMs<0||delayMs>tolerance){
          console.warn("NEXUS H1 RETEST descartado: atrasado "+Math.max(0,delayMs/1000).toFixed(3)+" segundos",JSON.stringify({
            profile:profile.key,detected_at:entryAt,entry_time:entryAt,checked_at:t,
            delay_seconds:Number((delayMs/1000).toFixed(3)),tolerance_ms:tolerance,reason:"late_signal_slot"
          }));
          persist();continue;
        }
        if(profile.operation){
          profile.queuedOperation=null;
          console.warn("NEXUS H1 RETEST descartado: operação anterior ativa",JSON.stringify({
            profile:profile.key,entry_time:entryAt,reason:"active_operation_no_queue"
          }));
          persist();continue;
        }
        profile.queuedOperation=null;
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
  function validationIsActive(profile){
    if(!requiresSilentPostLoss(profile))return false;
    return profile?.qualityPaused===true || profile?.validationRequired===true ||
      profile?.operation?.internalValidation===true ||
      profile?.operation?.internalRecovery===true ||
      profile?.queuedOperation?.internalValidation===true ||
      profile?.queuedOperation?.internalRecovery===true;
  }
  function publicRadar(profile){
    const scan=profile?.latestScan||{engine:"PRICE_ACTION",timeframe:profile?.timeframe,marketMode:profile?.marketMode,
      notice:"H1 Reteste carregando os quatro dias de candles",monitored:0,opportunities:[],best:null,
      signalAccepted:false,signalRejectedReason:"history_loading",entryAt:0,generatedAt:Number(clock())};
    if(!validationIsActive(profile))return scan;
    return {...scan,opportunities:[],best:null,signalAccepted:false,signalRejectedReason:"internal_validation"};
  }
  function markPublished(signalId,sentAt,delaySeconds){
    for(const profile of Object.values(profiles)){
      const op=profile.operation;
      if(!op||String(op.id)!==String(signalId))continue;
      op.signal_sent=true;op.sent_at=Number(sentAt)||Number(clock());
      op.delay_seconds=Number(delaySeconds)||0;
      if(op.direct){op.direct.signal_sent=true;op.direct.sent_at=op.sent_at;op.direct.delay_seconds=op.delay_seconds;}
      const row=profile.history.find(item=>String(item?.id||"")===String(signalId));
      if(row){
        Object.assign(row,{signal_sent:true,detected_at:op.detected_at,entry_time:op.entry_time,
          sent_at:op.sent_at,delay_seconds:op.delay_seconds});
        if(row.direct)Object.assign(row.direct,{signal_sent:true,detected_at:op.detected_at,
          entry_time:op.entry_time,sent_at:op.sent_at,delay_seconds:op.delay_seconds});
      }
      persist();return true;
    }
    return false;
  }
  function snapshot(tf="M1",market="REGULAR"){
    // H1 Reteste M5 foi removido; chamadas legadas são redirecionadas ao M1.
    const p=profileOf("M1",String(market||"REGULAR").toUpperCase()==="OTC"?"OTC":"REGULAR");
    const hiddenIds=cleanupConsecutiveLosses(p);
    if(hiddenIds.length)persist();
    const hidden=new Set(hiddenIds);
    // A validação pós-LOSS bloqueia operação e radar; só volta a publicar após WIN interno.
    const internal=validationIsActive(p);
    return {operation:internal?null:p.operation,history:p.history.filter(row=>!hidden.has(String(row?.id||""))).slice(),hiddenIds:[...hiddenIds],historyResetAt:0,radar:publicRadar(p),
      profiles:Object.fromEntries(Object.entries(profiles).map(([k,v])=>[k,{operation:validationIsActive(v)?null:v.operation,radar:publicRadar(v),historyCount:v.history.length,monitored:Number(v.latestScan?.monitored||0),candidateCount:validationIsActive(v)?0:Number(v.latestScan?.candidateCount||0)}]))};
  }
  function removeExactOperation({timeframe="M1",market="OTC",asset="USD/INR-OTC",entryAt}={}) {
    const tf="M1";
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
  return {tick,snapshot,ingest,ingestHistory,removeExactOperation,markPublished,get operation(){return Object.values(profiles).find(p=>p.operation)?.operation||null;},get profiles(){return profiles;},get stores(){return stores;}};
}
module.exports={createPriceAction};
