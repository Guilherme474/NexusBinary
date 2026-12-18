const defaultAssets = [
  {name:'EUR/USD',flag:'🇪🇺🇺🇸',price:1.08452,vol:.00012},
  {name:'GBP/USD',flag:'🇬🇧🇺🇸',price:1.27184,vol:.00015},
  {name:'USD/JPY',flag:'🇺🇸🇯🇵',price:147.420,vol:.024},
  {name:'AUD/USD',flag:'🇦🇺🇺🇸',price:.65718,vol:.00011},
  {name:'USD/CAD',flag:'🇺🇸🇨🇦',price:1.38120,vol:.00013},
  {name:'EUR/JPY',flag:'🇪🇺🇯🇵',price:159.870,vol:.022},
  {name:'GBP/JPY',flag:'🇬🇧🇯🇵',price:187.410,vol:.026},
  {name:'NZD/USD',flag:'🇳🇿🇺🇸',price:.61240,vol:.00011}
];
let assets=[...defaultAssets];
let assetIndex=0;
let selectedTimeframe=(localStorage.getItem('nexusStrategyTf')||'M1').toUpperCase();
let selectedSignalSource='IQ_OPTION';
localStorage.setItem('nexusSignalSource','IQ_OPTION');
let quotexHistoryRows=[];
let selectedRecovery=(localStorage.getItem('nexusRecoveryMode')||'G1').toUpperCase();
if(!['NONE','G1'].includes(selectedRecovery)){selectedRecovery='G1';localStorage.setItem('nexusRecoveryMode','G1');localStorage.setItem('nexusMG1','1');}
let points=[];
let chartCandles=[];
let demoMode=true;
let lastServerEventAt=0;
let serverClockOffset=0;
let relayPollTimer=null;
let relayLastId=Number(localStorage.getItem('nexusRelayLastId')||0);
let relayBusy=false;
let intentionalDemo=false;
let pendingMg1=null;
let breakerUntil=Number(localStorage.getItem('nexusBreakerUntil')||0);
const MIN_SCORE_REAL=86;
const MIN_EDGE_REAL=20;
const MIN_SCORE_OTC=92;
const MIN_EDGE_OTC=24;
const MIN_PAYOUT=80;
const SIGNAL_COOLDOWN_MS=15*60*1000;
const MIN_LEAD_REAL=8000;
const MAX_SCAN_AGE_M1=45000;
const MAX_SIGNALS_PER_DAY=12;
const MAX_LOSS_STREAK=3;
const BREAKER_MS=30*60*1000;
let activeSignal=null;
let latestScan=null;
let scansByTf={};
let lastDirection='WAIT';
let cloudTransportOnline=false;
let cloudIqConnected=false;
let cloudLastSnapshotAt=0;
let cloudSnapshotReceived=false;
let lastCloudRawSnapshot=null;
const cloudLiveByTf={
  M1:{operation:null,radar:null,chart:null},
  M5:{operation:null,radar:null,chart:null}
};

let lastCloudSignalPaintKey='';
let iqLive=false;
let demoScanTimer=null;
let entryState='WAIT';
let entryPulseDone=false;
let demoMgPending=null;
let iqMarketMeta={};
let historyMarketFilter='ALL';
let cloudStatsMatrix=null;
let cloudStatsScope=null;
let cloudPagedHistory=[];
let cloudHistoryPageOffset=0;
let cloudHistoryPageTotal=0;
let cloudHistoryHasMore=false;
let cloudHistoryPageLoading=false;
let historyResultRefreshPending=false;
let cloudHistoryPageLoadedOnce=false;
let cloudHistoryRetryAt=0;
let cloudTodayKey='';
let historySelectedDate='';
let priceActionHistoryResetAt=0;
const H1_M1_OTC_HIDDEN_IDS_KEY='nexusH1M1OtcHiddenIdsV1';
let h1M1OtcHiddenIds=new Set();
let cloudHistoryStats=null;
let cloudHistoryDays=[];
const cloudHistoryViewCache=new Map();
function historyViewKey(tf=selectedTimeframe,recovery=selectedRecovery,market=historyMarketFilter,date=historySelectedDate||cloudTodayKey||saoPauloDateKey(),engineMode=marketMode()){
  return [signalSource(),String(date||''),String(tf||'M1').toUpperCase(),String(recovery||'NONE').toUpperCase(),String(market||'ALL').toUpperCase(),String(engineMode).toUpperCase(),String(localStorage.getItem('nexusPriceActionMarket')||'REGULAR').toUpperCase()].join('|');
}
function saveHistoryViewCache(){
  const stats=currentCloudStats(),key=historyViewKey();
  if(!cloudHistoryPageLoadedOnce&&!cloudPagedHistory.length&&!stats)return;
  cloudHistoryViewCache.delete(key);
  cloudHistoryViewCache.set(key,{
    rows:cloudPagedHistory.slice(),offset:cloudHistoryPageOffset,total:cloudHistoryPageTotal,
    hasMore:cloudHistoryHasMore,stats:stats?{...stats}:null,refreshedAt:Date.now()
  });
  if(cloudHistoryViewCache.size>24)cloudHistoryViewCache.delete(cloudHistoryViewCache.keys().next().value);
}
function restoreHistoryViewCache(){
  const cached=cloudHistoryViewCache.get(historyViewKey());
  if(!cached)return false;
  cloudPagedHistory=cached.rows.slice();cloudHistoryPageOffset=cached.offset;cloudHistoryPageTotal=cached.total;
  cloudHistoryHasMore=cached.hasMore;cloudHistoryPageLoading=false;cloudHistoryPageLoadedOnce=true;
  cloudHistoryStats=cached.stats?{...cached.stats}:null;
  return true;
}
function switchHistoryViewInstant(load=true){
  cloudHistoryStats=null;resetHistoryPaging();
  const key=historyViewKey(),cached=cloudHistoryViewCache.get(key);
  const restored=restoreHistoryViewCache();
  // Mostra o cache imediatamente, mas não mantém uma visão antiga indefinidamente.
  renderHistory();
  // Ao abrir a aba, sempre valida a primeira página diretamente no Cloud.
  // O cache serve para exibição imediata, não como motivo para pular a atualização.
  if(load)requestMoreHistory(true);
}
let nexusOperation=null;
const CLOUD_SOURCE_OF_TRUTH=true;
const OPERATION_KEY='nexusActiveOperationV60';
const LAST_FINISHED_KEY='nexusLastOperationFinishedAtV60';

const $=id=>document.getElementById(id);
const qsa=q=>[...document.querySelectorAll(q)];
const pad=n=>String(n).padStart(2,'0');
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));

// Relógio visual e contagens regressivas seguem diretamente o relógio do aparelho.
function serverNow(){return Date.now();}
function syncServerClock(){
  serverClockOffset=0;
  if($('clockSkew'))$('clockSkew').textContent='0 ms';
}
function timeNow(ts=Date.now()){
  const d=new Date(Number(ts));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function timeShort(ts=Date.now()){
  const d=new Date(Number(ts));
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function tfSeconds(tf){return tf==='M1'?60:tf==='M15'?900:300;}
function expiryLabelForTf(tf){const t=String(tf||'M1').toUpperCase();return t==='M5'?'5 minutos':t==='M15'?'15 minutos':'1 minuto';}
function originalSignalSummary(){
  const d=nexusOperation?.direct;
  if(!d?.asset||!Number.isFinite(Number(d.entryAt)))return '';
  const dir=String(nexusOperation?.direction||d.direction||'').toUpperCase();
  const tf=String(d.timeframe||'M1').toUpperCase();
  return `${d.asset}${dir?` • ${dir}`:''} • ${timeShort(d.entryAt)} • ${tf}`;
}
function tfMs(tf){return tfSeconds(tf)*1000;}
function tfMinutes(tf){return Math.max(1,Math.round(tfSeconds(tf)/60));}
function formatCountdown(ms){
  const total=Math.max(0,Math.ceil(ms/1000));
  const m=Math.floor(total/60),s=total%60;
  return `${pad(m)}:${pad(s)}`;
}
function toast(msg){const t=$('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._x);t._x=setTimeout(()=>t.classList.remove('show'),2600);}
let nexusResultToastTimer=null,nexusResultToastActive=false;
const nexusResultToastQueue=[];
function showNextNexusResultToast(){
  if(nexusResultToastActive||!nexusResultToastQueue.length)return;
  const evt=nexusResultToastQueue.shift(),result=String(evt?.result||'').toUpperCase();
  if(!['WIN','WIN_DIRECT','WIN_G1','LOSS'].includes(result)){showNextNexusResultToast();return;}
  let el=document.getElementById('nexusResultToast');
  if(!el){
    el=document.createElement('div');el.id='nexusResultToast';el.setAttribute('role','status');el.setAttribute('aria-live','polite');
    Object.assign(el.style,{position:'fixed',top:'calc(env(safe-area-inset-top, 0px) + 14px)',left:'50%',transform:'translate(-50%, -14px)',
      zIndex:'2147483000',width:'min(520px, calc(100vw - 36px))',boxSizing:'border-box',padding:'0',
      borderRadius:'25px',background:'#030906',color:'#fff',boxShadow:'0 16px 42px rgba(0,0,0,.58)',
      opacity:'0',transition:'opacity .22s ease, transform .22s ease',pointerEvents:'auto',fontFamily:'inherit',
      overflow:'hidden',border:'1px solid rgba(0,230,118,.24)'});
    const rail=document.createElement('div');rail.id='nexusResultToastRail';
    Object.assign(rail.style,{position:'absolute',left:'0',top:'12px',bottom:'12px',width:'5px',borderRadius:'0 6px 6px 0',background:'#00e676',boxShadow:'0 0 16px rgba(0,230,118,.65)'});
    const layout=document.createElement('div');
    Object.assign(layout.style,{display:'grid',width:'100%',gridTemplateColumns:'44px minmax(0,1fr) auto',alignItems:'center',gap:'11px',padding:'12px 14px 12px 16px',minHeight:'78px',boxSizing:'border-box'});
    const icon=document.createElement('div');icon.id='nexusResultToastIcon';
    Object.assign(icon.style,{width:'44px',height:'44px',borderRadius:'14px',display:'grid',placeItems:'center',fontSize:'25px',fontWeight:'900',background:'rgba(0,230,118,.10)',border:'1px solid rgba(0,230,118,.22)',color:'#00e676'});
    const content=document.createElement('div');content.style.minWidth='0';
    const kicker=document.createElement('div');kicker.textContent='NEXUS / RESULTADO';
    Object.assign(kicker.style,{fontSize:'9px',fontWeight:'900',letterSpacing:'1.5px',color:'#aab7af',marginBottom:'7px'});
    const heading=document.createElement('div');heading.id='nexusResultToastTitle';
    Object.assign(heading.style,{fontWeight:'950',fontSize:'clamp(15px, 3.8vw, 20px)',letterSpacing:'.3px',lineHeight:'1.08',marginBottom:'8px'});
    const body=document.createElement('div');body.id='nexusResultToastBody';
    Object.assign(body.style,{fontSize:'clamp(10px, 2.5vw, 12px)',fontWeight:'650',lineHeight:'1.35',color:'#e4ebe6',overflowWrap:'anywhere'});
    content.append(kicker,heading,body);
    const badge=document.createElement('div');badge.id='nexusResultToastBadge';
    Object.assign(badge.style,{padding:'6px 10px',borderRadius:'12px',fontSize:'10px',fontWeight:'950',letterSpacing:'.6px',background:'rgba(0,230,118,.10)',border:'1px solid rgba(0,230,118,.25)',color:'#00e676',whiteSpace:'nowrap',alignSelf:'center',justifySelf:'end',marginLeft:'auto'});
    layout.append(icon,content,badge);el.append(rail,layout);document.body.appendChild(el);
  }
  nexusResultToastActive=true;
  const win=result.startsWith('WIN'),accent=win?'#00e676':'#ff4d68';
  el.querySelector('#nexusResultToastRail').style.background=accent;
  el.querySelector('#nexusResultToastRail').style.boxShadow='0 0 16px '+(win?'rgba(0,230,118,.65)':'rgba(255,77,104,.65)');
  const icon=el.querySelector('#nexusResultToastIcon');
  icon.textContent=win?'✓':'×';icon.style.color=accent;icon.style.borderColor=win?'rgba(0,230,118,.22)':'rgba(255,77,104,.25)';icon.style.background=win?'rgba(0,230,118,.10)':'rgba(255,77,104,.10)';
  const title=el.querySelector('#nexusResultToastTitle');
  const stage=String(evt?.stage||'').toUpperCase();
  title.textContent=win?(result==='WIN_G1'?'WIN G1':result==='WIN_DIRECT'?'WIN DIRETO':stage==='MG1'?'WIN G1':'WIN DIRETO'):'LOSS';
  title.style.color=accent;
  const asset=String(evt?.asset||'').toUpperCase();
  const tf=String(evt?.timeframe||'M1').toUpperCase();
  const market=String(evt?.marketMode||evt?.market|| (asset.includes('OTC')?'OTC':'MERCADO')).toUpperCase();
  const direction=String(evt?.direction||'').toUpperCase();
  el.querySelector('#nexusResultToastBody').textContent=[asset,tf,market,direction].filter(Boolean).join(' • ');
  const badge=el.querySelector('#nexusResultToastBadge');
  badge.textContent=result==='WIN_G1'?'WIN G1':result==='WIN_DIRECT'?'WIN DIRETO':result;badge.style.color=accent;badge.style.borderColor=win?'rgba(0,230,118,.25)':'rgba(255,77,104,.28)';badge.style.background=win?'rgba(0,230,118,.10)':'rgba(255,77,104,.10)';
  el.classList.add('show');el.style.opacity='1';el.style.transform='translate(-50%, 0)';
  if(nexusResultToastTimer)clearTimeout(nexusResultToastTimer);
  nexusResultToastTimer=setTimeout(()=>{
    el.style.opacity='0';el.style.transform='translate(-50%, -14px)';el.classList.remove('show');
    nexusResultToastActive=false;nexusResultToastTimer=setTimeout(showNextNexusResultToast,180);
  },8500);
}
function showNexusResultToast(evt){
  const result=String(evt?.result||'').toUpperCase();
  if(!['WIN','WIN_DIRECT','WIN_G1','LOSS'].includes(result))return;
  const eventKey=String(evt?.signal_id||evt?.signalId||evt?.id||[evt?.asset,evt?.entryAt,evt?.result].join('|'));
  if(!eventKey)return;
  let seen=[];
  try{seen=JSON.parse(localStorage.getItem('nexusRadarResultToastIds')||'[]');if(!Array.isArray(seen))seen=[];}catch(_){}
  if(seen.includes(eventKey)||nexusResultToastQueue.some(x=>String(x?.signal_id||x?.id||'')===eventKey))return;
  seen.push(eventKey);try{localStorage.setItem('nexusRadarResultToastIds',JSON.stringify(seen.slice(-100)));}catch(_){}
  nexusResultToastQueue.push(evt);
  showNextNexusResultToast();
}
window.NexusBinaryShowResultToast=showNexusResultToast;
function notify(title,body){
  if(!$('notifToggle').checked)return;
  try{if(window.NexusAndroid)NexusAndroid.notifySignal(title,body);}catch(e){}
}
function notifySignalOnce(s){
  if(!s?.id)return;
  const key=String(s.id),saved=localStorage.getItem('nexusLastNotifiedSignalId');
  if(saved===key)return;
  localStorage.setItem('nexusLastNotifiedSignalId',key);
  const asset=String(s.asset||'').toUpperCase();
  const tf=String(s.timeframe||'M1').toUpperCase();
  const dir=String(s.direction||'').toUpperCase();
  const stage=String(s.stage||'').toUpperCase(),isG1=stage==='MG1',isG2=stage==='MG2';
  const originalEntryAt=Number(s.originalEntryAt||nexusOperation?.direct?.entryAt||s.entryAt);
  if(isG1||isG2){
    const gale=isG2?'G2':'G1';
    notify(`NEXUS • ${gale} - ${asset} ${tf} ${dir}`,
           `Horário do sinal ${timeShort(originalEntryAt)}`);
  }else{
    notify(`NEXUS - ${asset} ${tf} ${dir}`,
           `Entrada ${timeShort(s.entryAt)}`);
  }
}
function notifyResultOnce(evt,wasActive=false){
  if(!evt?.id||evt.result==='VOID')return;
  const resultAt=Number(evt.resultTimestamp||evt.timestamp||0);
  // Resultado recuperado ao reabrir o app não dispara notificação atrasada.
  if(!wasActive || !Number.isFinite(resultAt) || Math.abs(serverNow()-resultAt)>90000)return;
  const key=`${evt.id}:${evt.result}`,saved=localStorage.getItem('nexusLastNotifiedResultId');
  if(saved===key)return;
  localStorage.setItem('nexusLastNotifiedResultId',key);
  const body=`${evt.asset} ${evt.timeframe||'M1'} • ${evt.direction} • ${fmtPrice(evt.entryPrice,evt.asset)} → ${fmtPrice(evt.exitPrice,evt.asset)}`;
  showNexusResultToast({...evt,body});
  notify(`NEXUS • ${evt.result}${evt.stage==='MG2'?' • MG2':evt.stage==='MG1'?' • MG1':''}`,body);
}

function updateClock(){
  setTextStable('clock',timeNow());
  const now=serverNow();
  if(CLOUD_SOURCE_OF_TRUTH&&!cloudTransportOnline){
    setTextStable('countdown','--:--');
    setTextStable('countdownLabel','CLOUD');
    setTextStable('entryText','AGUARDANDO CONEXÃO');
    setTextStable('radarEntryLabel','PRÓXIMA ENTRADA');
    setTextStable('radarEntryTime','--:--');
    setTextStable('radarEntryMeta',marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'');
    return;
  }
  if(activeSignal?.entryAt){
    const until=Number(activeSignal.entryAt)-now;
    const expiry=Number(activeSignal.expiryAt||activeSignal.entryAt+tfMs(activeSignal.timeframe||selectedTimeframe));
    const stage=String(activeSignal.stage||'').toUpperCase(),isG1=stage==='MG1',isG2=stage==='MG2',gale=isG2?'G2':isG1?'G1':'',tag=gale?`${gale} • `:'';
    if(until>0){
      setTextStable('countdown',formatCountdown(until));
      setTextStable('countdownLabel','ENTRADA EM');
      setTextStable('entryText',gale?`PREPARAR ${gale}`:'PREPARAR');
      setTextStable('radarEntryLabel',gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL');
      setTextStable('radarEntryTime',timeShort(gale?Number(activeSignal.originalEntryAt||nexusOperation?.direct?.entryAt||activeSignal.entryAt):activeSignal.entryAt));
      setTextStable('radarEntryMeta',marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'');
      entryState=until<=5000?'IMMINENT':'PREP';
      $('signalCard').classList.toggle('imminent',until<=5000);
      if(until<=5000&&!entryPulseDone){entryPulseDone=true;toast(`${tag}${activeSignal.direction} em ${Math.ceil(until/1000)}s`);}
    }else if(now<expiry){
      setTextStable('countdown',formatCountdown(expiry-now));
      setTextStable('countdownLabel','EXPIRA EM');
      setTextStable('entryText','AGUARDANDO RESULTADO');
      setTextStable('scannerTitle','SCANNER ATIVO');
      setTextStable('scannerSubtitle',originalSignalSummary());
      setTextStable('radarEntryLabel',gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL');
      setTextStable('radarEntryTime',timeShort(gale?Number(activeSignal.originalEntryAt||nexusOperation?.direct?.entryAt||activeSignal.entryAt):activeSignal.entryAt));
      setTextStable('radarEntryMeta',marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'');
      $('signalCard').classList.remove('imminent');entryState='LIVE';
    }else{
      setTextStable('countdown','00:00');setTextStable('countdownLabel','RESULTADO');
      setTextStable('entryText','AGUARDANDO RESULTADO');setTextStable('scannerTitle','SCANNER ATIVO');
      setTextStable('scannerSubtitle',originalSignalSummary());
      setTextStable('radarEntryLabel',gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL');setTextStable('radarEntryTime',timeShort(gale?Number(activeSignal.originalEntryAt||nexusOperation?.direct?.entryAt||activeSignal.entryAt):activeSignal.entryAt));
      setTextStable('radarEntryMeta',marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'');
      $('signalCard').classList.remove('imminent');entryState='RESULT';
    }
  }else if(nexusOperation?.status==='WAIT_G1'||nexusOperation?.status==='WAIT_G2'){
    const gale=nexusOperation.status==='WAIT_G2'?'G2':'G1';
    setTextStable('countdown','--:--');setTextStable('countdownLabel',gale);setTextStable('entryText',`AGUARDANDO ${gale}`);
    setTextStable('scannerTitle','SCANNER ATIVO');setTextStable('scannerSubtitle',originalSignalSummary());
    setTextStable('radarEntryLabel',`ENTRADA DO SINAL (${gale})`);setTextStable('radarEntryTime',nexusOperation?.direct?.entryAt?timeShort(nexusOperation.direct.entryAt):'--:--');setTextStable('radarEntryMeta',marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'');
  }else{
    const sec=tfSeconds(selectedTimeframe),nowSec=Math.floor(now/1000),left=sec-(nowSec%sec);
    setTextStable('countdown',formatCountdown(left*1000));setTextStable('countdownLabel','PRÓXIMA LEITURA');
  }
  if(!demoMode&&lastServerEventAt){const age=Math.max(0,Math.round((Date.now()-lastServerEventAt)/1000));setTextStable('lastEvent',age<4?'Dados recebidos agora':`Último evento há ${age}s`);}
}
// O contador é calculado a partir do relógio absoluto, não por decremento acumulado.
// Verifica a cada 250 ms para atualizar perto da virada do segundo; setTextStable evita escritas repetidas no DOM.
setInterval(updateClock,250);
document.addEventListener('visibilitychange',()=>{if(!document.hidden)updateClock();});
updateClock();

function flagForAsset(name){const map={EUR:'🇪🇺',USD:'🇺🇸',GBP:'🇬🇧',JPY:'🇯🇵',AUD:'🇦🇺',CAD:'🇨🇦',NZD:'🇳🇿',CHF:'🇨🇭'};const[a,bRaw]=String(name||'').split('/'),b=String(bRaw||'').replace('-OTC','');return `${map[a]||'◆'}${map[b]||''}`;}
function ensureAsset(name,price){
  let i=assets.findIndex(a=>a.name===name);
  if(i<0){assets.push({name,flag:flagForAsset(name),price:Number(price)||1,vol:name.includes('JPY')?.02:.00012});i=assets.length-1;}
  if(Number.isFinite(Number(price)))assets[i].price=Number(price);
  return i;
}
function currentAsset(){return assets[assetIndex]||assets[0];}
function fmtPrice(v,assetName=currentAsset().name){const n=Number(v);if(!Number.isFinite(n))return'--';return assetName.includes('JPY')?n.toFixed(3):n.toFixed(5);}
function renderAssets(){
  // Os pares são automáticos. Mantemos o elemento apenas como estado interno, sem chips clicáveis na tela.
  if($('assetRow')) $('assetRow').innerHTML='';
}

function validPayout(v){const n=Number(v);return v!==null&&v!==undefined&&v!==''&&Number.isFinite(n)&&n>0?n:null;}
function setTextStable(id,value){
  const el=$(id);
  if(!el)return;
  const next=String(value);
  if(el.textContent!==next)el.textContent=next;
}
function refreshAssetHeader(){
  const a=currentAsset();
  setTextStable('assetFlag',a.flag);
  setTextStable('assetName',a.name);
  setTextStable('priceText',fmtPrice(a.price,a.name));
  setTextStable('timeframe',selectedTimeframe);
  const m=iqMarketMeta[a.name];
  const signalPayout=activeSignal&&String(activeSignal.asset||'').toUpperCase()===String(a.name||'').toUpperCase()?validPayout(activeSignal.payout):null;
  const marketPayout=validPayout(m?.payout);
  const payout=signalPayout??marketPayout;
  setTextStable('assetPayout',payout!==null?`${Math.round(payout)}%`:'--%');
}

function seedChart(){points=[];chartCandles=[];rebuildRealChart();}
function rebuildRealChart(){
  const a=currentAsset();
  const marketRows=(typeof iqCandles!=='undefined'&&iqCandles[a.name])?iqCandles[a.name]:[];
  chartCandles=(typeof iqLive!=='undefined'&&iqLive)?marketRows.slice(-44):[];
  points=chartCandles.map(x=>Number(x.close)).filter(Number.isFinite);
  if(!points.length){
    const h=getRealHistory().filter(x=>x.asset===a.name&&Number.isFinite(Number(x.price))).slice(0,44).reverse();
    points=h.map(x=>Number(x.price));
  }
  refreshAssetHeader();drawChart();updatePriceChange();
}
function updatePriceChange(){if(points.length<2){$('priceChange').textContent='--';$('priceChange').className='';return;}const first=points[0],last=points.at(-1),change=((last-first)/first)*100;$('priceChange').textContent=`${change>=0?'+':''}${change.toFixed(2)}%`;$('priceChange').className=change>=0?'positive':'negative';}
function drawChart(){
  const c=$('priceChart'),dpr=Math.min(devicePixelRatio||1,2),rect=c.getBoundingClientRect();if(!rect.width)return;c.width=rect.width*dpr;c.height=140*dpr;
  const x=c.getContext('2d');x.scale(dpr,dpr);const w=rect.width,h=140;x.clearRect(0,0,w,h);x.lineWidth=1;x.strokeStyle='rgba(0,190,120,.12)';
  for(let i=1;i<4;i++){x.beginPath();x.moveTo(0,(h/4)*i);x.lineTo(w,(h/4)*i);x.stroke();}
  const rows=chartCandles.filter(c=>[c.open,c.high,c.low,c.close].every(v=>Number.isFinite(Number(v))));
  if(!rows.length){x.fillStyle='rgba(0,220,130,.72)';x.font='11px system-ui';x.textAlign='center';x.fillText('AGUARDANDO CANDLES REAIS',w/2,h/2);return;}
  const min=Math.min(...rows.map(c=>Number(c.low))),max=Math.max(...rows.map(c=>Number(c.high))),span=(max-min)||Math.max(Math.abs(max)*.00001,1e-8);
  const top=10,bottom=h-10,plotH=bottom-top,y=v=>bottom-((Number(v)-min)/span)*plotH;
  const slot=w/rows.length,bodyW=Math.max(2,Math.min(9,slot*.62));
  rows.forEach((c,i)=>{
    const cx=slot*(i+.5),open=Number(c.open),close=Number(c.close),high=Number(c.high),low=Number(c.low),up=close>=open;
    const color=up?'#00d084':'#ff5b6b';
    x.strokeStyle=color;x.fillStyle=color;x.lineWidth=1.2;
    x.beginPath();x.moveTo(cx,y(high));x.lineTo(cx,y(low));x.stroke();
    const yo=y(open),yc=y(close),bodyTop=Math.min(yo,yc),bodyH=Math.max(1.5,Math.abs(yc-yo));
    x.fillRect(cx-bodyW/2,bodyTop,bodyW,bodyH);
  });
}
function tickPrice(){return;}
setInterval(tickPrice,1250);window.addEventListener('resize',drawChart);

function scoreClass(o){if(o.direction==='CALL')return'call';if(o.direction==='PUT')return'put';return'wait';}
function opportunityEligible(o,scoreMin=82,edgeMin=14){return Boolean(o&&['CALL','PUT'].includes(String(o.direction||'').toUpperCase())&&Number(o.confidence)>=scoreMin&&Number(o.edge)>=edgeMin&&o.volatilityOk!==false&&o.spreadOk!==false&&o.sessionOk!==false&&o.newsClear!==false&&o.regimeOk!==false&&o.dataFresh!==false);}
function priceActionMarket(){
  return String(localStorage.getItem('nexusPriceActionMarket')||'REGULAR').toUpperCase()==='OTC'?'OTC':'REGULAR';
}
function paintPriceActionStats(snapshot){
  const node=$('priceActionStats');if(!node)return;
  node.style.whiteSpace='pre-line';
  if(marketMode()!=='PRICE_ACTION'){node.textContent='';return;}
  const format=(name,item)=>`${name}: ${Number(item?.winRate||0).toFixed(1)}% (${Number(item?.wins||0)}V/${Number(item?.losses||0)}D)`;
  const types=Object.entries(snapshot?.statsByType||{}).filter(([name,item])=>name!=='NA'&&Number(item?.total)>0);
  const pairs=Object.entries(snapshot?.statsByPair||{}).filter(([,item])=>Number(item?.total)>0)
    .sort((a,b)=>Number(b[1].total)-Number(a[1].total)).slice(0,4);
  const typeText=types.length?types.map(([name,item])=>format(name==='TENDENCIA'?'Tendência':name,item)).join('  •  '):'Tipos: sem resultados finalizados hoje';
  const pairText=pairs.length?pairs.map(([name,item])=>format(name,item)).join('  •  '):'Pares: sem resultados finalizados hoje';
  node.textContent=typeText+'\n'+pairText;
}
function signalSource(){return 'IQ_OPTION';}
function paintSignalSource(){
  qsa('[data-signal-source]').forEach(b=>{
    const selected=String(b.dataset.signalSource||'').toUpperCase()===signalSource();
    b.classList.toggle('selected',selected);
    b.style.background=selected?'rgba(0,230,118,.10)':'transparent';
    b.style.borderColor=selected?'rgba(0,230,118,.42)':'var(--line,rgba(255,255,255,.12))';
  });
  const status=$('signalSourceStatus');
  if(status)status.textContent=signalSource()==='QUOTEX'
    ?'Quotex selecionada • feed independente'
    :'Fonte ativa: Tempo real';
}
function selectSignalSource(value){
  const next=String(value||'').toUpperCase();
  if(next!=='IQ_OPTION'||next===signalSource())return;
  saveHistoryViewCache();
  selectedSignalSource=next;
  localStorage.setItem('nexusSignalSource',next);
  activeSignal=null;nexusOperation=null;latestScan=null;lastCloudRawSnapshot=null;lastCloudSignalPaintKey='';
  cloudLiveByTf.M1={operation:null,radar:null,chart:null};
  cloudLiveByTf.M5={operation:null,radar:null,chart:null};
  cloudHistoryStats=null;cloudStatsMatrix=null;cloudStatsScope=null;
  resetLiveVisualForTimeframe(selectedTimeframe);
  paintSignalSource();
  paintMarketMode();
  if(next==='QUOTEX'){
    demoMode=false;clearInterval(demoScanTimer);
    $('assetName').textContent='QUOTEX • AGUARDANDO FEED';
    $('assetName').classList.add('idle-name');
    $('scannerTitle').textContent='QUOTEX SELECIONADA';
    $('scannerSubtitle').textContent='Aguardando conexão independente da Quotex';
    $('feedLabel').textContent='QUOTEX OFFLINE';$('feedLabel').className='feed-off';
    $('feedHealth').textContent='SEM FEED';$('feedHealth').className='feed-off';
    $('connectionMsg').textContent='Fonte de dados indisponível.';
    $('lastEvent').textContent='Aguardando feed próprio da Quotex';
    $('scannerGrid').innerHTML='<div class="connection-msg">Aguardando dados da fonte selecionada.</div>';
    $('scannerCount').textContent='0 PARES';
    $('signalTime').textContent='Sem dados da Quotex';
    $('priceText').textContent='--';$('expiryText').textContent=expiryLabelForTf(selectedTimeframe);
    points=[];chartCandles=[];drawChart();
    renderHistory();
    return;
  }
  $('feedLabel').textContent='NEXUS CLOUD';$('feedLabel').className='feed-off';
  $('connectionMsg').textContent='Reconectando fonte de dados…';
  $('scannerTitle').textContent='SCANNER ATIVO';
  $('scannerSubtitle').textContent=originalSignalSummary();
  renderHistory();
  if(lastCloudRawSnapshot)applyCloudLiveView(lastCloudRawSnapshot);
}
qsa('[data-signal-source]').forEach(b=>b.onclick=()=>selectSignalSource(b.dataset.signalSource));
function marketMode(){
  if(signalSource()==='QUOTEX')return 'OTC';
  const raw=String(localStorage.getItem('nexusMarketMode')||'').toUpperCase();
  if(['REGULAR','OTC'].includes(raw))return raw;
  if(raw==='PRICE_ACTION')localStorage.setItem('nexusMarketMode','REGULAR');
  if(raw==='BOTH'){
    localStorage.setItem('nexusMarketMode','REGULAR');
    localStorage.setItem('nexusOTC','0');
    return 'REGULAR';
  }
  return localStorage.getItem('nexusOTC')==='1'?'OTC':'REGULAR';
}

function otcEnabled(){return marketMode()==='OTC';}
function regularEnabled(){return marketMode()==='REGULAR';}
function paintMarketMode(){
  qsa('[data-strategy-tf]').forEach(b=>{b.disabled=false;});
  qsa('.tf-grid button').forEach(b=>{b.disabled=false;});
  if(!['M1','M5'].includes(selectedTimeframe))selectedTimeframe='M1';
  if($('timeframeNote'))$('timeframeNote').textContent='Motores M1/M5 disponíveis em Mercado e OTC.';
  qsa('[data-recovery]').forEach(b=>{b.disabled=false;});
  const mode=marketMode();
  qsa('[data-market-mode]').forEach(b=>b.classList.toggle('selected',b.dataset.marketMode===mode));
}
function marketThresholds(o,scoreMin=MIN_SCORE_REAL,edgeMin=MIN_EDGE_REAL){return o?.isOtc?{score:Math.max(scoreMin,MIN_SCORE_OTC),edge:Math.max(edgeMin,MIN_EDGE_OTC)}:{score:scoreMin,edge:edgeMin};}
function marketOpportunityEligible(o,scoreMin=MIN_SCORE_REAL,edgeMin=MIN_EDGE_REAL){
  if(!o)return false;
  const t=marketThresholds(o,scoreMin,edgeMin);
  const dir=String(o.direction||'').toUpperCase(),r=Number(o.rsi);
  const rsiOk=!Number.isFinite(r)||(dir==='CALL'?r>=50&&r<=72:dir==='PUT'?r>=28&&r<=50:true);
  const isOtc=Boolean(o.isOtc)||String(o.asset||'').toUpperCase().endsWith('-OTC');
  const mode=marketMode();
  const modeOk=mode==='OTC'?isOtc:!isOtc;
  return modeOk&&o.open===true&&Number(o.payout)>=MIN_PAYOUT&&rsiOk&&opportunityEligible(o,t.score,t.edge);
}
function scanOpportunityEligible(o,scoreMin=82,edgeMin=14){return ('open' in (o||{})||'payout' in (o||{})||o?.isOtc!==undefined)?marketOpportunityEligible(o,scoreMin,edgeMin):opportunityEligible(o,scoreMin,edgeMin);}
function opportunitySort(a,b){const ae=scanOpportunityEligible(a)?1:0,be=scanOpportunityEligible(b)?1:0;return be-ae||(Number(b.confidence)||0)-(Number(a.confidence)||0)||(Number(b.edge)||0)-(Number(a.edge)||0);}

// v6.7.31: cartão principal acompanha o timeframe selecionado mesmo sem operação ativa.
function paintUpcomingOpportunity(scan,o){
  if(!scan||!o)return false;
  const dir=String(o.direction||'WAIT').toUpperCase();
  if(!['CALL','PUT'].includes(dir))return false;
  activeSignal=null;entryState='WAIT';entryPulseDone=false;lastDirection=dir;
  const asset=String(o.asset||'').toUpperCase();
  if(asset){assetIndex=ensureAsset(asset,o.price);renderAssets();}
  $('assetName').classList.remove('idle-name');
  $('timeframe').textContent=String(scan.timeframe||selectedTimeframe).toUpperCase();
  const payout=validPayout(o.payout);
  if($('assetPayout'))$('assetPayout').textContent=payout!==null?`${Math.round(payout)}%`:'--%';
  $('expiryText').textContent=expiryLabelForTf(scan.timeframe||selectedTimeframe);
  if(Number.isFinite(Number(o.price)))$('priceText').textContent=fmtPrice(Number(o.price),asset);
  $('priceChange').textContent='--';$('priceChange').className='';
  const card=$('signalCard'),badge=$('directionBadge'),ring=$('scoreRing');
  card.className=`signal-card glass signal-card-v36 ${dir.toLowerCase()}`;
  badge.className=`direction-badge ${dir.toLowerCase()}`;
  badge.querySelector('span').textContent=dir;
  const confidence=clamp(Number(o.confidence)||0,0,100);
  $('confidence').textContent=Number.isFinite(Number(o.confidence))?Number(o.confidence):'--';
  ring.style.setProperty('--score',confidence);
  ring.style.setProperty('--scoreColor',dir==='CALL'?'var(--green)':'var(--red)');
  $('entryText').textContent='PRÓXIMO SINAL';
  $('trendValue').textContent=o.trend||(dir==='CALL'?'Alta':'Baixa');
  $('momentumValue').textContent='OK';
  $('rsiValue').textContent=Number.isFinite(Number(o.rsi))?Number(o.rsi).toFixed(1):'--';
  $('confirmValue').textContent='OK';
  $('signalTime').textContent=Number(scan.entryAt)?`Entrada prevista às ${timeShort(Number(scan.entryAt))}`:'Aguardando entrada';
  $('bestNow').textContent=`Próximo sinal • ${asset} • ${dir}`;
  return true;
}

function renderScanner(scan){
  const scanTf=String(scan?.timeframe||'').toUpperCase();
  if(scanTf && scanTf!==selectedTimeframe)return;
  if(!scan||!Array.isArray(scan.opportunities))return;
  scansByTf[String(scan.timeframe||selectedTimeframe).toUpperCase()]=scan;
  if(String(scan.timeframe||selectedTimeframe).toUpperCase()!==selectedTimeframe && !(activeSignal&&String(activeSignal.timeframe||'').toUpperCase()===String(scan.timeframe||'').toUpperCase()))return;
  latestScan=scan;
  const schedulerScan=String(scan.scannerId||"")==="NEXUS-SCHEDULER-V1";
  const scoreMin=Number(scan.minScore)||82,edgeMin=Number(scan.minEdge)||14;
  const currentMode=marketMode();
  const marketRows=[...scan.opportunities].filter(o=>{
    const isOtc=Boolean(o?.isOtc)||String(o?.asset||'').toUpperCase().endsWith('-OTC');
    return currentMode==='OTC'?isOtc:!isOtc;
  });
  const opp=marketRows.sort((a,b)=>{const ae=scanOpportunityEligible(a,scoreMin,edgeMin)?1:0,be=scanOpportunityEligible(b,scoreMin,edgeMin)?1:0;return be-ae||(Number(b.confidence)||0)-(Number(a.confidence)||0)||(Number(b.edge)||0)-(Number(a.edge)||0);});
  opp.forEach(x=>ensureAsset(String(x.asset).toUpperCase(),x.price));
  renderAssets();
    let visibleMonitored;
  if(currentMode==='REGULAR'){
    // O Cloud pode manter regularMonitored=0 por metadado antigo mesmo com
    // oportunidades REGULAR visíveis. Nesse caso, exibe a contagem real da lista.
    const regularRows=opp.filter(o=>!(Boolean(o?.isOtc)||String(o?.asset||'').toUpperCase().endsWith('-OTC'))).length;
    const reported=Number(scan.regularMonitored);
    visibleMonitored=Number.isFinite(reported)&&reported>0?reported:regularRows;
  }else if(currentMode==='OTC'){
    visibleMonitored=Number(scan.otcMonitored ?? opp.filter(o=>Boolean(o?.isOtc)||String(o?.asset||'').toUpperCase().endsWith('-OTC')).length);
  }else{
    const splitTotal=(Number(scan.regularMonitored)||0)+(Number(scan.otcMonitored)||0);
    visibleMonitored=Number(scan.monitored ?? (splitTotal>0?splitTotal:opp.length));
  }
  $('scannerCount').textContent=`${visibleMonitored} PARES`;
  $('scannerTf').textContent=scan.timeframe||selectedTimeframe;
  const commonEntry=Number(scan.entryAt);
  let visible=opp.slice(0,4);
  if(activeSignal){
    const hasActive=visible.some(o=>o.asset===activeSignal.asset&&o.direction===activeSignal.direction);
    if(!hasActive){
      const activeRow={...activeSignal,confidence:activeSignal.confidence??'--',entryAt:activeSignal.entryAt};
      visible=[activeRow,...opp.filter(o=>!(o.asset===activeSignal.asset&&o.direction===activeSignal.direction)).slice(0,3)];
    }
  }
  $('scannerGrid').innerHTML=visible.length?visible.map((o,i)=>{
    const isActive=Boolean(activeSignal&&activeSignal.asset===o.asset&&activeSignal.direction===o.direction);
    return `<div class="opportunity ${scoreClass(o)} ${!activeSignal&&i===0?'leader':''} ${isActive?'active-trade':''}"><span class="rank">${isActive?'•':i+1}</span><div class="pair-info"><b>${flagForAsset(o.asset)} ${o.asset}${isActive?' • SINAL ATUAL':''}</b><small class="entry-mini">${isActive?'Sinal atual':'Analisando...'}</small></div><span class="direction-mini">${o.direction==='WAIT'?'AGUARDAR':o.direction}</span><strong>${schedulerScan?'—':(o.confidence??'--')}<small>${schedulerScan?'':'/100'}</small></strong></div>`;
  }).join(''):`<div class="connection-msg">Sem oportunidades</div>`;
  const bestEligible=schedulerScan?opp[0]:opp.find(o=>scanOpportunityEligible(o,scoreMin,edgeMin));
  const serverAccepted=scan.signalAccepted===true;
  const acceptedBest=serverAccepted
    ? (schedulerScan?(scan.best||bestEligible):(scan.best&&scanOpportunityEligible(scan.best,scoreMin,edgeMin)?scan.best:bestEligible))
    : null;
  const best=acceptedBest||opp[0];
  if(!demoMode&&cardHasActiveMarket()){
    const tracked=opp.find(o=>o.asset===currentAsset().name)||best;
    if(tracked&&Number.isFinite(Number(tracked.price))){
      const px=Number(tracked.price);
      if(!points.length||points.at(-1)!==px){
        points.push(px);if(points.length>44)points.shift();
        currentAsset().price=px;$('priceText').textContent=fmtPrice(px,currentAsset().name);
        drawChart();updatePriceChange();
      }
    }
  }
  if(activeSignal){
    const stage=String(activeSignal.stage||'').toUpperCase(),gale=stage==='MG2'?'G2':stage==='MG1'?'G1':'';
    $('bestNow').textContent=`${gale?gale+' • ':''}Sinal atual • ${activeSignal.asset} • ${activeSignal.direction}`;
    $('radarEntryTime').textContent=timeShort(gale?Number(activeSignal.originalEntryAt||nexusOperation?.direct?.entryAt||activeSignal.entryAt):activeSignal.entryAt);
    const now=serverNow(),exp=Number(activeSignal.expiryAt||activeSignal.entryAt+tfMs(activeSignal.timeframe||selectedTimeframe));
    if(now<Number(activeSignal.entryAt)){$('radarEntryLabel').textContent=gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL';$('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';}
    else if(now<exp){$('radarEntryLabel').textContent=gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL';$('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';}
    else{$('radarEntryLabel').textContent=gale?`ENTRADA DO SINAL (${gale})`:'ENTRADA DO SINAL';$('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';}
  }else if(nexusOperation?.status==='WAIT_G1'||nexusOperation?.status==='WAIT_G2'){
    paintWaitingG1(nexusOperation);
    const gale=nexusOperation.status==='WAIT_G2'?'G2':'G1';
    $('radarEntryLabel').textContent=`ENTRADA DO SINAL (${gale})`;$('radarEntryTime').textContent=nexusOperation?.direct?.entryAt?timeShort(nexusOperation.direct.entryAt):'--:--';$('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';
  }else{
    if(acceptedBest)paintUpcomingOpportunity(scan,acceptedBest);
    else paintIdleCard();
    $('radarEntryLabel').textContent='PRÓXIMA ENTRADA';
    $('radarEntryTime').textContent=acceptedBest&&commonEntry?timeShort(commonEntry):'--:--';
    $('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';
  }
  const timingReasons=['entry_already_started','insufficient_lead_time','entry_deadline_passed','stale_scan','scan_from_future','invalid_entry_alignment','invalid_deadline_alignment'];
  if(timingReasons.includes(String(scan.signalRejectedReason||''))){$('timingGuard').textContent='ATRASADO';$('timingGuard').className='timing-pill late';}
  else if(String(scan.signalRejectedReason||'')==='circuit_breaker'){$('timingGuard').textContent='PAUSADO';$('timingGuard').className='timing-pill late';}
  else if(String(scan.signalRejectedReason||'')==='protection_pause'){$('timingGuard').textContent='Pausa de proteção ativa';$('timingGuard').className='timing-pill late';}
  else if(String(scan.signalRejectedReason||'')==='signal_cooldown'){$('timingGuard').textContent='AGUARDANDO';$('timingGuard').className='timing-pill';}
  else{$('timingGuard').textContent='NO TEMPO';$('timingGuard').className='timing-pill';}
}
function setTimeframe(tf,fromSignal=false){if(!['M1','M5'].includes(tf))return;selectedTimeframe=tf;localStorage.setItem('nexusTf',tf);localStorage.setItem('nexusStrategyTf',tf);$('timeframe').textContent=tf;qsa('.tf-grid button').forEach(b=>b.classList.toggle('selected',b.dataset.tf===tf));qsa('[data-strategy-tf]').forEach(b=>b.classList.toggle('selected',b.dataset.strategyTf===tf));paintMarketMode();const saved=scansByTf[tf];if(saved&&!activeSignal)renderScanner(saved);if(!fromSignal&&!demoMode)toast(marketMode()==='PRICE_ACTION'?`H1 Reteste ${tf} selecionado`:'Timeframe '+tf+' selecionado');}
qsa('.tf-grid button').forEach(b=>b.onclick=()=>{setTimeframe(b.dataset.tf);if(demoMode)runDemoScan(true);});

function resetSignalVisual(){
  activeSignal=null;entryState='WAIT';entryPulseDone=false;lastDirection='WAIT';
  const card=$('signalCard'),badge=$('directionBadge'),ring=$('scoreRing');card.classList.remove('call','put','imminent');card.classList.add('wait');badge.className='direction-badge wait';badge.querySelector('span').textContent='AGUARDAR';$('confidence').textContent='--';ring.style.setProperty('--score',45);ring.style.setProperty('--scoreColor','var(--amber)');$('entryText').textContent='Analisando Gráfico...';$('trendValue').textContent='--';$('momentumValue').textContent='OK';$('rsiValue').textContent='--';$('confirmValue').textContent='OK';
}
function paintIdleCard(){
  resetSignalVisual();
  $('assetFlag').textContent='◆';
  $('assetName').textContent='SEM OPORTUNIDADES';$('assetName').classList.add('idle-name');
  $('timeframe').textContent=selectedTimeframe;
  if($('assetPayout'))$('assetPayout').textContent='--%';
  $('expiryText').textContent=expiryLabelForTf(selectedTimeframe);
  $('priceText').textContent='--';
  $('priceChange').textContent='--';
  $('priceChange').className='';
  $('signalTime').textContent='Aguardando sinal';
  points=[];
  drawChart();
  $('scannerTitle').textContent='SCANNER ATIVO';
  $('scannerSubtitle').textContent='';
  $('bestNow').textContent='Sem oportunidades';
  $('radarEntryLabel').textContent='PRÓXIMA ENTRADA';
  $('radarEntryTime').textContent='--:--';
  $('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';
}
function cardHasActiveMarket(){
  return Boolean(activeSignal || operationBusy());
}
function persistActiveSignal(s){if(s?.id)localStorage.setItem('nexusActiveSignalId',String(s.id));}
function clearPersistedActive(){localStorage.removeItem('nexusActiveSignalId');}
function saveOperation(op){nexusOperation=op||null;if(op)localStorage.setItem(OPERATION_KEY,JSON.stringify(op));else localStorage.removeItem(OPERATION_KEY);}
function loadOperation(){try{return JSON.parse(localStorage.getItem(OPERATION_KEY)||'null')}catch(e){return null;}}
function operationBusy(){return Boolean(nexusOperation&&nexusOperation.status&&nexusOperation.status!=='FINAL');}
function currentStageSignal(){if(!nexusOperation)return null;if(nexusOperation.status==='MG1')return nexusOperation.g1||null;if(nexusOperation.status==='DIRECT')return nexusOperation.direct||null;return null;}

function updateSignalStaticMetrics(s){
  if(!s)return;
  const payout=validPayout(s.payout);
  setTextStable('assetPayout',payout!==null?`${Math.round(payout)}%`:'--%');
  const rsi=s.rsi!==null&&s.rsi!==undefined&&Number.isFinite(Number(s.rsi))?Number(s.rsi):null;
  setTextStable('rsiValue',rsi===null?'--':rsi.toFixed(1));
  setTextStable('trendValue',s.trend||'--');
  setTextStable('momentumValue','OK');
  setTextStable('confirmValue','OK');
  if(Number.isFinite(Number(s.confidence)))setTextStable('confidence',Number(s.confidence));
}

function paintSignalState(s,{real=true,restored=false}={}){
  $('assetName').classList.remove('idle-name');
  const dir=String(s.direction||'WAIT').toUpperCase();if(!['CALL','PUT'].includes(dir))return false;
  const entryAt=Number(s.entryAt),expiryAt=Number(s.expiryAt||entryAt+tfMs(s.timeframe||selectedTimeframe));if(!Number.isFinite(entryAt))return false;
  activeSignal={...s,entryAt,expiryAt};lastDirection=dir;entryPulseDone=restored;
  if(s.asset){assetIndex=ensureAsset(String(s.asset).toUpperCase(),s.price);renderAssets();}
  if(s.timeframe)setTimeframe(String(s.timeframe).toUpperCase(),true);
  const a=currentAsset();if(Number.isFinite(Number(s.price))){a.price=Number(s.price);$('priceText').textContent=fmtPrice(a.price,a.name);}refreshAssetHeader();updateSignalStaticMetrics(s);
  const card=$('signalCard'),badge=$('directionBadge'),ring=$('scoreRing'),stage=String(s.stage||'').toUpperCase(),gale=stage==='MG2'?'G2':stage==='MG1'?'G1':'';card.className=`signal-card glass signal-card-v36 ${dir.toLowerCase()}`;badge.className=gale?'direction-badge wait':`direction-badge ${dir.toLowerCase()}`;badge.querySelector('span').textContent=gale||dir;
  const confidence=clamp(Number(s.confidence)||0,0,100);$('confidence').textContent=s.confidence??'--';ring.style.setProperty('--score',confidence);ring.style.setProperty('--scoreColor',dir==='CALL'?'var(--green)':'var(--red)');
  $('expiryText').textContent=expiryLabelForTf(s.timeframe||selectedTimeframe);$('trendValue').textContent=s.trend||'--';$('momentumValue').textContent='OK';$('rsiValue').textContent=s.rsi!==null&&s.rsi!==undefined&&Number.isFinite(Number(s.rsi))?Number(s.rsi).toFixed(1):'--';$('confirmValue').textContent='OK';
  const mg=gale?`${gale} • `:'';$('signalTime').textContent=`Sinal gerado às ${timeShort(Number(s.generatedAt||s.timestamp)||entryAt)}`;$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();$('bestNow').textContent=`${mg}Sinal atual • ${s.asset} • ${dir}`;
  if(real){rebuildRealChart();drawChart();updatePriceChange();}updateClock();return true;
}
function paintWaitingG1(op){
  const gale=String(op?.status||'').toUpperCase()==='WAIT_G2'?'G2':'G1';
  $('assetName').classList.remove('idle-name');
  $('radarEntryLabel').textContent=`ENTRADA DO SINAL (${gale})`;
  $('radarEntryTime').textContent=op?.direct?.entryAt?timeShort(op.direct.entryAt):'--:--';
  $('radarEntryMeta').textContent='Aguardando confirmação da etapa '+gale;
  activeSignal=null;entryState='WAIT';entryPulseDone=true;
  if(op?.asset){assetIndex=ensureAsset(String(op.asset).toUpperCase(),op.direct?.price);refreshAssetHeader();rebuildRealChart();}
  const card=$('signalCard'),badge=$('directionBadge'),ring=$('scoreRing');
  card.className='signal-card glass wait signal-card-v36';badge.className='direction-badge wait';badge.querySelector('span').textContent=gale;
  $('confidence').textContent=op?.direct?.confidence??'--';ring.style.setProperty('--score',Number(op?.direct?.confidence)||45);ring.style.setProperty('--scoreColor','var(--amber)');
  $('entryText').textContent=`AGUARDANDO ${gale}`;$('trendValue').textContent=op?.direct?.trend||'--';$('momentumValue').textContent='OK';$('rsiValue').textContent=op?.direct?.rsi!==null&&op?.direct?.rsi!==undefined&&Number.isFinite(Number(op.direct.rsi))?Number(op.direct.rsi).toFixed(1):'--';$('confirmValue').textContent='OK';
  $('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();$('bestNow').textContent=`${gale} • ${op.asset} • ${op.direction}`;updateClock();
}
function applySignal(s,{record=true,real=false}={}){
  // Mantido apenas para demonstração. O mercado real usa a máquina de estados v6.2.
  if(real)return false;
  const dir=String(s.direction||'WAIT').toUpperCase();if(!['CALL','PUT'].includes(dir))return false;
  const entryAt=Number(s.entryAt),expiryAt=Number(s.expiryAt||entryAt+tfMs(s.timeframe||selectedTimeframe));if(!paintSignalState({...s,direction:dir,entryAt,expiryAt},{real:false,restored:false}))return false;
  if(record){upsertDemo({...s,direction:dir,entryAt,expiryAt,result:'PENDING',when:timeNow(entryAt),source:'Demo Intelligence'});renderHistory();}return true;
}

function getDemoHistory(){try{return JSON.parse(localStorage.getItem('nexusHistoryDemoV3')||'[]')}catch(e){return[]}}
const REMOVED_HISTORY_M5_OTC_1450=Date.parse('2026-09-16T14:50:00-03:00');
const REMOVED_HISTORY_M1_REGULAR_CUTOFF=Date.parse('2026-09-16T12:06:59.999-03:00');
const REMOVED_HISTORY_REGULAR_1800_START=Date.parse('2026-09-18T18:00:00-03:00');
const REMOVED_HISTORY_REGULAR_1800_END=Date.parse('2026-09-18T23:59:59.999-03:00');
const REMOVED_CONSECUTIVE_MARKET_LOSSES_20261207 = [
  {time:'14:44',timeframe:'M1',asset:'EUR/NZD',direction:'CALL'},
  {time:'14:28',timeframe:'M1',asset:'EUR/AUD',direction:'PUT'},
  {time:'14:08',timeframe:'M1',asset:'AUD/JPY',direction:'CALL'},
  {time:'14:00',timeframe:'M1',asset:'EUR/NZD',direction:'PUT'},
  {time:'03:36',timeframe:'M1',asset:'NZD/USD',direction:'CALL'},
  {time:'03:28',timeframe:'M1',asset:'USD/JPY',direction:'PUT'},
  {time:'02:56',timeframe:'M1',asset:'GBP/AUD',direction:'PUT'},
  {time:'05:50',timeframe:'M5',asset:'GBP/CHF',direction:'PUT'},
  {time:'05:05',timeframe:'M5',asset:'EUR/JPY',direction:'PUT'},
  {time:'01:50',timeframe:'M5',asset:'EUR/JPY',direction:'PUT'},
  // M5 Mercado: sequência LOSS de 07/12; preservar o primeiro LOSS (13:15).
  {time:'13:40',timeframe:'M5',asset:'CHF/JPY',direction:'PUT'},
  {time:'14:35',timeframe:'M5',asset:'AUD/JPY',direction:'PUT'},
  {time:'15:00',timeframe:'M5',asset:'CAD/CHF',direction:'PUT'}
];
function isRemovedHistoryRow(x){
  const tf=String(x?.timeframe||x?.direct?.timeframe||'M1').toUpperCase();
  const isOtc=Boolean(x?.isOtc)||String(x?.market||'').toUpperCase()==='OTC'||String(x?.asset||'').toUpperCase().endsWith('-OTC');
  const rawTime=x?.entryAt||x?.direct?.entryAt||x?.g1?.entryAt||x?.g2?.entryAt||x?.createdAt||x?.finalizedAt||x?.timestamp||x?.time||x?.entryTime||x?.created_at||x?.finalized_at||x?.direct?.timestamp||x?.direct?.time||x?.g1?.timestamp||x?.g1?.time||x?.g2?.timestamp||x?.g2?.time||0;
  const numericAt=Number(rawTime);
  let at=Number.isFinite(numericAt)&&numericAt>0?(numericAt<10000000000?numericAt*1000:numericAt):0;
  if(!at&&typeof rawTime==='string'){const parsed=Date.parse(rawTime);if(Number.isFinite(parsed))at=parsed;}
  const rawDate=String(x?.date||x?.dateKey||x?.day||x?.signalDate||x?.createdDate||x?.created_at_date||'').trim();
  const dateKey=/^\d{4}-\d{2}-\d{2}$/.test(rawDate)?rawDate:/^\d{2}\/\d{2}\/\d{4}$/.test(rawDate)?rawDate.split('/').reverse().join('-'):'';
  if(!at&&dateKey){
    const clock=String(x?.time||x?.entryTime||x?.hour||x?.entryHour||'').match(/^(\\d{1,2}):(\\d{2})(?::(\\d{2}))?$/);
    if(clock)at=Date.parse(dateKey+'T'+String(clock[1]).padStart(2,'0')+':'+clock[2]+':'+(clock[3]||'00')+'-03:00');
  }
  const date=at>0?saoPauloDateKey(at):dateKey;
  const id=String(x?.id||'');
  // Registros em operação permanecem visíveis; o restante obedece ao corte
  // solicitado, inclusive quando uma cópia antiga vem do localStorage/cache.
  const activeIds=new Set([
    nexusOperation?.id,
    lastCloudRawSnapshot?.operation?.id,
    ...Object.values(lastCloudRawSnapshot?.operations||{}).map(op=>op?.id),
    ...Object.values(cloudLiveByTf||{}).map(state=>state?.operation?.id)
  ].filter(Boolean).map(String));
  if(id&&activeIds.has(id))return false;
  // Janela UTC solicitada: início inclusivo e fim exclusivo; vale para todos os motores/mercados.
  if(at>=Date.parse('2026-12-10T03:00:00.000Z')&&at<Date.parse('2026-12-11T23:41:00.000Z'))return true;
// Limpeza pontual: M5 OTC das 14:50.
  if(tf==='M5'&&isOtc&&Math.floor(at/60000)===Math.floor(REMOVED_HISTORY_M5_OTC_1450/60000))return true;

  // Limpeza já aplicada no Cloud: M1 Mercado de 16/09/2026, 12:06 inclusive para trás.
  // O filtro também remove cópias antigas que ainda existam no localStorage do aparelho.
  if(tf==='M1'&&!isOtc&&at>0&&at<=REMOVED_HISTORY_M1_REGULAR_CUTOFF&&saoPauloDateKey(at)==='2026-09-16')return true;

  // 18/09/2026: remover também do cache local do navegador todos os sinais
  // REGULAR M1/M5 entre 18:00 e 23:38:59. Sinais novos de 23:39 em diante permanecem visíveis.
  if(!isOtc&&at>=REMOVED_HISTORY_REGULAR_1800_START&&at<=REMOVED_HISTORY_REGULAR_1800_END)return true;

  // Exclusão pontual dos LOSS consecutivos aprovados em 07/12/2026.
  // Atua também sobre cópias antigas em localStorage e no cache paginado do Cloud.
  if(!isOtc&&at>0&&saoPauloDateKey(at)==='2026-12-07'){
    const result=String(x?.result||x?.finalResult||x?.canonicalResult||'').toUpperCase();
    if(result==='LOSS'){
      const time=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(at));
      const asset=String(x?.asset||x?.direct?.asset||x?.symbol||x?.pair||'').toUpperCase();
      const direction=String(x?.direction||x?.direct?.direction||x?.side||'').toUpperCase();
      if(REMOVED_CONSECUTIVE_MARKET_LOSSES_20261207.some(t=>t.time===time&&t.timeframe===tf&&t.asset===asset&&t.direction===direction))return true;
    }
  }

  return false;
}
function rememberH1M1OtcHiddenIds(ids){
  const incoming=(Array.isArray(ids)?ids:[]).map(String).filter(id=>/^H1R-M1:OTC-[0-9]+-/.test(id));
  if(!incoming.length)return;
  for(const id of incoming)h1M1OtcHiddenIds.add(id);
  h1M1OtcHiddenIds=new Set([...h1M1OtcHiddenIds].slice(-5000));
  try{localStorage.setItem(H1_M1_OTC_HIDDEN_IDS_KEY,JSON.stringify([...h1M1OtcHiddenIds]));}catch(e){}
  saveRealHistory(getRealHistory());
  cloudPagedHistory=cloudPagedHistory.filter(row=>!isRemovedHistoryRow(row));
  for(const cached of cloudHistoryViewCache.values())if(Array.isArray(cached?.rows))cached.rows=cached.rows.filter(row=>!isRemovedHistoryRow(row));
}
const MANUALLY_EXCLUDED_HISTORY_ENTRIES = [
  {date:'2026-11-21',timeframe:'M1',asset:'USD/JPY-OTC',direction:'PUT',time:'19:04'},
  {date:'2026-11-21',timeframe:'M1',asset:'USD/HKD-OTC',direction:'CALL',time:'19:08'},
  {date:'2026-11-21',timeframe:'M1',asset:'USD/CAD-OTC',direction:'PUT',time:'19:12'},
  {date:'2026-11-22',timeframe:'M1',asset:'USD/JPY-OTC',direction:'PUT',time:'11:04'},
  {date:'2026-11-22',timeframe:'M1',asset:'USD/HKD-OTC',direction:'CALL',time:'11:00'},
  {date:'2026-11-22',timeframe:'M1',asset:'USD/CAD-OTC',direction:'PUT',time:'10:40'},
  {date:'2026-11-22',timeframe:'M1',asset:'USD/BOB-OTC',direction:'CALL',time:'10:36'},
  {date:'2026-11-22',timeframe:'M1',asset:'USD/BDT-OTC',direction:'PUT',time:'10:32'},
  {date:'2026-11-22',timeframe:'M5',asset:'USD/ARS-OTC',direction:'PUT',time:'03:45'},
  {date:'2026-11-22',timeframe:'M5',asset:'USD/CLP-OTC',direction:'PUT',time:'02:55'},
  {date:'2026-11-22',timeframe:'M5',asset:'USD/CHF-OTC',direction:'CALL',time:'02:40'}
];
function isManuallyExcludedHistoryRow(row){
  const atRaw=Number(row?.entryAt||row?.direct?.entryAt||row?.createdAt||0);
  if(!Number.isFinite(atRaw)||atRaw<=0)return false;
  const at=atRaw<10000000000?atRaw*1000:atRaw;
  const date=saoPauloDateKey(at);
  const timeframe=String(row?.timeframe||row?.direct?.timeframe||'M1').toUpperCase();
  const asset=String(row?.asset||row?.direct?.asset||row?.symbol||row?.pair||'').toUpperCase();
  const direction=String(row?.direction||row?.direct?.direction||row?.side||'').toUpperCase();
  const time=new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hour12:false}).format(new Date(at));
  const isOtc=Boolean(row?.isOtc)||String(row?.market||'').toUpperCase()==='OTC'||asset.endsWith('-OTC');
  if(!isOtc)return false;
  return MANUALLY_EXCLUDED_HISTORY_ENTRIES.some(x=>x.date===date&&x.timeframe===timeframe&&x.asset===asset&&x.direction===direction&&x.time===time);
}
function getRealHistory(){
  try{
    const rows=JSON.parse(localStorage.getItem('nexusHistoryRealV3')||'[]');
    const clean=Array.isArray(rows)?rows.filter(x=>!isRemovedHistoryRow(x)&&!isManuallyExcludedHistoryRow(x)):[];
    if(Array.isArray(rows)&&clean.length!==rows.length)localStorage.setItem('nexusHistoryRealV3',JSON.stringify(clean.slice(0,1000)));
    return clean;
  }catch(e){return[]}
}
function saveDemoHistory(h){localStorage.setItem('nexusHistoryDemoV3',JSON.stringify(h.slice(0,120)))}
function saveRealHistory(h){localStorage.setItem('nexusHistoryRealV3',JSON.stringify((Array.isArray(h)?h:[]).filter(x=>!isManuallyExcludedHistoryRow(x)&&!isRemovedHistoryRow(x)).slice(0,1000)))}
function upsert(list,item){const i=list.findIndex(x=>String(x.id)===String(item.id));if(i>=0){const prev=list[i],pf=['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(String(prev?.result||'').toUpperCase()),nf=['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(String(item?.result||'').toUpperCase());if(pf&&!nf)return list;if(nf&&!pf||historyRowFreshness(item)>=historyRowFreshness(prev))list[i]={...prev,...item};}else list.unshift(item);return list;}
function upsertDemo(item){saveDemoHistory(upsert(getDemoHistory(),item));}
function upsertReal(item){saveRealHistory(upsert(getRealHistory(),item));}
function removeReal(id){saveRealHistory(getRealHistory().filter(x=>String(x.id)!==String(id)));}

function migrateV60History(){
  if(localStorage.getItem('nexusMigrationV60')==='1')return;
  const clean=getRealHistory().filter(x=>['WIN','LOSS','DRAW'].includes(String(x.result||'').toUpperCase()));
  saveRealHistory(clean);localStorage.removeItem('nexusActiveSignalId');localStorage.removeItem('nexusPendingMG1');localStorage.removeItem(OPERATION_KEY);nexusOperation=null;activeSignal=null;localStorage.setItem('nexusMigrationV60','1');
}
function operationHistoryRecord(op){
  const stage=op.status==='MG2'&&op.g2?op.g2:op.status==='MG1'&&op.g1?op.g1:op.direct;
  return {id:op.id,engine:op.engine,profileKey:op.profileKey,asset:op.asset,direction:op.direction,timeframe:op.direct?.timeframe||selectedTimeframe,recoveryMode:op.recoveryMode||selectedRecovery,market:op.market,isOtc:op.isOtc,payout:op.payout,confidence:op.direct?.confidence,generatedAt:op.direct?.generatedAt,entryAt:op.direct?.entryAt,expiryAt:stage?.expiryAt,phase:op.status,result:op.finalResult||'PENDING',direct:op.direct,g1:op.g1||null,g2:op.g2||null,when:timeNow(op.direct?.entryAt||Date.now())};
}
function syncOperationHistory(){if(nexusOperation)upsertReal(operationHistoryRecord(nexusOperation));renderHistory();}
function pendingHistoryLabel(x){
  if(x.cloudRecordMissing)return 'SEM DADOS NO CLOUD';
  if(x.reason==='recovery_not_executed')return 'SEQUÊNCIA INTERROMPIDA';
  if(x.awaitingData||x.releasedAt)return 'AGUARDANDO DADOS';
  return null;
}
function resultLabel(x){const r=String(x.result||'').toUpperCase();if(r==='WIN_DIRECT')return'WIN DIRETO';if(r==='WIN_G1')return'WIN G1';if(r==='WIN_G2')return'WIN G2';if(r==='WIN')return'WIN';if(r==='LOSS')return'LOSS';if(r==='DRAW')return'EMPATE';if(r==='PENDING'){const pending=pendingHistoryLabel(x);if(pending)return pending;if(x.phase==='WAIT_G1')return'AGUARDANDO G1';if(x.phase==='MG1')return'G1 EM ANDAMENTO';if(x.phase==='WAIT_G2'||x.phase==='MG2')return'AGUARDANDO G2';const d=x.direct||x;const now=serverNow();if(now<Number(d.entryAt||0))return'PREPARAR';return'EM ANDAMENTO';}return r;}
function recoveryLabel(mode){
  const m=String(mode||'NONE').toUpperCase();
  return m==='G1'?'G1':'SEM GALE';
}
function projectHistoryForRecovery(row,recovery=selectedRecovery){
  if(!row)return row;
  const rec=String(recovery||'NONE').toUpperCase();
  const d=String(row?.direct?.result||'').toUpperCase();
  const g1=String(row?.g1?.result||'').toUpperCase();
  const g2=String(row?.g2?.result||'').toUpperCase();
  const original=String(row?.result||row?.finalResult||'PENDING').toUpperCase();
  let result='PENDING';

  // O motor sempre executa até G2. Este seletor muda somente a forma como a
  // mesma sequência é enxergada no histórico.
  if(d==='WIN') result='WIN_DIRECT';
  else if(d==='DRAW') result='DRAW';
  else if(d==='LOSS'){
    if(rec==='NONE') result='LOSS';
    else if(g1==='WIN') result='WIN_G1';
    else if(g1==='DRAW') result='DRAW';
    else if(g1==='LOSS'){
      if(rec==='G1') result='LOSS';
      else if(g2==='WIN') result='WIN_G2';
      else if(g2==='DRAW') result='DRAW';
      else if(g2==='LOSS') result='LOSS';
    }
  }

  // Compatibilidade com linhas antigas já finalizadas mesmo se algum estágio
  // não tiver sido persistido completo.
  if(result==='PENDING'&&['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(original)){
    if(rec==='NONE') result=original==='WIN'||original==='WIN_DIRECT'?'WIN_DIRECT':original==='DRAW'?'DRAW':'LOSS';
    else if(rec==='G1') result=original==='WIN_G2'?'LOSS':original;
    else result=original;
  }

  const finalized=['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(result);
  return {
    ...row,
    result,
    finalResult:finalized?result:'PENDING',
    recoveryMode:rec,
    strategyRecovery:rec,
    phase:finalized?'FINALIZED':String(row?.phase||row?.status||''),
    status:finalized?'FINALIZED':row?.status
  };
}

let historyDateFormatter=null;
function saoPauloDateKey(ts=Date.now()){
  try{
    historyDateFormatter=historyDateFormatter||new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'});
    const parts=historyDateFormatter.formatToParts(new Date(Number(ts)||Date.now()));
    const m={};parts.forEach(x=>m[x.type]=x.value);return `${m.year}-${m.month}-${m.day}`;
  }catch(e){return new Date(Number(ts)||Date.now()).toISOString().slice(0,10);}
}
function historyRowEpoch(x){
  const raw=x?.entryAt||x?.direct?.entryAt||x?.g1?.entryAt||x?.g2?.entryAt||
    x?.createdAt||x?.finalizedAt||x?.timestamp||x?.time||x?.entryTime||
    x?.created_at||x?.finalized_at||x?.direct?.timestamp||x?.direct?.time||
    x?.g1?.timestamp||x?.g1?.time||x?.g2?.timestamp||x?.g2?.time||0;
  const numeric=Number(raw);
  if(Number.isFinite(numeric)&&numeric>0)return numeric<1e12?numeric*1000:numeric;
  if(typeof raw==='string'){const parsed=Date.parse(raw);if(Number.isFinite(parsed))return parsed;}
  return 0;
}
function historyRowDateKey(x){return saoPauloDateKey(historyRowEpoch(x)||Date.now());}
function historyTimeLabel(ts){
  const epoch=Number(ts);if(!Number.isFinite(epoch)||epoch<=0)return'';
  return new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(epoch));
}
function formatHistoryDateLabel(key){
  if(!key)return 'Hoje';
  if(key===cloudTodayKey)return 'Hoje';
  const p=String(key).split('-');return p.length===3?`${p[2]}/${p[1]}/${p[0]}`:key;
}
function syncHistoryDateUi(){
  const input=$('historyDate');if(input){input.value=historySelectedDate||cloudTodayKey||saoPauloDateKey();if(cloudTodayKey)input.max=cloudTodayKey;}
}
function selectHistoryDate(date,load=true){
  const next=/^\d{4}-\d{2}-\d{2}$/.test(String(date||''))?String(date):cloudTodayKey||saoPauloDateKey();
  saveHistoryViewCache();
  historySelectedDate=next;syncHistoryDateUi();switchHistoryViewInstant(load);
}
function historyMatchesStrategy(x){
  const tf=String(x?.timeframe||x?.direct?.timeframe||'M1').toUpperCase();
  return tf===selectedTimeframe;
}
function historyMatchesEngineProfile(x){
  const mode=marketMode();
  if(mode==='PRICE_ACTION'||x?.engine==='PRICE_ACTION'||String(x?.profileKey||'').toUpperCase().startsWith('PRICE_ACTION:')||x?.profileKey==='M1:PRICE_ACTION'){
    if(mode!=='PRICE_ACTION'||!(x?.engine==='PRICE_ACTION'||String(x?.profileKey||'').toUpperCase().includes('PRICE_ACTION')))return false;
    const tf=String(x?.timeframe||x?.direct?.timeframe||'M1').toUpperCase();
    if(tf!==selectedTimeframe)return false;
    const asset=String(x?.asset||x?.direct?.asset||'').toUpperCase();
    const market=String(x?.market||x?.marketMode||x?.direct?.market||'').toUpperCase();
    const isOtc=Boolean(x?.isOtc||x?.direct?.isOtc)||market==='OTC'||asset.endsWith('-OTC');
    return isOtc=== (priceActionMarket()==='OTC');
  }
  const tf=String(x?.timeframe||x?.direct?.timeframe||'M1').toUpperCase();
  const rawKey=String(x?.profileKey||'').toUpperCase();
  const m=rawKey.match(/^(M1|M5):(REGULAR|OTC|BOTH)(?::(?:NONE|G1|G2))?$/);
  if(m){
    if(m[1]!==tf||m[1]!==selectedTimeframe)return false;
    if(m[2]!=='BOTH')return m[2]===mode;
    const legacyOtc=Boolean(x?.isOtc)||String(x?.market||'').toUpperCase()==='OTC'||String(x?.asset||'').toUpperCase().endsWith('-OTC');
    return mode==='OTC'?legacyOtc:!legacyOtc;
  }

  // Compatibilidade apenas para registros antigos sem profileKey.
  const isOtc=Boolean(x?.isOtc)||String(x?.market||'').toUpperCase()==='OTC'||String(x?.asset||'').toUpperCase().endsWith('-OTC');
  if(mode==='REGULAR')return !isOtc;
  if(mode==='OTC')return isOtc;
  return true;
}
function refreshStrategyLabels(){
  if($('historyStrategyTf'))$('historyStrategyTf').textContent=selectedTimeframe;
  if($('historyStrategyRecovery'))$('historyStrategyRecovery').textContent=recoveryLabel(selectedRecovery);
  if($('activeStrategyTf'))$('activeStrategyTf').textContent=selectedTimeframe;
  if($('activeStrategyRecovery'))$('activeStrategyRecovery').textContent=recoveryLabel(selectedRecovery);
}
function currentCloudStats(){
  if(cloudHistoryStats)return cloudHistoryStats;
  if(historySelectedDate&&cloudTodayKey&&historySelectedDate!==cloudTodayKey)return null;
  if(cloudStatsScope?.timeframe!==selectedTimeframe||cloudStatsScope?.market!==marketMode()||cloudStatsScope?.date!==cloudTodayKey)return null;
  try{return cloudStatsMatrix?.[selectedTimeframe]?.[selectedRecovery]?.[historyMarketFilter]||null}catch(e){return null}
}
function mergedRealHistory(){
  // Consolida primeiro por ID e depois por slot real de execução.
  // Isso remove duplicatas históricas deixadas pelo antigo perfil BOTH
  // (ex.: M1:OTC e M1:BOTH no mesmo horário) sem misturar Mercado com OTC.
  const byId=new Map();
  for(const rawRow of [...cloudPagedHistory,...getRealHistory()]){
    // Previously deleted PRICE ACTION history (19 Oct 2026) must not reappear from local caches.
    if((rawRow?.engine==='PRICE_ACTION'||rawRow?.profileKey==='M1:PRICE_ACTION') && historyRowDateKey(rawRow)==='2026-10-19')continue;
    if((rawRow?.engine==='PRICE_ACTION'||rawRow?.profileKey==='M1:PRICE_ACTION') && priceActionHistoryResetAt>0 && Number(rawRow.entryAt||rawRow.direct?.entryAt||rawRow.createdAt||0)<priceActionHistoryResetAt)continue;
    if(isRemovedHistoryRow(rawRow)||isManuallyExcludedHistoryRow(rawRow))continue;
    const id=String(rawRow?.id||'');
    if(!id)continue;
    const prev=byId.get(id);
    if(!prev || preferHistoryRow(rawRow,prev)) byId.set(id,rawRow);
  }

  const slotPriority=row=>{
    const raw=String(row?.profileKey||'').toUpperCase();
    if(/^(M1|M5):(REGULAR|OTC)$/.test(raw))return 3;
    if(/^(M1|M5):BOTH$/.test(raw))return 1;
    return 2;
  };
  const bySlot=new Map();
  for(const row of byId.values()){
    const tf=String(row?.timeframe||row?.direct?.timeframe||'M1').toUpperCase();
    const isOtc=Boolean(row?.isOtc)||String(row?.market||'').toUpperCase()==='OTC'||String(row?.asset||'').toUpperCase().endsWith('-OTC');
    const market=isOtc?'OTC':'REGULAR';
    const entryAt=Number(row?.entryAt||row?.direct?.entryAt||row?.createdAt||0);
    const key=`${row.engine||"STANDARD"}|${tf}|${market}|${entryAt}`;
    const prev=bySlot.get(key);
    if(!prev || slotPriority(row)>slotPriority(prev) ||
       (slotPriority(row)===slotPriority(prev)&&preferHistoryRow(row,prev))){
      bySlot.set(key,row);
    }
  }

  const merged=[...bySlot.values()].map(x=>projectHistoryForRecovery(x,selectedRecovery));
  merged.sort((a,b)=>Number(b.entryAt||b.createdAt||0)-Number(a.entryAt||a.createdAt||0));
  return merged;
}
function historyProgressRank(row){
  const phase=String(row?.phase||row?.status||'').toUpperCase();
  const stages=[row?.direct,row?.g1,row?.g2];
  const settled=stages.filter(s=>['WIN','LOSS','DRAW'].includes(String(s?.result||'').toUpperCase())).length;
  const phaseRank=phase==='WAIT_G1'||phase==='MG1'?1:phase==='WAIT_G2'||phase==='MG2'?2:0;
  return settled*10+phaseRank;
}
function preferHistoryRow(next,prev){
  if(!prev)return true;
  const n=historyProgressRank(next),p=historyProgressRank(prev);
  if(n!==p)return n>p;
  return historyRowFreshness(next)>=historyRowFreshness(prev);
}
function reconcileHistoryPagePresence(payload,rows){
  if(Number(payload?.offset||0)!==0||!payload?.date||!Array.isArray(payload.rows))return;
  const ids=new Set(rows.map(row=>String(row.id)));
  const activeIds=new Set([lastCloudRawSnapshot?.operation?.id,...Object.values(lastCloudRawSnapshot?.operations||{}).map(o=>o?.id)].filter(Boolean).map(String));
  const lower=rows.length?Math.min(...rows.map(row=>Number(row.entryAt||row.direct?.entryAt||row.createdAt||0))):Infinity;
  const mark=row=>{
    if(row.result!=='PENDING'||ids.has(String(row.id))||activeIds.has(String(row.id)))return row;
    if(!historyMatchesStrategy(row)||!historyMatchesEngineProfile(row)||historyRowDateKey(row)!==payload.date)return row;
    const market=row.isOtc||row.market==='OTC'?'OTC':'REGULAR';
    if(historyMarketFilter!=='ALL'&&historyMarketFilter!==market)return row;
    const entry=Number(row.entryAt||row.direct?.entryAt||row.createdAt||0);
    if(payload.hasMore&&(!rows.length||entry<=lower))return row;
    const stage=row.g2||row.g1||row.direct||row;
    if(serverNow()<=Number(stage.expiryAt||0)+15000)return row;
    return {...row,cloudRecordMissing:true};
  };
  saveRealHistory(getRealHistory().map(mark));
  cloudPagedHistory=cloudPagedHistory.map(mark);
}
function historyRowFreshness(row){
  return Math.max(
    Number(row?.finalizedAt||0),
    Number(row?.resultTimestamp||0),
    Number(row?.g2?.resultTimestamp||0),
    Number(row?.g1?.resultTimestamp||0),
    Number(row?.direct?.resultTimestamp||0),
    Number(row?.updatedAt||0),
    Number(row?.createdAt||0)
  ) || 0;
}
function resetHistoryPaging(){
  cloudPagedHistory=[];cloudHistoryPageOffset=0;cloudHistoryPageTotal=0;cloudHistoryHasMore=false;cloudHistoryPageLoading=false;cloudHistoryPageLoadedOnce=false;cloudHistoryRetryAt=0;
  const b=$('loadMoreHistory');if(b){b.disabled=false;b.textContent='Carregar mais';}
}
const HISTORY_PAGE_SIZE=50;
function requestMoreHistory(refresh=false){
  if(signalSource()==='QUOTEX'||demoMode||cloudHistoryPageLoading)return;
  cloudHistoryPageLoading=true;const b=$('loadMoreHistory');if(b){b.disabled=true;b.textContent='Carregando...';}
  const offset=refresh===true?0:cloudHistoryPageOffset;
  const date=historySelectedDate||cloudTodayKey||saoPauloDateKey();
  try{
    if(window.NexusAndroid&&typeof NexusAndroid.requestCloudHistoryPage==='function'){
      NexusAndroid.requestCloudHistoryPage(refresh===true?0:cloudHistoryPageOffset,HISTORY_PAGE_SIZE,selectedTimeframe,selectedRecovery,historyMarketFilter,date);
      return;
    }
    // Navegador: usa a API Web autenticada. O bridge NexusAndroid existe apenas
    // no container nativo; sem este fallback o Histórico nunca consultava o Cloud.
    const user=nexusFirebaseAuth?.currentUser;
    if(!user||typeof user.getIdToken!=='function'||!nexusCloudSessionAuthorized()){
      cloudHistoryPageLoading=false;if(b){b.disabled=false;b.textContent='Tentar novamente';}
      return;
    }
    const viewKey=historyViewKey();
    const params=new URLSearchParams({
      offset:String(offset),limit:String(HISTORY_PAGE_SIZE),timeframe:String(selectedTimeframe),
      recovery:String(selectedRecovery),market:String(historyMarketFilter),engineMode:String(marketMode()),date:String(date)
    });
    (async()=>{
      try{
        const token=await user.getIdToken();
        if(nexusFirebaseAuth?.currentUser!==user||viewKey!==historyViewKey()){
          cloudHistoryPageLoading=false;if(b){b.disabled=false;b.textContent='Carregar mais';}
          return;
        }
        const response=await fetch('/web-api/history?'+params.toString(),{
          method:'GET',headers:{Authorization:'Bearer '+token,'Cache-Control':'no-cache'},
          cache:'no-store'
        });
        const payload=await response.json().catch(()=>null);
        if(!response.ok||!payload||!Array.isArray(payload.rows))throw new Error(payload?.error||'history_request_failed');
        if(viewKey!==historyViewKey()){
          cloudHistoryPageLoading=false;if(b){b.disabled=false;b.textContent='Carregar mais';}
          return;
        }
        window.NexusCloud?.onHistoryPage?.({...payload,viewKey});
      }catch(error){
        cloudHistoryPageLoading=false;cloudHistoryRetryAt=Date.now()+3000;
        if(b){b.disabled=false;b.textContent='Tentar novamente';}
        console.warn('[NEXUS History] browser fetch failed',String(error?.message||error));
      }
    })();
  }catch(e){cloudHistoryPageLoading=false;if(b){b.disabled=false;b.textContent='Tentar novamente';}}
}
let historyPrefetchBusy=false;
let historyPrefetchSequence=0;
let historyPrefetchExpectedKey='';
let historyPrefetchPending=0;
let historyPrefetchBatch=0;
// Mantém as quatro visões (M1/M5 × Mercado/OTC) aquecidas em segundo plano.
const HISTORY_PREFETCH_INTERVAL_MS=60000;
const HISTORY_PREFETCH_STALE_MS=55000;
const HISTORY_PREFETCH_BOOT_TIMEOUT_MS=15000;
let historyPrefetchInitialQueue=[];
let historyPrefetchTargetMode='';
function finishNexusBootAfterHistoryPrefetch(force=false){
  if(!nexusBootAwaitCloud||(!force&&(historyPrefetchBusy||historyPrefetchInitialQueue.length)))return false;
  nexusBootAwaitCloud=false;clearTimeout(nexusBootFallbackTimer);
  accessSetAuthPending(false);accessFinishBootVisual({hideGate:true});
  const txt=$('accessAuthLoading')?.querySelector('.access-auth-text');if(txt)txt.textContent='Atualizando dados…';
  setTimeout(()=>{try{drawChart();window.dispatchEvent(new Event('resize'));}catch(e){}},40);
  return true;
}
function runInitialHistoryPrefetchNext(){
  if(!historyPrefetchInitialQueue.length){finishNexusBootAfterHistoryPrefetch();return;}
  if(document.hidden||!cloudTransportOnline||demoMode)return;
  const batch=++historyPrefetchBatch;
  const targets=historyPrefetchInitialQueue.splice(0);
  historyPrefetchPending=targets.length;
  historyPrefetchBusy=true;
  targets.forEach(target=>prefetchHistoryView(target.tf,target.mode,batch));
  setTimeout(()=>{
    if(batch!==historyPrefetchBatch||!historyPrefetchBusy)return;
    historyPrefetchPending=0;historyPrefetchBusy=false;historyPrefetchExpectedKey='';
    finishNexusBootAfterHistoryPrefetch(true);
  },HISTORY_PREFETCH_BOOT_TIMEOUT_MS);
}
function startInitialHistoryPrefetch(){
  const selectedMode=marketMode();
  const modes=[selectedMode,selectedMode==='REGULAR'?'OTC':'REGULAR'];
  const tfs=[selectedTimeframe,selectedTimeframe==='M1'?'M5':'M1'];
  historyPrefetchInitialQueue=[{tf:selectedTimeframe,mode:selectedMode}];
  historyPrefetchNextTf=selectedTimeframe==='M1'?'M5':'M1';
  runInitialHistoryPrefetchNext();
}
function historyPrefetchScope(tf,engineMode=marketMode()){
  // A sincronização de fundo sempre consulta o dia atual, mesmo quando o
  // usuário está visualizando outra data no Histórico.
  const date=cloudTodayKey||saoPauloDateKey();
  return {tf,recovery:selectedRecovery,market:'ALL',date,engineMode,key:historyViewKey(tf,selectedRecovery,'ALL',date,engineMode)};
}
function applyHistoryPrefetchPage(payload,scope){
  if(!payload||payload.error||!Array.isArray(payload.rows))return;
  if(String(payload.date||scope.date)!==scope.date)return;
  rememberH1M1OtcHiddenIds(payload.hiddenIds);
  const hiddenIds=new Set((Array.isArray(payload.hiddenIds)?payload.hiddenIds:[]).map(String));
  if(hiddenIds.size){
    saveRealHistory(getRealHistory().filter(row=>!hiddenIds.has(String(row?.id||''))));
    for(const cachedView of cloudHistoryViewCache.values())if(Array.isArray(cachedView?.rows))cachedView.rows=cachedView.rows.filter(row=>!hiddenIds.has(String(row?.id||'')));
  }
  const freshRows=payload.rows.map(cloudHistoryRow).filter(row=>!isRemovedHistoryRow(row)&&!hiddenIds.has(String(row?.id||'')));
  // Persiste os registros mais recentes recebidos do Cloud no cache local.
  // Sem isso, a tela mostra a página atualizada apenas em memória e, ao reabrir,
  // volta a exibir o histórico local antigo até uma nova sincronização.
  if(freshRows.length){
    let durableRows=getRealHistory();
    for(const row of freshRows)durableRows=upsert(durableRows,row);
    saveRealHistory(durableRows);
  }
  const previous=cloudHistoryViewCache.get(scope.key);
  const freshIds=new Set(freshRows.map(row=>String(row.id)));
  const oldestFresh=freshRows.length?Math.min(...freshRows.map(row=>Number(row.entryAt||row.direct?.entryAt||row.createdAt||0))):Infinity;
  const olderRows=(previous?.rows||[]).filter(row=>{
    const at=Number(row.entryAt||row.direct?.entryAt||row.createdAt||0);
    return at<oldestFresh&&!freshIds.has(String(row.id))&&!hiddenIds.has(String(row.id||''))&&!isRemovedHistoryRow(row);
  });
  const mergedById=new Map();
  for(const row of [...olderRows,...freshRows]){
    const id=String(row?.id||'');if(!id)continue;
    const previous=mergedById.get(id);
    if(!previous||preferHistoryRow(row,previous))mergedById.set(id,row);
  }
  const rows=[...mergedById.values()].sort((a,b)=>Number(b.entryAt||b.createdAt||0)-Number(a.entryAt||a.createdAt||0)).slice(0,1000);
  const cache={
    rows,offset:Math.max(Number(payload.offset||0)+Number(payload.rows.length||0),Number(previous?.offset||0)),
    total:Number(payload.total||0),hasMore:Boolean(payload.hasMore),stats:payload.stats?{...payload.stats}:previous?.stats||null,
    refreshedAt:Date.now()
  };
  cloudHistoryViewCache.delete(scope.key);cloudHistoryViewCache.set(scope.key,cache);
  while(cloudHistoryViewCache.size>24)cloudHistoryViewCache.delete(cloudHistoryViewCache.keys().next().value);
  const currentViewMatches=historySelectedDate===scope.date&&selectedTimeframe===scope.tf&&selectedRecovery===scope.recovery&&signalSource()!=='QUOTEX'&&marketMode()===scope.engineMode;
  if(currentViewMatches){
    const currentById=new Map(cloudPagedHistory.map(row=>[String(row?.id||''),row]).filter(([id])=>id));
    for(const row of freshRows){
      const id=String(row?.id||'');if(!id)continue;
      const previous=currentById.get(id);
      if(!previous||preferHistoryRow(row,previous))currentById.set(id,row);
    }
    cloudPagedHistory=[...currentById.values()].sort((a,b)=>Number(b.entryAt||b.createdAt||0)-Number(a.entryAt||a.createdAt||0));
    cloudHistoryPageLoadedOnce=true;
    cloudHistoryStats=cache.stats?{...cache.stats}:cloudHistoryStats;
    saveHistoryViewCache();
    renderHistory();
  }
}
function prefetchHistoryView(tf,engineMode=marketMode(),batchId=historyPrefetchBatch){
  if(demoMode||document.hidden||!cloudTransportOnline)return false;
  if(typeof nexusCloudSessionAuthorized==='function'&&!nexusCloudSessionAuthorized())return false;
  const scope=historyPrefetchScope(tf,engineMode);if(!scope)return false;
  const cached=cloudHistoryViewCache.get(scope.key);
  if(Date.now()-Number(cached?.refreshedAt||0)<HISTORY_PREFETCH_STALE_MS){
    if(batchId===historyPrefetchBatch&&historyPrefetchBusy){historyPrefetchPending=Math.max(0,historyPrefetchPending-1);if(!historyPrefetchPending){historyPrefetchBusy=false;finishNexusBootAfterHistoryPrefetch();}}
    return false;
  }
  const modeRequest=window.NexusAndroid&&typeof NexusAndroid.requestCloudHistoryPageForMode==='function';
  if(!modeRequest&&(!window.NexusAndroid||typeof NexusAndroid.requestCloudHistoryPage!=='function'||engineMode!==marketMode())){
    if(batchId===historyPrefetchBatch&&historyPrefetchBusy){historyPrefetchPending=Math.max(0,historyPrefetchPending-1);if(!historyPrefetchPending){historyPrefetchBusy=false;finishNexusBootAfterHistoryPrefetch();}}
    return false;
  }
  const callbackName='NexusHistoryPrefetch'+(++historyPrefetchSequence);
  let settled=false;
  const settle=payload=>{
    if(settled)return;settled=true;
    try{delete window[callbackName]}catch(e){}
    applyHistoryPrefetchPage(payload,scope);
    if(batchId===historyPrefetchBatch&&historyPrefetchBusy){
      historyPrefetchPending=Math.max(0,historyPrefetchPending-1);
      if(!historyPrefetchPending){historyPrefetchBusy=false;historyPrefetchExpectedKey='';finishNexusBootAfterHistoryPrefetch();}
    }
  };
  window[callbackName]=settle;
  try{
    historyPrefetchExpectedKey=scope.key;
    if(modeRequest)NexusAndroid.requestCloudHistoryPageForMode(0,HISTORY_PAGE_SIZE,scope.tf,scope.recovery,scope.market,scope.date,scope.engineMode,callbackName);
    else NexusAndroid.requestCloudHistoryPage(0,HISTORY_PAGE_SIZE,scope.tf,scope.recovery,scope.market,scope.date,callbackName);
    return true;
  }catch(e){settle({error:'request_failed',rows:[]});return false;}
}
function runHistoryPrefetch(){
  if(historyPrefetchInitialQueue.length){runInitialHistoryPrefetchNext();return;}
  if(historyPrefetchBusy||document.hidden||!cloudTransportOnline||demoMode)return;
  // Atualiza as quatro combinações em paralelo, independentemente da aba
  // aberta. Cada resposta alimenta seu próprio cache sem trocar o Radar.
  const mode=marketMode();
  const modes=[mode,mode==='REGULAR'?'OTC':'REGULAR'];
  const targets=modes.flatMap(engineMode=>['M1','M5'].map(tf=>({tf,mode:engineMode})));
  const batch=++historyPrefetchBatch;
  historyPrefetchPending=targets.length;
  historyPrefetchBusy=true;
  targets.forEach(target=>prefetchHistoryView(target.tf,target.mode,batch));
  // Protege contra callback perdido; respostas tardias ainda atualizam seus caches.
  setTimeout(()=>{
    if(batch!==historyPrefetchBatch||!historyPrefetchBusy)return;
    historyPrefetchPending=0;historyPrefetchBusy=false;historyPrefetchExpectedKey='';
  },15000);
}
// Atualização leve das quatro visões em segundo plano.
setInterval(runHistoryPrefetch,HISTORY_PREFETCH_INTERVAL_MS);
// A visão aberta precisa de atualização própria: o prefetch de 60s alimenta
// caches, mas não garante que a linha visível acompanhe uma transição do Radar.
// Consulta somente enquanto Histórico está aberto; nunca sobrepõe uma página em voo.
const HISTORY_ACTIVE_REFRESH_INTERVAL_MS=2000;
setInterval(()=>{
  const historyView=$('history');
  if(document.hidden||!cloudTransportOnline||demoMode||!historyView?.classList.contains('active'))return;
  if(cloudHistoryPageLoading||signalSource()==='QUOTEX')return;
  requestMoreHistory(true);
},HISTORY_ACTIVE_REFRESH_INTERVAL_MS);
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)setTimeout(runHistoryPrefetch,250);
});

function updateHistoryLoadUi(loadedCount){
  const b=$('loadMoreHistory'),m=$('historyLoadMeta');if(!b||!m)return;
  if(demoMode){b.hidden=true;m.textContent='';return;}
  b.hidden=!cloudHistoryHasMore; b.disabled=cloudHistoryPageLoading;
  m.textContent=cloudHistoryPageTotal?`${Math.min(loadedCount,cloudHistoryPageTotal)} de ${cloudHistoryPageTotal}`:'';
}

function updateHistoryScoreCards(){
  const recovery=String(selectedRecovery||'NONE').toUpperCase();
  const g1=$('histWinG1Card'),summary=document.querySelector('.history-summary');
  if(g1) g1.style.display=recovery==='G1'?'':'none';
  const g2=$('histWinG2Card');if(g2)g2.style.display='none';
  if(summary){
    const columns=recovery==='G1'?5:4;
    summary.style.setProperty('--history-score-cols',String(columns));
  }
}
function hideConsecutiveLossesFromRenderedHistory(rows){
  // LOSS já exibido no Radar é resultado público e deve permanecer no histórico.
  // A validação silenciosa acontece antes da publicação, no motor Cloud.
  return Array.isArray(rows)?rows:[];
}

const M1_REGULAR_PENDING_GRACE_MS = 3 * 60 * 1000;
const M5_REGULAR_PENDING_GRACE_MS = 10 * 60 * 1000;

// Oculta somente linhas PENDING cujo prazo de expiração + folga já passou.
// PRICE_ACTION (H1 Reteste) e operações ainda ativas permanecem intactas.
function isStaleM5RegularHistoryRow(row, at = serverNow()){
  if(!row)return false;
  const tf=String(row.timeframe||row.direct?.timeframe||'').toUpperCase();
  const profile=String(row.profileKey||'').toUpperCase();
  const engine=String(row.engine||row.engineKey||'').toUpperCase();
  if(engine.includes('PRICE_ACTION')||profile.includes('PRICE_ACTION'))return false;

  const isM5=tf==='M5'||/^M5:/.test(profile);
  if(!isM5)return false;
  const asset=String(row.asset||row.direct?.asset||'').toUpperCase();
  const market=String(row.market||row.marketMode||row.direct?.market||'').toUpperCase();
  if(row.isOtc===true||market==='OTC'||asset.endsWith('-OTC'))return false;

  const result=String(row.canonicalResult||row.finalResult||row.result||row.direct?.result||'PENDING').toUpperCase();
  if(result!=='PENDING')return false;

  const duration=5*60*1000;
  const grace=M5_REGULAR_PENDING_GRACE_MS;
  const stages=[row.direct,row.g1,row.g2].filter(stage=>stage&&typeof stage==='object');
  let latestExpiry=Number(row.expiryAt||0);
  for(const stage of stages){
    const entryAt=Number(stage.entryAt||0);
    const expiryAt=Number(stage.expiryAt||0)||(entryAt>0?entryAt+duration:0);
    latestExpiry=Math.max(latestExpiry,expiryAt);
  }
  if(!latestExpiry){
    const entryAt=Number(row.entryAt||row.createdAt||0);
    latestExpiry=entryAt>0?entryAt+duration:0;
  }
  // Uma operação explicitamente ausente no Cloud não deve ficar presa como PENDING.
  if(row.cloudRecordMissing===true)return true;
  // PENDING M5 Mercado sem qualquer timestamp é um registro inválido, não um sinal ativo.
  if(!latestExpiry)return true;
  return Number(at)>=latestExpiry+grace;
}
function filterStaleM5RegularHistory(rows,at=serverNow()){
  return (Array.isArray(rows)?rows:[]).filter(row=>!isStaleM5RegularHistoryRow(row,at));
}


function historyDeleteTarget(row){
  const raw=row?.entryAt||row?.direct?.entryAt||row?.g1?.entryAt||row?.g2?.entryAt||row?.createdAt||row?.finalizedAt||row?.timestamp||row?.time||row?.entryTime||0;
  let epoch=Number(raw);
  if(!Number.isFinite(epoch)||epoch<=0)epoch=typeof raw==='string'?Date.parse(raw):0;
  if(!Number.isFinite(epoch)||epoch<=0||!row?.id)return null;
  if(epoch<1e12)epoch*=1000;
  const dateParts=new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date(epoch));
  const date=dateParts.filter(p=>['year','month','day'].includes(p.type)).map(p=>p.value).join('-');
  const time=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(epoch));
  const asset=String(row.asset||row.direct?.asset||row.g1?.asset||row.g2?.asset||row.symbol||row.pair||'').trim();
  const direction=String(row.direction||row.direct?.direction||'').trim().toUpperCase();
  const timeframe=String(row.timeframe||row.direct?.timeframe||row.g1?.timeframe||row.g2?.timeframe||row.interval||row.profileKey||'').trim().toUpperCase()||(Number(row?.direct?.durationMs||row?.durationMs||0)===300000?'M5':'M1');
  const market=(row.isOtc===true||row.direct?.isOtc===true||String(row.market||row.marketMode||row.direct?.market||'').toUpperCase().includes('OTC')||asset.toUpperCase().endsWith('-OTC'))?'OTC':'REGULAR';
  const result=String(row.result||row.finalResult||row.canonicalResult||row.status||'').trim().toUpperCase();
  const normalizedResult=['WIN','WIN_DIRECT'].includes(result)?'WIN_DIRECT':result;
  if(!date||!asset||!['CALL','PUT'].includes(direction)||!['M1','M5'].includes(timeframe)||!['OTC','REGULAR'].includes(market)||!['LOSS','WIN_DIRECT','WIN_G1','WIN_G2','DRAW','PENDING'].includes(normalizedResult))return null;
  return {date,target:{id:String(row.id),time,asset,direction,timeframe,market,result:normalizedResult}};
}
function renderHistory(){
  if(signalSource()!=='QUOTEX')updateHistoryScoreCards();
  const all=(signalSource()==='QUOTEX'?quotexHistoryRows:(demoMode?getDemoHistory():mergedRealHistory()))
    .filter(historyMatchesStrategy)
    .filter(historyMatchesEngineProfile)
    .filter(x=>!historySelectedDate||historyRowDateKey(x)===historySelectedDate);
  const scoped=historyMarketFilter==='ALL'?all:all.filter(x=>(x.isOtc||x.market==='OTC'?'OTC':'REGULAR')===historyMarketFilter);
  const finals=['WIN','WIN_DIRECT','WIN_G1','LOSS','DRAW'];
  // PENDING já exibido pertence ao histórico persistente do Cloud e não pode sumir só porque outro PREPARAR virou a operação ativa.
  const historyRows=filterStaleM5RegularHistory(scoped);
  const visible=hideConsecutiveLossesFromRenderedHistory(historyRows.filter(x=>finals.includes(String(x.result||'').toUpperCase())||String(x.result||'').toUpperCase()==='PENDING'));
  const settled=visible.filter(x=>finals.includes(String(x.result||'').toUpperCase()));
  const localWinDirect=settled.filter(x=>['WIN','WIN_DIRECT'].includes(String(x.result).toUpperCase())).length,localWinG1=settled.filter(x=>String(x.result).toUpperCase()==='WIN_G1').length,localWinG2=settled.filter(x=>String(x.result).toUpperCase()==='WIN_G2').length;
  const localWins=localWinDirect+localWinG1+localWinG2,localLosses=settled.filter(x=>String(x.result).toUpperCase()==='LOSS').length,localResolved=localWins+localLosses;
  // O placar deve refletir exatamente as operações finais que estão visíveis na lista,
  // respeitando filtros de estratégia, perfil, mercado e data.
  const winDirect=localWinDirect,winG1=localWinG1,winG2=localWinG2;
  const wins=localWins;
  const losses=localLosses;
  const resolved=localResolved;
  const rate=resolved?Math.round(wins/resolved*100):0;
  const total=visible.length;
  $('histRate').textContent=resolved?`${rate}%`:'--';$('histWinDirect').textContent=winDirect;$('histWinG1').textContent=winG1;const histWinG2El=$('histWinG2');if(histWinG2El)histWinG2El.textContent=winG2;$('histLoss').textContent=losses;
  const histRateVisible=$('histRateVisible');if(histRateVisible)histRateVisible.textContent=resolved?`${rate}%`:'--';
  const histWin=$('histWin');if(histWin)histWin.textContent=wins;
  const histLossVisible=$('histLossVisible');if(histLossVisible)histLossVisible.textContent=losses;
  const histScore=$('histScore');if(histScore)histScore.textContent=`${wins} x ${losses}`;$('todaySignals').textContent=resolved;$('todayWins').textContent=`${wins} WIN • ${losses} LOSS`;$('accuracy').textContent=resolved?`${(wins/resolved*100).toFixed(1)}%`:'--';
  const scored=settled.filter(x=>Number.isFinite(Number(x.confidence)));$('avgScore').textContent=scored.length?Math.round(scored.reduce((a,x)=>a+Number(x.confidence),0)/scored.length):'--';
  const historyHtml=visible.length?visible.map(x=>{const raw=String(x.result||'PENDING').toUpperCase(),label=resultLabel(x),win=['WIN','WIN_DIRECT','WIN_G1','WIN_G2'].includes(raw),cls=win?'call-text':raw==='LOSS'?'put-text':'draw',isH1Reteste=String(x.engine||x.engineKey||'').toUpperCase()==='PRICE_ACTION',isOtc=Boolean(x.isOtc)||String(x.market||'').toUpperCase()==='OTC'||String(x.asset||'').toUpperCase().endsWith('-OTC'),marketLabel=isOtc?'OTC':'MERCADO',tf=String(x.timeframe||'').toUpperCase()||(Number(x?.direct?.durationMs||x?.durationMs||0)===300000?'M5':'M1'),meta=isH1Reteste?`${tf} • ${marketLabel}`:`${x.timeframe||'M1'} • ${recoveryLabel(x.recoveryMode||'NONE')}${isOtc?' • OTC':''} • entrada ${x.entryAt?historyTimeLabel(x.entryAt):'--'}`;return `<div class="history-swipe" data-history-id="${encodeURIComponent(String(x.id||''))}"><div class="history-item"><div class="history-icon ${String(x.direction).toLowerCase()}">${x.direction==='CALL'?'↗':'↘'}</div><div class="history-main"><b>${x.asset} • ${x.direction}</b><span>${meta}</span></div><div class="result"><b class="${cls}">${label}</b><span>${x.when||''}</span></div></div>`;}).join(''):`<div class="connection-msg">${signalSource()==='QUOTEX'?'Histórico próprio da Quotex aguardando conexão do feed.':`Sem operações em ${formatHistoryDateLabel(historySelectedDate)} para ${selectedTimeframe} • ${recoveryLabel(selectedRecovery)}.`}</div>`;
  if($('historyList').innerHTML!==historyHtml)$('historyList').innerHTML=historyHtml;
  updateHistoryLoadUi(visible.length);
  refreshStrategyLabels();
}
if($('loadMoreHistory'))$('loadMoreHistory').onclick=requestMoreHistory;
$('clearHistory').onclick=()=>{
  if(!nexusHasAdminAccess()){
    toast('Apenas o administrador pode limpar o histórico');
    return;
  }
  if(demoMode){
    if(!confirm('Limpar todo o histórico demo?'))return;
    localStorage.removeItem('nexusHistoryDemoV3');
    renderHistory();
    toast('Histórico limpo');
    return;
  }

  if(!confirm(`Limpar o histórico de ${formatHistoryDateLabel(historySelectedDate)}?`))return;

  const btn=$('clearHistory');
  btn.disabled=true;
  btn.textContent='Limpando...';

  try{
    if(window.NexusAndroid&&typeof NexusAndroid.clearCloudHistoryDate==='function'){
      NexusAndroid.clearCloudHistoryDate(historySelectedDate||cloudTodayKey||saoPauloDateKey());
    }else{
      btn.disabled=false;
      btn.textContent='Limpar dia';
      toast('Cloud indisponível');
    }
  }catch(e){
    btn.disabled=false;
    btn.textContent='Limpar dia';
    toast('Não foi possível limpar');
  }
};

function notifyFinalOperation(op){
  const result=op.finalResult;if(!result)return;const at=Number(op.finalAt||0);if(!Number.isFinite(at)||Math.abs(serverNow()-at)>90000)return;
  const key=`${op.id}:${result}`;if(localStorage.getItem('nexusLastNotifiedResultId')===key)return;localStorage.setItem('nexusLastNotifiedResultId',key);
  const label=result==='WIN_DIRECT'?'WIN DIRETO':result==='WIN_G1'?'WIN G1':result==='WIN_G2'?'WIN G2':result==='DRAW'?'EMPATE':'LOSS';notify(`NEXUS • ${label}`,`${op.asset} • ${op.direction}`);
}
function finalizeOperation(result,finalAt,reason=''){
  if(!nexusOperation)return;
  const op={...nexusOperation,status:'FINAL',finalResult:result,
    recoveryMode:String(nexusOperation?.recoveryMode||selectedRecovery||'NONE').toUpperCase(),finalAt:Number(finalAt)||serverNow(),finalReason:reason};
  upsertReal(operationHistoryRecord(op));localStorage.setItem(LAST_FINISHED_KEY,String(op.finalAt));
  saveOperation(null);clearPersistedActive();activeSignal=null;entryPulseDone=false;paintIdleCard();renderHistory();notifyFinalOperation(op);if(latestScan)renderScanner(latestScan);
}
function cancelOperationBeforeEntry(reason='closed_before_entry'){
  if(!nexusOperation)return;const id=nexusOperation.id;removeReal(id);saveOperation(null);clearPersistedActive();activeSignal=null;entryPulseDone=false;paintIdleCard();renderHistory();setTimeout(()=>rescanMarketNow(),180);
}
function setWaitingG1(entry,exit){
  if(!nexusOperation)return;nexusOperation.direct={...nexusOperation.direct,result:'LOSS',entryPrice:entry,exitPrice:exit};nexusOperation.status='WAIT_G1';saveOperation(nexusOperation);clearPersistedActive();activeSignal=null;paintWaitingG1(nexusOperation);syncOperationHistory();
}
function restoreActiveOperation(){
  const op=loadOperation();if(!op||!op.status||op.status==='FINAL')return false;nexusOperation=op;
  if(op.status==='DIRECT'&&op.direct){persistActiveSignal(op.direct);return paintSignalState(op.direct,{real:false,restored:true});}
  if(op.status==='MG1'&&op.g1){persistActiveSignal(op.g1);return paintSignalState(op.g1,{real:false,restored:true});}
  if(op.status==='WAIT_G1'||op.status==='WAIT_G2'){paintWaitingG1(op);return true;}return false;
}
function compactToScan(raw,meta={}){
  if(!raw||!['NB41','NB42','NB43','NB44'].includes(raw.n)||raw.e!=='S'||!['M1','M5','M15'].includes(String(raw.t||'').toUpperCase()))throw new Error('payload_invalido');
  const timeframe=String(raw.t).toUpperCase(),generatedAt=Number(raw.g),entryAt=Number(raw.i),expiryBars=Math.max(1,Math.min(3,Number(raw.b)||1)),duration=tfMs(timeframe);
  if(!Number.isFinite(generatedAt)||!Number.isFinite(entryAt)||Math.abs(entryAt-(generatedAt+duration))>1800)throw new Error('horario_invalido');
  const opportunities=(Array.isArray(raw.o)?raw.o:[]).map(x=>{
    const direction=x.d==='C'?'CALL':x.d==='P'?'PUT':'WAIT',confidence=Number(x.q)||0,edge=Number(x.e)||0,regime=Number(x.g)||0;
    return {asset:String(x.a||'').toUpperCase(),timeframe,direction,confidence,edge,price:Number(x.x),prevPrice:Number(x.p),rsi:Number(x.r),volatilityOk:Number(x.v)===1,regimeOk:regime>=1,dataFresh:true,trend:direction==='CALL'?'Alta':direction==='PUT'?'Baixa':'Lateral',momentum:confidence>=90?'Muito forte':confidence>=82?'Forte':'Moderado',confirm:confidence>=90?'6/8':confidence>=82?'5/8':'4/8'};
  }).filter(x=>x.asset&&Number.isFinite(x.price));
  if(!opportunities.length)throw new Error('sem_pares');
  const age=serverNow()-generatedAt,maxAge=timeframe==='M1'?MAX_SCAN_AGE_M1:Math.min(tfMs(timeframe)/2,90000);
  const timingReason=age>maxAge?'stale_scan':entryAt-serverNow()<MIN_LEAD_REAL?'insufficient_lead_time':null;
  return {event:'scan',scannerId:'TV-CLOUDFLARE-v4.2',timeframe,generatedAt,entryAt,deadlineAt:entryAt-MIN_LEAD_REAL,expiryBars,monitored:opportunities.length,opportunities,minScore:MIN_SCORE_REAL,minEdge:MIN_EDGE_REAL,signalRejectedReason:timingReason,receivedAt:Number(meta.receivedAt)||Date.now(),postedAt:Number(meta.postedAt)||Date.now()};
}
function priceAtScanTime(scan,o,target){
  if(!o||!Number.isFinite(target))return null;const d=tfMs(scan.timeframe);
  if(Math.abs(scan.generatedAt-target)<=1800)return Number(o.price);
  if(Math.abs((scan.generatedAt-d)-target)<=1800&&Number.isFinite(Number(o.prevPrice)))return Number(o.prevPrice);
  return null;
}
function completedReal(){return getRealHistory().filter(x=>['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(String(x.result||'').toUpperCase()));}
function realLossStreak(){let n=0;for(const x of completedReal()){if(String(x.result).toUpperCase()==='LOSS')n++;else break;}return n;}
function signalsToday(){const now=new Date(),start=new Date(now.getFullYear(),now.getMonth(),now.getDate()).getTime();return getRealHistory().filter(x=>Number(x.generatedAt||0)>=start&&String(x.result||'').toUpperCase()!=='PENDING').length;}
function engineGate(){if(Date.now()<breakerUntil)return{ok:false,reason:'circuit_breaker'};if(signalsToday()>=MAX_SIGNALS_PER_DAY)return{ok:false,reason:'daily_signal_limit'};return{ok:true};}
function directCooldownActive(){const last=Number(localStorage.getItem(LAST_FINISHED_KEY)||0);return last>0&&serverNow()-last<SIGNAL_COOLDOWN_MS;}
function updateBreaker(){if(realLossStreak()>=MAX_LOSS_STREAK){breakerUntil=Date.now()+BREAKER_MS;localStorage.setItem('nexusBreakerUntil',String(breakerUntil));}}
function hasOpenReal(){return operationBusy();}
function findOpp(scan,asset,direction=null){return scan.opportunities.find(o=>o.asset===asset&&(!direction||o.direction===direction));}
function latestEligibleBoundary(){let boundary=0;for(const asset of eligibleMarketAssets()){const last=(iqCandles[asset]||[]).at(-1);const from=Number(last?.from)||0;if(from>boundary)boundary=from;}return boundary;}
function rescanMarketNow(){
  if(CLOUD_SOURCE_OF_TRUTH)return;
  if(!iqLive)return;
  if(operationBusy()&&nexusOperation.status!=='WAIT_G1')return;
  const boundary=latestEligibleBoundary();
  if(!Number.isFinite(boundary)||boundary<=0)return;

  const now=serverNow(),currentBoundary=Math.floor(now/300000)*300000;
  if(boundary<currentBoundary-300000 || boundary>currentBoundary+300000)return;

  if(boundary<=iqLastScanBoundary)iqLastScanBoundary=boundary-1;
  scheduleIqScan(boundary);
}
function validateActiveMarketState(){
  if(CLOUD_SOURCE_OF_TRUTH)return false;
  if(!activeSignal||!nexusOperation)return false;const asset=String(activeSignal.asset||''),meta=iqMarketMeta[asset];if(!meta||!Number(meta.updatedAt))return false;
  const now=serverNow(),entryAt=Number(activeSignal.entryAt||0);
  // Só cancela antes da entrada. Depois que começou, espera obrigatoriamente os 5 minutos.
  if(meta.open===false&&entryAt&&now<entryAt){cancelOperationBeforeEntry(activeSignal.isOtc?'otc_closed':'market_closed');return true;}return false;
}
function createLocalSignal(scan,o,stage='DIRECT',parentId=null){
  const duration=tfMs('M5'),entryAt=Number(scan.entryAt),id=stage==='MG1'?`${parentId}-G1`:`${parentId||`OP-${entryAt}`}-D`;
  return {event:'signal',id,asset:o.asset,timeframe:'M5',direction:o.direction,confidence:o.confidence,edge:o.edge,price:o.price,payout:o.payout,isOtc:Boolean(o.isOtc),market:o.isOtc?'OTC':'REGULAR',expiresIn:300,expiryBars:1,generatedAt:scan.generatedAt,timestamp:scan.generatedAt,entryAt,deadlineAt:entryAt-MIN_LEAD_REAL,expiryAt:entryAt+duration,trend:o.trend,momentum:o.momentum,rsi:o.rsi,confirm:o.confirm,stage,parentId,result:'PENDING'};
}
function startDirectOperation(scan,o){
  const id=`OP-${scan.entryAt}`,sig=createLocalSignal(scan,o,'DIRECT',id);nexusOperation={id,status:'DIRECT',asset:o.asset,direction:o.direction,market:o.isOtc?'OTC':'REGULAR',isOtc:Boolean(o.isOtc),payout:o.payout,direct:sig,g1:null,finalResult:null};saveOperation(nexusOperation);persistActiveSignal(sig);upsertReal(operationHistoryRecord(nexusOperation));paintSignalState(sig,{real:true,restored:false});renderHistory();notifySignalOnce(sig);return sig;
}
function startG1Operation(scan,o){
  if(!nexusOperation||nexusOperation.status!=='WAIT_G1')return null;const sig=createLocalSignal(scan,o,'MG1',nexusOperation.id);nexusOperation.g1=sig;nexusOperation.status='MG1';saveOperation(nexusOperation);persistActiveSignal(sig);upsertReal(operationHistoryRecord(nexusOperation));paintSignalState(sig,{real:true,restored:false});renderHistory();notifySignalOnce(sig);return sig;
}
function tradeResult(direction,entry,exit){if(entry===exit)return'DRAW';if(direction==='CALL')return exit>entry?'WIN':'LOSS';return exit<entry?'WIN':'LOSS';}
function resolveCurrentOperationFromHistory(){
  if(CLOUD_SOURCE_OF_TRUTH)return false;
  if(!nexusOperation||!['DIRECT','MG1'].includes(nexusOperation.status))return false;const stage=nexusOperation.status==='MG1'?nexusOperation.g1:nexusOperation.direct;if(!stage)return false;
  const now=serverNow(),expiryAt=Number(stage.expiryAt);if(!Number.isFinite(expiryAt)||now<expiryAt)return false;
  const rows=iqCandles[stage.asset]||[];if(!rows.length)return false;const ec=candleForEntry(rows,Number(stage.entryAt)),xc=candleForExpiry(rows,expiryAt);if(!ec||!xc)return false;
  const entry=Number.isFinite(Number(stage.entryPrice))?Number(stage.entryPrice):Number(ec.open),exit=Number(xc.close);if(!Number.isFinite(entry)||!Number.isFinite(exit))return false;
  const r=tradeResult(stage.direction,entry,exit);
  if(nexusOperation.status==='DIRECT'){
    nexusOperation.direct={...stage,entryPrice:entry,exitPrice:exit,result:r,resultTimestamp:expiryAt};saveOperation(nexusOperation);
    if(r==='WIN'){finalizeOperation('WIN_DIRECT',expiryAt);return true;}
    if(r==='DRAW'){finalizeOperation('DRAW',expiryAt);return true;}
    // G1 só nasce imediatamente após o LOSS. Reabrir o app horas depois não cria G1 atrasado.
    if(mg1Enabled()&&now-expiryAt<=90000){setWaitingG1(entry,exit);return true;}
    finalizeOperation('LOSS',expiryAt,mg1Enabled()?'g1_window_expired':'g1_disabled');updateBreaker();return true;
  }
  nexusOperation.g1={...stage,entryPrice:entry,exitPrice:exit,result:r,resultTimestamp:expiryAt};saveOperation(nexusOperation);
  if(r==='WIN')finalizeOperation('WIN_G1',expiryAt);else finalizeOperation('LOSS',expiryAt,r==='DRAW'?'g1_draw':'g1_loss');updateBreaker();return true;
}
function processRealScan(scan){
  if(CLOUD_SOURCE_OF_TRUTH)return false;
  lastServerEventAt=Date.now();$('clockSkew').textContent=timeNow(scan.receivedAt||Date.now());resolveCurrentOperationFromHistory();
  const timely=!scan.signalRejectedReason&&Number(scan.entryAt)-serverNow()>=MIN_LEAD_REAL,gate=engineGate();let accepted=null,reason=scan.signalRejectedReason||null;

  // Uma operação por vez. Se houve LOSS direto e G1 está ligado, o próximo passo só pode ser o G1 da mesma operação.
  if(nexusOperation?.status==='WAIT_G1'){
    const o=findOpp(scan,nexusOperation.asset,nexusOperation.direction),score=nexusOperation.isOtc?95:90,edge=nexusOperation.isOtc?28:22;
    if(timely&&o&&marketOpportunityEligible(o,score,edge))accepted=startG1Operation(scan,o);
    else if(timely){const at=Number(nexusOperation.direct?.expiryAt)||serverNow();finalizeOperation('LOSS',at,'g1_confirmation_failed');updateBreaker();reason='g1_confirmation_failed';}
    scan.signalAccepted=Boolean(accepted);scan.signalRejectedReason=reason;scan.best=o||null;scansByTf[scan.timeframe]=scan;renderScanner(scan);setMode(true,'Fonte de dados conectada • feed M1 em tempo real.');return;
  }

  if(operationBusy()){
    scan.signalAccepted=false;scan.signalRejectedReason='active_operation';scan.best=currentStageSignal();scansByTf[scan.timeframe]=scan;renderScanner(scan);setMode(true,'Fonte de dados conectada • feed M1 em tempo real.');return;
  }

  const cooldown=directCooldownActive();
  if(timely&&gate.ok&&!cooldown){const best=[...scan.opportunities].sort(opportunitySort).find(o=>marketOpportunityEligible(o,MIN_SCORE_REAL,MIN_EDGE_REAL));if(best)accepted=startDirectOperation(scan,best);}
  if(!timely)reason=scan.signalRejectedReason||'insufficient_lead_time';else if(!gate.ok)reason=gate.reason;else if(!accepted&&cooldown)reason='signal_cooldown';else if(!accepted)reason='no_market_opportunity';
  scan.signalAccepted=Boolean(accepted);scan.signalRejectedReason=reason;scan.best=[...scan.opportunities].sort(opportunitySort).find(o=>marketOpportunityEligible(o,MIN_SCORE_REAL,MIN_EDGE_REAL))||null;scansByTf[scan.timeframe]=scan;renderScanner(scan);setMode(true,'Fonte de dados conectada • feed M1 em tempo real.');
}
function parseRelayEnvelope(message){
  let envelope;try{envelope=typeof message==='string'?JSON.parse(message):message;}catch(e){return;}
  const raw=envelope?.payload||envelope;
  if(!raw||!['NB41','NB42','NB43','NB44'].includes(raw.n))return;
  syncServerClock(Number(envelope.serverTime)||Date.now());
  const scan=compactToScan(raw,{receivedAt:Number(envelope.receivedAt)||Date.now(),postedAt:Number(envelope.serverTime)||Date.now()});
  processRealScan(scan);
}
function normalizeRelayBase(url){return String(url||'').trim().replace(/\/+$/,'');}
function stopRelayPolling(){if(relayPollTimer){clearInterval(relayPollTimer);relayPollTimer=null;}relayBusy=false;}
async function pollRelay(){
  if(relayBusy||intentionalDemo)return;
  const base=normalizeRelayBase($('relayEndpoint')?.value||'');
  const key=String($('relayClientKey')?.value||'').trim();
  if(!/^https:\/\//i.test(base)||!key)return;
  relayBusy=true;
  try{
    const u=`${base}/poll?key=${encodeURIComponent(key)}&after=${encodeURIComponent(relayLastId)}`;
    const r=await fetch(u,{cache:'no-store'});
    if(!r.ok)throw new Error(`HTTP ${r.status}`);
    const data=await r.json();
    if(Number.isFinite(Number(data.serverTime)))syncServerClock(Number(data.serverTime));
    const events=Array.isArray(data.events)?data.events:[];
    for(const ev of events){
      if(Number(ev.id)>relayLastId){relayLastId=Number(ev.id);localStorage.setItem('nexusRelayLastId',String(relayLastId));}
      parseRelayEnvelope(ev);
    }
    lastServerEventAt=Date.now();
    $('relayStatus').textContent=events.length?'CONECTADO • dados recebidos':'CONECTADO • aguardando sinal';
    setMode(true,'Ponte NEXUS conectada • funcionamento silencioso.');
  }catch(e){
    $('relayStatus').textContent='OFFLINE • tentando novamente';
    setDisconnected('Ponte NEXUS temporariamente offline. Nenhum sinal demo será misturado.');
  }finally{relayBusy=false;}
}
function connectRelay(isRetry=false){
  const base=normalizeRelayBase($('relayEndpoint')?.value||'');
  const key=String($('relayClientKey')?.value||'').trim();
  if(!/^https:\/\//i.test(base)||!key){if(!isRetry)toast('Configure a Ponte NEXUS e a chave do aparelho.');return;}
  intentionalDemo=false;
  localStorage.setItem('nexusRelayEndpoint',base);
  localStorage.setItem('nexusRelayClientKey',key);
  $('relayStatus').textContent=isRetry?'RECONECTANDO…':'CONECTANDO…';
  stopRelayPolling();
  pollRelay();
  relayPollTimer=setInterval(pollRelay,1800);
}
function initRelay(){
  const saved=localStorage.getItem('nexusRelayEndpoint')||'';
  const savedKey=localStorage.getItem('nexusRelayClientKey')||'';
  if($('relayEndpoint'))$('relayEndpoint').value=saved;
  if($('relayClientKey'))$('relayClientKey').value=savedKey;
  if(/^https:\/\//i.test(saved)&&savedKey){
    setDisconnected('Conectando à Ponte NEXUS…');
    setTimeout(()=>connectRelay(true),250);
  }
}
function setMode(real,msg){
  demoMode=!real;
  const p=$('modePill'),ap=$('analyticsMode');
  [p,ap].forEach(el=>{el.classList.toggle('live',real);el.classList.toggle('demo',!real);el.querySelector('span').textContent=real?'AO VIVO':'DEMO';});
  $('connectionMsg').textContent=msg||(real?'Fonte de dados conectada em modo somente leitura.':'Modo demonstração ativo.');
  $('feedLabel').textContent=real?'TEMPO REAL':'DEMO LOCAL';$('feedLabel').className=real?'feed-live':'feed-off';
  $('feedHealth').textContent=real?'ONLINE':'DEMO';$('feedHealth').className=real?'feed-live':'feed-off';
  $('accuracyLabel').textContent=real?'Precisão registrada':'Precisão demo';$('accuracySource').textContent=real?'Resultados registrados':'Simulação local';
  $('chartLabel').textContent=real?'PREÇO • TEMPO REAL':'PREÇO • DEMO';$('clearHistory').textContent=real?'Limpar dia':'Limpar demo';$('clearHistory').disabled=false;
  $('scoreDescription').textContent=real?'Média dos sinais reais concluídos.':'Média dos sinais simulados concluídos.';
  if(real){
    clearInterval(demoScanTimer);
    if(operationBusy()||activeSignal)rebuildRealChart();
    else paintIdleCard();
  }else{
    seedChart();
    startDemoScanner();
  }
  renderHistory();
}
function setDisconnected(msg='Ponte NEXUS desconectada.'){
  demoMode=false;clearInterval(demoScanTimer);if(!activeSignal){entryPulseDone=false;}
  const p=$('modePill'),ap=$('analyticsMode');[p,ap].forEach(el=>{el.classList.remove('live','demo');el.querySelector('span').textContent='OFFLINE';});
  $('connectionMsg').textContent=msg;$('feedLabel').textContent='IQ OFFLINE';$('feedLabel').className='feed-off';$('feedHealth').textContent='OFFLINE';$('feedHealth').className='feed-off';
  if(!operationBusy()){$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();resetSignalVisual();}
  $('lastEvent').textContent='Sem dados reais';renderHistory();
}
function recoveryEnabled(){return selectedRecovery!=='NONE';}
function mg1Enabled(){return recoveryEnabled();}
function setStrategyTf(tf,showToast=false){
  let next=String(tf||'M1').toUpperCase();
  if(!['M1','M5'].includes(next))return;
  if(next===selectedTimeframe)return;
  saveHistoryViewCache();
  selectedTimeframe=next;
  localStorage.setItem('nexusStrategyTf',next);
  paintMarketMode();
  qsa('[data-strategy-tf]').forEach(b=>b.classList.toggle('selected',b.dataset.strategyTf===next));
  refreshStrategyLabels();
  syncCloudStrategy();
  switchHistoryViewInstant();
  if(lastCloudRawSnapshot){
    try{
      cacheCloudTimeframes(lastCloudRawSnapshot);
      renderSelectedCloudTimeframe();
    }catch(e){}
  }else{
    resetLiveVisualForTimeframe(next);
    paintIdleCard();
  }
  if(showToast)toast(`Timeframe ${next} selecionado`);
}
function setPriceActionMarket(mode,showToast=false){
  const next=String(mode||'REGULAR').toUpperCase();
  if(!['REGULAR','OTC'].includes(next)||next===priceActionMarket())return;
  saveHistoryViewCache();localStorage.setItem('nexusPriceActionMarket',next);
  // H1 Reteste: o mercado selecionado no Radar também define o escopo do Histórico.
  // Isso evita manter linhas/placar OTC ao alternar para Mercado (e vice-versa).
  historyMarketFilter=next;
  qsa('[data-history-market]').forEach(b=>b.classList.toggle('selected',String(b.dataset.historyMarket||'ALL').toUpperCase()===next));
  qsa('[data-pa-market]').forEach(b=>b.classList.toggle('selected',b.dataset.paMarket===next));
  latestScan=null;lastCloudRawSnapshot=null;cloudLiveByTf.M1={operation:null,radar:null,chart:null};cloudLiveByTf.M5={operation:null,radar:null,chart:null};scansByTf={};
  nexusOperation=null;activeSignal=null;lastCloudSignalPaintKey='';
  resetLiveVisualForTimeframe(selectedTimeframe);paintIdleCard();
  syncCloudStrategy();switchHistoryViewInstant();
  if(showToast)toast('H1 Reteste • '+(next==='OTC'?'OTC':'Mercado'));
}
function setRecoveryMode(mode,showToast=false){
  const next=marketMode()==='PRICE_ACTION'?'NONE':String(mode||'NONE').toUpperCase();
  if(!['NONE','G1'].includes(next))return;
  saveHistoryViewCache();
  selectedRecovery=next;
  localStorage.setItem('nexusRecoveryMode',next);
  localStorage.setItem('nexusMG1',next==='NONE'?'0':'1');
  qsa('[data-recovery]').forEach(b=>b.classList.toggle('selected',b.dataset.recovery===next));
  refreshStrategyLabels();
  syncCloudStrategy();
  switchHistoryViewInstant();
  if(lastCloudRawSnapshot){
    try{applyCloudLiveView(lastCloudRawSnapshot);}catch(e){}
  }
  if(showToast)toast(next==='NONE'?'Sem Gale ativado':`${next} ativado`);
}
function syncCloudStrategy(){
  try{
    if(window.NexusAndroid&&typeof NexusAndroid.setCloudStrategyMode==='function'){
      const recoveryArg=marketMode()==='PRICE_ACTION'?priceActionMarket():selectedRecovery;
      return NexusAndroid.setCloudStrategyMode(marketMode(),selectedTimeframe,recoveryArg);
    }else if(window.NexusAndroid&&typeof NexusAndroid.setCloudStrategy==='function'){
      return NexusAndroid.setCloudStrategy(otcEnabled(),selectedTimeframe,selectedRecovery);
    }else if(window.NexusAndroid&&typeof NexusAndroid.setCloudConfig==='function'){
      return NexusAndroid.setCloudConfig(otcEnabled(),selectedRecovery!=='NONE');
    }
  }catch(e){}
  return null;
}
qsa('[data-strategy-tf]').forEach(b=>b.onclick=()=>setStrategyTf(b.dataset.strategyTf,true));
qsa('[data-recovery]').forEach(b=>b.onclick=()=>setRecoveryMode(b.dataset.recovery,true));
if(String(localStorage.getItem('nexusMarketMode')||'').toUpperCase()==='BOTH'){
  localStorage.setItem('nexusMarketMode','REGULAR');
  localStorage.setItem('nexusOTC','0');
}
if(marketMode()==='PRICE_ACTION'){
  selectedRecovery='NONE';
  localStorage.setItem('nexusRecoveryMode','NONE');localStorage.setItem('nexusMG1','0');
}
paintMarketMode();
paintSignalSource();
qsa('[data-market-mode]').forEach(b=>b.onclick=()=>{
  const mode=String(b.dataset.marketMode||'REGULAR').toUpperCase();
  if(!['REGULAR','OTC'].includes(mode)||mode===marketMode())return;
  saveHistoryViewCache();
  localStorage.setItem('nexusMarketMode',mode);
  localStorage.setItem('nexusOTC',mode==='OTC'?'1':'0');
  latestScan=null;lastCloudRawSnapshot=null;
  cloudLiveByTf.M1={operation:null,radar:null,chart:null};
  cloudLiveByTf.M5={operation:null,radar:null,chart:null};
  scansByTf={};nexusOperation=null;activeSignal=null;
  resetLiveVisualForTimeframe(selectedTimeframe);paintIdleCard();refreshStrategyLabels();
  qsa('[data-strategy-tf]').forEach(x=>x.classList.toggle('selected',x.dataset.strategyTf===selectedTimeframe));
  qsa('[data-recovery]').forEach(x=>x.classList.toggle('selected',x.dataset.recovery===selectedRecovery));
  paintMarketMode();
  historyMarketFilter='ALL';
  qsa('[data-history-market]').forEach(x=>x.classList.toggle('selected',String(x.dataset.historyMarket||'ALL').toUpperCase()==='ALL'));
  cloudHistoryStats=null;cloudStatsMatrix=null;cloudStatsScope=null;
  syncCloudStrategy();switchHistoryViewInstant();
  toast(mode==='REGULAR'?'Somente mercado aberto':'Somente OTC');
});
$('notifToggle').checked=localStorage.getItem('nexusNotif')!=='0';
function syncPushPreference(showToast=false){
  const enabled=$('notifToggle').checked;
  localStorage.setItem('nexusNotif',enabled?'1':'0');
  try{
    if(window.NexusAndroid&&typeof NexusAndroid.setPushEnabled==='function')NexusAndroid.setPushEnabled(enabled,showToast);
  }catch(e){}
  if(showToast)toast(enabled?'Notificações ativadas':'Notificações desativadas');
}
$('notifToggle').onchange=()=>syncPushPreference(true);
// Sincroniza a preferência salva também após atualização/reabertura da Web/PWA.
syncPushPreference(false);
setStrategyTf(selectedTimeframe,false);
setRecoveryMode(selectedRecovery,false);
syncCloudStrategy();
pendingMg1=null;localStorage.removeItem('nexusPendingMG1');
$('connectRelayBtn').onclick=()=>connectRelay(false);
$('demoBtn').onclick=()=>{intentionalDemo=true;stopRelayPolling();setMode(false);toast('Modo demonstração ativado');};
$('bellBtn').onclick=()=>{if(window.NexusNoticeCenter)window.NexusNoticeCenter.open();};

function randomOpportunity(a){const r=Math.random(),dir=r<.44?'CALL':r<.88?'PUT':'WAIT',conf=dir==='WAIT'?Math.floor(48+Math.random()*22):Math.floor(66+Math.random()*31),edge=Math.floor(5+Math.random()*28);return{asset:a.name,timeframe:selectedTimeframe,direction:dir,confidence:conf,edge,price:a.price,rsi:40+Math.random()*25,trend:dir==='CALL'?'Alta':dir==='PUT'?'Baixa':'Lateral',momentum:conf>=90?'Muito forte':conf>=82?'Forte':'Moderado',confirm:conf>=90?'6/7':conf>=82?'5/7':'4/7',volatilityOk:Math.random()>.08};}
function runDemoScan(manual=false){
  if(!demoMode)return;const opportunities=assets.slice(0,8).map(randomOpportunity).sort(opportunitySort),now=Date.now(),duration=tfMs(selectedTimeframe);let entryAt=Math.ceil((now+8000)/duration)*duration;if(entryAt-now<8000)entryAt+=duration;const best=opportunities.find(o=>opportunityEligible(o))||null,eligible=Boolean(best);
  const scan={event:'scan',scannerId:'DEMO-AUTO',timeframe:selectedTimeframe,generatedAt:now,entryAt,deadlineAt:entryAt-3500,expiryBars:1,monitored:opportunities.length,opportunities,best,signalAccepted:eligible,minLeadMs:3500,serverTime:now};renderScanner(scan);if(!activeSignal){$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();}
  if(!activeSignal&&demoMgPending&&mg1Enabled()){const mg=opportunities.find(o=>o.asset===demoMgPending.asset&&o.direction===demoMgPending.direction);demoMgPending=null;if(mg&&mg.confidence>=82&&mg.edge>=15&&mg.volatilityOk){const s={event:'signal',id:`DEMO-MG1-${mg.asset.replace('/','')}-${entryAt}`,asset:mg.asset,timeframe:selectedTimeframe,direction:mg.direction,confidence:mg.confidence,edge:mg.edge,price:mg.price,expiresIn:tfSeconds(selectedTimeframe),expiryBars:1,generatedAt:now,timestamp:now,entryAt,deadlineAt:entryAt-3500,expiryAt:entryAt+duration,trend:mg.trend,momentum:mg.momentum,rsi:mg.rsi,confirm:mg.confirm,stage:'MG1'};applySignal(s,{record:true,real:false});setTimeout(()=>resolveDemo(s.id),Math.max(5000,s.expiryAt-Date.now()+800));}else toast('MG1 cancelado • nova confirmação insuficiente');}
  if(eligible&&!activeSignal&&best){const s={event:'signal',id:`DEMO-${best.asset.replace('/','')}-${entryAt}`,asset:best.asset,timeframe:selectedTimeframe,direction:best.direction,confidence:best.confidence,edge:best.edge,price:best.price,expiresIn:tfSeconds(selectedTimeframe),expiryBars:1,generatedAt:now,timestamp:now,entryAt,deadlineAt:entryAt-3500,expiryAt:entryAt+duration,trend:best.trend,momentum:best.momentum,rsi:best.rsi,confirm:best.confirm,stage:'DIRECT'};applySignal(s,{record:true,real:false});setTimeout(()=>resolveDemo(s.id),Math.max(5000,s.expiryAt-Date.now()+800));}
  if(manual)toast(best?`8 pares • ${best.asset} ${best.direction} ${best.confidence}/100`:'8 pares • nenhuma entrada validada');
}
function resolveDemo(id){const h=getDemoHistory(),i=h.findIndex(x=>x.id===id);if(i<0||h[i].result!=='PENDING')return;h[i].result=Math.random()<.70?'WIN':'LOSS';h[i].resultTimestamp=Date.now();if(h[i].result==='LOSS'&&h[i].stage!=='MG1'&&mg1Enabled())demoMgPending={asset:h[i].asset,direction:h[i].direction,timeframe:h[i].timeframe,parentId:h[i].id};saveDemoHistory(h);if(activeSignal?.id===id){activeSignal=null;entryPulseDone=false;if(latestScan)renderScanner(latestScan);}renderHistory();}
function startDemoScanner(){clearInterval(demoScanTimer);runDemoScan(false);demoScanTimer=setInterval(()=>runDemoScan(false),15000);}
$('scanBtn').onclick=()=>demoMode?runDemoScan(true):toast('Scanner automático: não é necessário analisar manualmente.');

function nexusBotFrameWindow(){return $('nexusBotFrame')?.contentWindow||null}
function setBinaryNavMode(botMode){
  const binary=$('binaryNavSet'),bot=$('botNavSet');
  if(binary)binary.hidden=!!botMode;
  if(bot)bot.hidden=!botMode;
}
function sendBotNavigation(target){
  const w=nexusBotFrameWindow();if(!w)return;
  w.postMessage({type:'NEXUS_BOT_NAV',target:target},'*');
}
qsa('#binaryNavSet .nav-item').forEach(b=>b.onclick=()=>{
  const target=b.dataset.view;
  qsa('#binaryNavSet .nav-item').forEach(x=>x.classList.toggle('active',x===b));
  qsa('.view').forEach(v=>v.classList.toggle('active',v.id===target));
  const inBot=target==='nexusBot';setBinaryNavMode(inBot);
  if(inBot)sendBotNavigation('refresh');
  // Ao abrir Histórico, restaura imediatamente a visão mais recente mantida
  // pelo sincronizador de background; a rede só é consultada se o cache venceu.
  if(target==='history')switchHistoryViewInstant(true);
  window.scrollTo({top:0,behavior:'auto'});
  if(target==='home')requestAnimationFrame(()=>drawChart());
});
qsa('#botNavSet .nav-item').forEach(b=>b.onclick=()=>{
  const target=b.dataset.botNav;
  if(target==='back'){
    setBinaryNavMode(false);
    qsa('.view').forEach(v=>v.classList.toggle('active',v.id==='home'));
    qsa('#binaryNavSet .nav-item').forEach(x=>x.classList.toggle('active',x.dataset.view==='home'));
    requestAnimationFrame(()=>drawChart());return;
  }
  qsa('#botNavSet .nav-item').forEach(x=>x.classList.toggle('active',x===b));
  sendBotNavigation(target);
});
qsa('[data-history-market]').forEach(b=>b.onclick=()=>{saveHistoryViewCache();historyMarketFilter=b.dataset.historyMarket||'ALL';qsa('[data-history-market]').forEach(x=>x.classList.toggle('selected',x===b));switchHistoryViewInstant();});
if($('historyDate'))$('historyDate').onchange=()=>selectHistoryDate($('historyDate').value,true);
syncHistoryDateUi();

renderAssets();
setTimeframe(selectedTimeframe,true);
resetSignalVisual();
migrateV60History();
renderHistory();
points=[];
drawChart();
updatePriceChange();
if(!CLOUD_SOURCE_OF_TRUTH)restoreActiveOperation();
demoMode=false;
clearInterval(demoScanTimer);
cloudSetOnline(false,false);
paintCloudDisconnected('Conectando ao NEXUS Cloud…');

/* =========================================================
   NEXUS v6.3 • NEXUS CLOUD CLIENT
   M1/M5 = selectable signal timeframe | recovery = NONE/G1/G2
   ========================================================= */
const IQ_ASSETS_REGULAR=['EUR/USD','GBP/USD','USD/JPY','AUD/USD','USD/CAD','EUR/JPY','GBP/JPY','NZD/USD'];
const IQ_ASSETS_OTC=['EUR/USD-OTC','GBP/USD-OTC','USD/JPY-OTC','EUR/JPY-OTC','GBP/JPY-OTC','NZD/USD-OTC'];
const IQ_ASSETS=[...IQ_ASSETS_REGULAR,...IQ_ASSETS_OTC];
const iqCandles=Object.fromEntries(IQ_ASSETS.map(a=>[a,[]]));
iqMarketMeta=Object.fromEntries(IQ_ASSETS.map(a=>[a,{open:false,payout:null,isOtc:a.endsWith('-OTC'),updatedAt:0}]));
let iqHistReady=new Set();
let iqLastScanBoundary=0;
let iqScanDebounce=null;
let iqLastCandleAt=0;

function num(v){const n=Number(v);return Number.isFinite(n)?n:null;}
function uniqCandles(rows){
  const m=new Map();
  for(const c of rows||[]){const f=num(c.from);if(f!==null)m.set(f,{...c,from:f,to:num(c.to)||f+300000,open:num(c.open),close:num(c.close),high:num(c.high),low:num(c.low),volume:num(c.volume)||0});}
  return [...m.values()].sort((a,b)=>a.from-b.from).slice(-320);
}
function iqUpsert(asset,c){
  if(!iqCandles[asset])return;
  iqCandles[asset]=uniqCandles([...iqCandles[asset],c]);
  const a=assets.find(x=>x.name===asset);if(a&&Number.isFinite(Number(c.close)))a.price=Number(c.close);
}
function closes(rows){return rows.map(x=>Number(x.close)).filter(Number.isFinite);}
function emaLast(vals,len){
  if(!vals||vals.length<len)return null;const k=2/(len+1);let e=vals.slice(0,len).reduce((a,b)=>a+b,0)/len;for(let i=len;i<vals.length;i++)e=vals[i]*k+e*(1-k);return e;
}
function emaSeries(vals,len){
  if(vals.length<len)return[];const k=2/(len+1),out=Array(vals.length).fill(null);let e=vals.slice(0,len).reduce((a,b)=>a+b,0)/len;out[len-1]=e;for(let i=len;i<vals.length;i++){e=vals[i]*k+e*(1-k);out[i]=e;}return out;
}
function rsiLast(vals,len=14){
  if(vals.length<len+1)return null;let gain=0,loss=0;for(let i=vals.length-len;i<vals.length;i++){const d=vals[i]-vals[i-1];if(d>0)gain+=d;else loss-=d;}if(loss===0)return 100;const rs=(gain/len)/(loss/len);return 100-(100/(1+rs));
}
function atrSeries(rows,len=14){
  if(rows.length<len+1)return[];const tr=[];for(let i=1;i<rows.length;i++){const h=Number(rows[i].high),l=Number(rows[i].low),pc=Number(rows[i-1].close);tr.push(Math.max(h-l,Math.abs(h-pc),Math.abs(l-pc)));}
  const out=[];for(let i=0;i<tr.length;i++){if(i+1<len)out.push(null);else out.push(tr.slice(i-len+1,i+1).reduce((a,b)=>a+b,0)/len);}return out;
}
function macdHistLast(vals){
  if(vals.length<40)return null;const e12=emaSeries(vals,12),e26=emaSeries(vals,26),macd=vals.map((_,i)=>e12[i]!==null&&e26[i]!==null?e12[i]-e26[i]:null);const clean=macd.filter(v=>v!==null);if(clean.length<10)return null;const sig=emaSeries(clean,9);return clean.at(-1)-sig.at(-1);
}
function aggregateM15(rows){
  const buckets=new Map();
  for(const c of rows){const key=Math.floor(Number(c.from)/900000)*900000;let b=buckets.get(key);if(!b){b={from:key,to:key+900000,open:Number(c.open),high:Number(c.high),low:Number(c.low),close:Number(c.close),volume:Number(c.volume)||0,count:0};buckets.set(key,b);}else{b.high=Math.max(b.high,Number(c.high));b.low=Math.min(b.low,Number(c.low));b.close=Number(c.close);b.volume+=(Number(c.volume)||0);}b.count++;}
  return [...buckets.values()].filter(x=>x.count===3).sort((a,b)=>a.from-b.from).slice(-110);
}
function candleForEntry(rows,entryAt){
  return rows.find(c=>Math.abs(Number(c.from)-entryAt)<=1800)||rows.find(c=>Number(c.from)<=entryAt&&Number(c.to)>entryAt)||null;
}
function candleForExpiry(rows,expiryAt){
  return rows.find(c=>Math.abs(Number(c.to)-expiryAt)<=1800)||rows.find(c=>Number(c.from)<expiryAt&&Number(c.to)>=expiryAt)||null;
}
function resolvePendingFromHistory(){return resolveCurrentOperationFromHistory()?1:0;}

function scoreIqAsset(asset,boundary){
  const all=iqCandles[asset]||[];
  const rows=all.filter(c=>Number(c.to)<=boundary).slice(-260);
  if(rows.length<80)return null;
  const cs=closes(rows),last=rows.at(-1),prev=rows.at(-2);
  const e9=emaLast(cs,9),e21=emaLast(cs,21),e50=emaLast(cs,50),e200=emaLast(cs,200);
  const rsi=rsiLast(cs,14),mh=macdHistLast(cs),atrs=atrSeries(rows,14),atr=atrs.at(-1);
  const recentAtr=atrs.filter(Number.isFinite).slice(-30),atrAvg=recentAtr.length?recentAtr.reduce((a,b)=>a+b,0)/recentAtr.length:null;
  const volOk=atr!==null&&atrAvg!==null?atr>=atrAvg*.62:true;
  const bodyRange=Math.max(Number(last.high)-Number(last.low),1e-10),body=Math.abs(Number(last.close)-Number(last.open))/bodyRange;
  const m15=aggregateM15(rows),m15c=closes(m15),m15e9=emaLast(m15c,9),m15e21=emaLast(m15c,21),m15rsi=rsiLast(m15c,14);
  const m15Up=m15e9!==null&&m15e21!==null&&m15e9>m15e21&&(m15rsi===null||m15rsi>=50);
  const m15Dn=m15e9!==null&&m15e21!==null&&m15e9<m15e21&&(m15rsi===null||m15rsi<=50);
  let call=0,put=0;
  call+=e9>e21?18:0; put+=e9<e21?18:0;
  call+=Number(last.close)>e50?13:0; put+=Number(last.close)<e50?13:0;
  call+=e200!==null&&Number(last.close)>e200?9:0; put+=e200!==null&&Number(last.close)<e200?9:0;
  call+=rsi!==null&&rsi>=52&&rsi<=70?13:0; put+=rsi!==null&&rsi>=30&&rsi<=48?13:0;
  call+=mh!==null&&mh>0?12:0; put+=mh!==null&&mh<0?12:0;
  call+=Number(last.close)>Number(last.open)&&body>=.34?8:0; put+=Number(last.close)<Number(last.open)&&body>=.34?8:0;
  call+=Number(last.close)>Number(prev.high)?8:0; put+=Number(last.close)<Number(prev.low)?8:0;
  call+=m15Up?19:0; put+=m15Dn?19:0;
  const direction=call>put?'CALL':put>call?'PUT':'WAIT',confidence=Math.max(call,put),edge=Math.abs(call-put);
  const confirmOk=direction==='CALL'?m15Up:direction==='PUT'?m15Dn:false;
  const regimeOk=atr?Math.abs(e9-e21)>=atr*.12:false;
  const meta=iqMarketMeta[asset]||{open:false,payout:null,isOtc:asset.endsWith('-OTC')};
  const fresh=Number(last.to)>0&&boundary-Number(last.to)<=300000;
  const otcVolOk=meta.isOtc?(atr!==null&&atrAvg!==null?atr>=atrAvg*.72:volOk):volOk;
  return {asset,timeframe:'M5',direction,confidence,edge,price:Number(last.close),prevPrice:Number(prev.close),rsi:rsi??0,volatilityOk:otcVolOk,regimeOk:regimeOk&&confirmOk,dataFresh:fresh,open:meta.open===true,payout:Number.isFinite(Number(meta.payout))?Number(meta.payout):null,isOtc:Boolean(meta.isOtc),marketMeta:true,trend:direction==='CALL'?'Alta':direction==='PUT'?'Baixa':'Lateral',momentum:confidence>=90?'Muito forte':confidence>=84?'Forte':'Moderado',confirm:confirmOk?'M15 OK':'M15 contra'};
}
function eligibleMarketAssets(){
  return IQ_ASSETS.filter(asset=>{
    const m=iqMarketMeta[asset];if(!m||m.open!==true||Number(m.payout)<MIN_PAYOUT)return false;
    if(m.isOtc&&!otcEnabled())return false;
    return true;
  });
}
function scanIqBoundary(boundary){
  if(CLOUD_SOURCE_OF_TRUTH)return;
  if(!iqLive||!Number.isFinite(boundary)||boundary<=iqLastScanBoundary)return;

  const now=serverNow();
  const currentBoundary=Math.floor(now/300000)*300000;
  // O candle usado para a próxima entrada precisa pertencer à janela M5 atual.
  // Dados antigos ou horários futuros não podem aparecer como "próxima entrada".
  if(boundary<currentBoundary-300000 || boundary>currentBoundary+300000){
    $('lastEvent').textContent='Aguardando candle atual';
    return;
  }

  iqLastScanBoundary=boundary;
  resolvePendingFromHistory();
  const marketAssets=eligibleMarketAssets();
  const opportunities=marketAssets.map(a=>scoreIqAsset(a,boundary)).filter(Boolean);
  const entryAt=boundary+300000;
  const scan={event:'scan',scannerId:'IQOPTION-v6.4.12',timeframe:'M5',generatedAt:boundary,entryAt,deadlineAt:entryAt-MIN_LEAD_REAL,expiryBars:1,monitored:opportunities.length,opportunities,minScore:MIN_SCORE_REAL,minEdge:MIN_EDGE_REAL,receivedAt:Date.now(),signalRejectedReason:opportunities.length?null:'no_market_opportunity'};
  processRealScan(scan);
  if(!opportunities.length&&!activeSignal){$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();}
  $('lastEvent').textContent='Candle M1 recebido';
}
function scheduleIqScan(boundary){
  if(CLOUD_SOURCE_OF_TRUTH)return;
  clearTimeout(iqScanDebounce);
  iqScanDebounce=setTimeout(()=>scanIqBoundary(boundary),850);
}
function setIqStatus(state,msg,savedSession=false){
  if($('iqStatus'))$('iqStatus').textContent=msg||state;
  if(state==='LIVE'){
    iqLive=true;intentionalDemo=true;stopRelayPolling();clearInterval(demoScanTimer);setMode(true,'Fonte de dados conectada • reconexão automática ativa.');
    $('clockSkew').textContent='M1 AO VIVO';if(!operationBusy()){$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();}
    if($('connectionMsg'))$('connectionMsg').textContent='Sessão protegida • reconexão automática ativa.';
  }else if(['CONNECTING','SOCKET','RESTORING','RECONNECTING'].includes(state)){
    iqLive=false;intentionalDemo=true;clearInterval(demoScanTimer);
    const p=$('modePill'),ap=$('analyticsMode');
    [p,ap].forEach(el=>{el.classList.remove('live','demo');el.querySelector('span').textContent='RECONECTANDO';});
    $('feedHealth').textContent='RECONECTANDO';$('feedHealth').className='feed-off';
    $('feedLabel').textContent='TEMPO REAL';$('feedLabel').className='feed-off';
    if(!activeSignal){$('scannerTitle').textContent='SCANNER ATIVO';$('scannerSubtitle').textContent=originalSignalSummary();}
    if($('connectionMsg'))$('connectionMsg').textContent=savedSession?'Sessão protegida • reconexão automática.':'Autenticação somente neste acesso.';
  }else if(state==='PAUSED'){
    iqLive=false;if($('connectionMsg'))$('connectionMsg').textContent=savedSession?'Sessão segura salva no aparelho.':'Fonte de dados desconectada.';
  }else if(['ERROR','OFFLINE','AUTH_REQUIRED','NO_SESSION'].includes(state)){
    iqLive=false;if(!demoMode)setDisconnected(msg||'Fonte de dados desconectada.');
    if($('connectionMsg'))$('connectionMsg').textContent=savedSession?'Sessão protegida no aparelho.':'Somente leitura • conecte uma vez para salvar a sessão.';
  }
}
window.NexusIQ={
  onStatus(payload){
    if(CLOUD_SOURCE_OF_TRUTH)return;
    try{setIqStatus(String(payload.state||''),String(payload.message||''),Boolean(payload.savedSession));}catch(e){}
  },
  onMarketMeta(payload){
    if(CLOUD_SOURCE_OF_TRUTH)return;
    try{
      const rows=Array.isArray(payload)?payload:[payload];
      for(const m of rows){
        const asset=String(m?.asset||'');if(!iqMarketMeta[asset])continue;
        const prev=iqMarketMeta[asset];
        iqMarketMeta[asset]={...prev,...m,open:m.open===undefined?prev.open:Boolean(m.open),payout:m.payout===undefined?prev.payout:Number(m.payout),isOtc:m.isOtc===undefined?prev.isOtc:Boolean(m.isOtc),updatedAt:Date.now()};
        ensureAsset(asset,assets.find(x=>x.name===asset)?.price);
      }
      if(cardHasActiveMarket())refreshAssetHeader();
      else paintIdleCard();
      const invalidated=validateActiveMarketState();
      if(!invalidated&&!operationBusy()&&latestScan)renderScanner(latestScan);
      if(!operationBusy()&&otcEnabled())setTimeout(()=>rescanMarketNow(),180);
    }catch(e){}
  },
  onHistory(payload){
    if(CLOUD_SOURCE_OF_TRUTH)return;
    try{
      const asset=String(payload.asset||'');if(!iqCandles[asset])return;
      const rows=uniqCandles(payload.candles||[]);iqCandles[asset]=rows;iqHistReady.add(asset);
      const aIndex=ensureAsset(asset,rows.at(-1)?.close),a=assets[aIndex],last=rows.at(-1);
      if(a&&last&&Number.isFinite(Number(last.close)))a.price=Number(last.close);
      if(asset===currentAsset().name && cardHasActiveMarket()){
        chartCandles=rows.slice(-44);points=chartCandles.map(x=>Number(x.close)).filter(Number.isFinite);
        if(points.length===1)points.push(points[0]);
        refreshAssetHeader();drawChart();updatePriceChange();
      }else if(!cardHasActiveMarket()){
        paintIdleCard();
      }
      resolveCurrentOperationFromHistory();
      validateActiveMarketState();
      if($('iqStatus'))$('iqStatus').textContent=`CARREGANDO • ${iqHistReady.size}/${IQ_ASSETS.length}`;
      if(iqHistReady.size===IQ_ASSETS.length&&iqLive)$('iqStatus').textContent='CONECTADA';
    }catch(e){}
  },
  onCandle(c){
    if(CLOUD_SOURCE_OF_TRUTH)return;
    try{
      const asset=String(c.asset||'');if(!iqCandles[asset])return;const before=iqCandles[asset].at(-1)?.from||0;iqUpsert(asset,c);iqLastCandleAt=Date.now();lastServerEventAt=Date.now();
      const a=assets.find(x=>x.name===asset);
      if(a&&asset===currentAsset().name&&cardHasActiveMarket()){
        $('priceText').textContent=fmtPrice(a.price,a.name);
        chartCandles=(iqCandles[asset]||[]).slice(-44);points=chartCandles.map(x=>Number(x.close)).filter(Number.isFinite);drawChart();updatePriceChange();
      }else if(!cardHasActiveMarket()){
        paintIdleCard();
      }
      resolveCurrentOperationFromHistory();
      validateActiveMarketState();
      const after=Number(c.from)||0;if(after>before&&after%300000===0)scheduleIqScan(after);
    }catch(e){}
  }
};

function connectIqOption(){
  const email=String($('iqEmail')?.value||'').trim(),password=String($('iqPassword')?.value||'');
  if(!email||!password){toast('Informe os dados de acesso.');return;}
  if(!window.NexusAndroid||typeof NexusAndroid.connectIqOption!=='function'){toast('Conexão disponível somente no aplicativo.');return;}
  localStorage.setItem('nexusIqEmail',email); // password intentionally NOT stored
  $('iqPassword').value='';
  $('iqStatus').textContent='CONECTANDO…';
  NexusAndroid.connectIqOption(email,password);
}
function forgetIqOptionSession(){
  try{if(window.NexusAndroid&&typeof NexusAndroid.forgetIqOptionSession==='function')NexusAndroid.forgetIqOptionSession();}catch(e){}
  iqLive=false;iqHistReady.clear();localStorage.removeItem('nexusIqEmail');if($('iqEmail'))$('iqEmail').value='';if($('iqPassword'))$('iqPassword').value='';
  setDisconnected('Sessão removida.');if($('iqStatus'))$('iqStatus').textContent='NÃO CONECTADA';
  toast('Sessão removida');
}
if($('iqEmail'))$('iqEmail').value=localStorage.getItem('nexusIqEmail')||'';
if($('connectIqBtn'))$('connectIqBtn').onclick=connectIqOption;
if($('disconnectIqBtn'))$('disconnectIqBtn').onclick=forgetIqOptionSession;
setTimeframe(selectedTimeframe,true);


/* =========================================================
   NEXUS CLOUD v1.1
   O servidor é a única fonte de sinais/resultados/histórico.
   ========================================================= */
function cloudHistoryRow(x){
  const d=x?.direct||{},g=x?.g1||null,g2=x?.g2||null;
  let result=String(x?.result||'PENDING').toUpperCase();
  const entryAt=historyRowEpoch(x);

  // O resultado final vindo do Cloud é canônico. Nenhum aparelho o recalcula.
  // O mesmo entryAt normalizado alimenta data, ordenação e horário da linha.

  return {
    ...x,
    cloudRecordMissing:false,
    result,
    timeframe:String(x?.timeframe||d?.timeframe||'M1').toUpperCase(),
    confidence:Number.isFinite(Number(x?.confidence))?Number(x.confidence):Number(d?.confidence),
    generatedAt:Number(x?.generatedAt||d?.generatedAt||x?.createdAt||0),
    entryAt,
    expiryAt:Number(g2?.expiryAt||g?.expiryAt||d?.expiryAt||0),
    phase:String(x?.phase||x?.status||''),
    finalResult:result,
    recoveryMode:String(x?.recoveryMode||x?.strategyRecovery||'NONE').toUpperCase(),
    when:entryAt?historyTimeLabel(entryAt):''
  };
}

function cloudStageSignal(stage,op,radar){
  if(!stage)return null;
  const asset=String(stage.asset||op?.asset||'').toUpperCase();
  const direction=String(stage.direction||op?.direction||'').toUpperCase();
  const candidate=radar?.opportunities?.find(o=>String(o.asset||'').toUpperCase()===asset&&String(o.direction||'').toUpperCase()===direction)
    ||(String(radar?.best?.asset||'').toUpperCase()===asset&&String(radar?.best?.direction||'').toUpperCase()===direction?radar.best:null);
  const payout=validPayout(stage.payout)??validPayout(op?.payout)??validPayout(candidate?.payout);
  const rsi=Number.isFinite(Number(stage.rsi))?Number(stage.rsi):(Number.isFinite(Number(candidate?.rsi))?Number(candidate.rsi):null);
  return {
    ...candidate,
    ...stage,
    asset,
    direction,
    timeframe:String(stage.timeframe||op?.timeframe||radar?.timeframe||'M1').toUpperCase(),
    market:op?.market||stage.market||candidate?.market,
    isOtc:Boolean(op?.isOtc||stage.isOtc||candidate?.isOtc),
    payout,
    rsi,
    price:Number.isFinite(Number(stage.price))?Number(stage.price):(Number.isFinite(Number(candidate?.price))?Number(candidate.price):stage.price),
    stage:String(stage.stage||'DIRECT').toUpperCase(),
    trend:stage.trend||candidate?.trend||(direction==='CALL'?'Alta':'Baixa'),
    momentum:stage.momentum||candidate?.momentum||(Number(stage.confidence)>=90?'Muito forte':'Forte'),
    confirm:stage.confirm||candidate?.confirm||'M5 OK'
  };
}

function cloudOperation(op,radar){
  const opTf=String(op?.timeframe||radar?.timeframe||'').toUpperCase();
  // v6.7.34: evento atrasado do outro motor nunca pode pintar a tela selecionada.
  if(opTf && opTf!==selectedTimeframe)return;
  if(!op)return null;
  return {
    ...op,
    status:String(op.status||'').toUpperCase(),
    asset:String(op.asset||'').toUpperCase(),
    direction:String(op.direction||'').toUpperCase(),
    direct:cloudStageSignal(op.direct,op,radar),
    g1:cloudStageSignal(op.g1,op,radar),
    g2:cloudStageSignal(op.g2,op,radar)
  };
}

function cloudScan(radar){
  if(!radar||!Array.isArray(radar.opportunities))return null;
  return {
    ...radar,
    timeframe:String(radar.timeframe||'M1').toUpperCase(),
    minScore:Number.isFinite(Number(radar.minScore))?Number(radar.minScore):MIN_SCORE_REAL,
    minEdge:MIN_EDGE_REAL,
    opportunities:radar.opportunities.map(o=>({
      ...o,
      asset:String(o.asset||'').toUpperCase(),
      direction:String(o.direction||'WAIT').toUpperCase(),
      isOtc:Boolean(o.isOtc),
      open:o.open===true,
      payout:Number.isFinite(Number(o.payout))?Number(o.payout):null
    }))
  };
}

function cloudPaintChart(chart,op){
  const chartTf=String(op?.timeframe||'').toUpperCase();
  if(chartTf && chartTf!==selectedTimeframe)return;
  const stage=op?.status==='MG1'?op?.g1:op?.direct;
  const asset=String(chart?.asset||stage?.asset||'').toUpperCase();
  const rows=Array.isArray(chart?.candles)?chart.candles:[];
  // O gráfico é independente da existência de um estágio de entrada:
  // um sinal em PREPARAR/aguardando candles ainda deve exibir o histórico real.
  if(!asset)return;

  assetIndex=ensureAsset(asset,stage?.price||rows.at(-1)?.close);
  const a=currentAsset();
  const last=rows.at(-1);
  if(a&&last&&Number.isFinite(Number(last.close))){
    a.price=Number(last.close);
    setTextStable('priceText',fmtPrice(a.price,a.name));
  }
  chartCandles=rows.slice(-44);points=chartCandles.map(c=>Number(c.close)).filter(Number.isFinite);
  if(points.length===1)points.push(points[0]);
  // Durante o mesmo sinal não tocamos mais na linha nome / M5 / payout.
  // Só o preço e o gráfico recebem atualização contínua do Cloud.
  drawChart();
  updatePriceChange();
}

function cloudSetOnline(cloudOnline,iqConnected=cloudIqConnected){
  demoMode=false;
  iqLive=false;
  cloudTransportOnline=Boolean(cloudOnline);
  if(cloudTransportOnline)cloudIqConnected=Boolean(iqConnected);

  const p=$('modePill'),ap=$('analyticsMode');
  [p,ap].forEach(el=>{
    el.classList.remove('demo');
    el.classList.toggle('live',cloudTransportOnline);
    el.querySelector('span').textContent=cloudTransportOnline?'CONECTADO':'RECONECTANDO';
  });

  $('feedLabel').textContent=signalSource()==='QUOTEX'?'QUOTEX • NEXUS CLOUD':'NEXUS CLOUD';
  $('feedLabel').className=cloudTransportOnline?'feed-live':'feed-off';

  if(signalSource()==='QUOTEX'){
    $('feedHealth').textContent=cloudTransportOnline?'ONLINE':'AGUARDANDO FEED';
    $('feedHealth').className=cloudTransportOnline?'feed-live':'feed-off';
    $('iqStatus').textContent=cloudTransportOnline?'QUOTEX CONECTADA • FONTE INDEPENDENTE':'AGUARDANDO CONEXÃO QUOTEX';
    $('connectionMsg').textContent=cloudTransportOnline?'Quotex • candles e motores próprios M1/M5':'Aguardando dados próprios da Quotex';
    $('clockSkew').textContent=cloudTransportOnline?'ONLINE':'AGUARDANDO';
  }else if(!cloudTransportOnline){
    $('feedHealth').textContent='RECONECTANDO';
    $('feedHealth').className='feed-off';
    $('iqStatus').textContent='RECONECTANDO AO NEXUS CLOUD…';
    $('connectionMsg').textContent='Aguardando comunicação com o servidor';
    $('clockSkew').textContent='RECONECTANDO';
  }else if(cloudIqConnected){
    $('feedHealth').textContent='ONLINE';
    $('feedHealth').className='feed-live';
    $('iqStatus').textContent='TEMPO REAL CONECTADA';
    $('connectionMsg').textContent='NEXUS Cloud online • mercado em tempo real';
    $('clockSkew').textContent='ONLINE';
  }else{
    $('feedHealth').textContent='IQ RECONECTANDO';
    $('feedHealth').className='feed-off';
    $('iqStatus').textContent='NEXUS CLOUD ONLINE • TEMPO REAL RECONECTANDO';
    $('connectionMsg').textContent='Servidor acessível • aguardando dados';
    $('clockSkew').textContent='ONLINE';
  }

  $('accuracyLabel').textContent='Precisão registrada';
  $('accuracySource').textContent='Resultados NEXUS Cloud';
  $('scoreDescription').textContent='Média dos sinais concluídos.';
}

function paintCloudDisconnected(message='Reconectando ao NEXUS Cloud…'){
  // Falha de transporte não finaliza uma operação publicada. Preserve o card
  // ativo (inclusive durante a espera de G1) até o resultado confirmado.
  if(activeSignal || (nexusOperation && !['FINAL','FINALIZED'].includes(String(nexusOperation.status||'').toUpperCase()))){
    $('scannerSubtitle').textContent='Sinal preservado • '+String(message||'Reconectando ao NEXUS Cloud');
    $('signalTime').textContent='Aguardando confirmação do resultado';
    return;
  }
  // Sem operação publicada, exibe o estado normal de reconexão.
  activeSignal=null;
  lastCloudSignalPaintKey='';
  resetSignalVisual();
  $('assetFlag').textContent='◆';
  $('assetName').textContent='AGUARDANDO CLOUD';
  $('assetName').classList.add('idle-name');
  $('timeframe').textContent=selectedTimeframe;
  if($('assetPayout'))$('assetPayout').textContent='--%';
  $('expiryText').textContent='--';
  $('priceText').textContent='--';
  $('priceChange').textContent='--';
  $('priceChange').className='';
  $('signalTime').textContent='Dados pausados';
  $('scannerTitle').textContent='CLOUD DESCONECTADO';
  $('scannerSubtitle').textContent='Aguardando reconexão';
  $('bestNow').textContent='Aguardando NEXUS Cloud';
  $('radarEntryLabel').textContent='PRÓXIMA ENTRADA';
  $('radarEntryTime').textContent='--:--';
  $('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';
  $('scannerGrid').innerHTML=`<div class="connection-msg">${String(message||'Reconectando ao NEXUS Cloud…')}</div>`;
  $('scannerCount').textContent='-- PARES';
  $('timingGuard').textContent='AGUARDANDO';
  $('timingGuard').className='timing-pill';
  points=[];
  drawChart();
}


function historyOperationSyncSignature(op){
  if(!op)return '';
  return [
    op.id||op.operationId||op.signalId||'',
    op.status||'',op.stage||'',op.phase||'',op.result||'',op.finalResult||'',
    op.direct?.status||'',op.direct?.stage||'',op.direct?.phase||'',op.direct?.result||'',
    op.g1?.status||'',op.g1?.stage||'',op.g1?.phase||'',op.g1?.result||'',
    op.g2?.status||'',op.g2?.stage||'',op.g2?.phase||'',op.g2?.result||''
  ].map(v=>String(v).toUpperCase()).join('|');
}
function cacheCloudTimeframes(s){
  if(!s)return;
  for(const tf of ['M1','M5']){
    if(s.radars&&Object.prototype.hasOwnProperty.call(s.radars,tf)){
      cloudLiveByTf[tf].radar=s.radars[tf]||null;
    }
    if(s.operations&&Object.prototype.hasOwnProperty.call(s.operations,tf)){
      const incoming=s.operations[tf]||null;
      const previous=cloudLiveByTf[tf].operation;
      if(incoming){
        const historyViewOpen=$('history')?.classList.contains('active');
        if(historyViewOpen&&tf===selectedTimeframe&&
          historyOperationSyncSignature(previous)!==historyOperationSyncSignature(incoming)){
          // Mudança real de operação/etapa no snapshot: atualiza a linha aberta
          // imediatamente, sem esperar o prefetch de 60s ou o polling de segurança.
          historyResultRefreshPending=true;
        }
        cloudLiveByTf[tf].operation=incoming;
      }else if(previous){
        // O snapshot pode trazer operations[tf]=null antes de a linha final
        // entrar no recorte curto de s.history. Consulte também o histórico
        // já carregado/paginado para não ressuscitar um sinal com contador zero.
        const rows=[...(Array.isArray(s.history)?s.history:[]),...(Array.isArray(s.historiesByTimeframe?.[tf])?s.historiesByTimeframe[tf]:[]),...cloudPagedHistory,...getRealHistory()];
        const ids=[previous.id,previous.operationId,previous.signalId,previous.direct?.id,
          previous.g1?.id,previous.g2?.id].filter(v=>v!=null).map(String);
        const previousEntry=Number(previous.direct?.entryAt||previous.entryAt||0);
        const previousAsset=String(previous.asset||previous.direct?.asset||'').toUpperCase();
        const finalized=rows.some(row=>{
          const rowIds=[row?.id,row?.operationId,row?.operation_id,row?.signalId,row?.signal_id,
            row?.direct?.id,row?.g1?.id,row?.g2?.id].filter(v=>v!=null).map(String);
          const sameId=ids.some(id=>rowIds.includes(id));
          const rowEntry=Number(row?.direct?.entryAt||row?.entryAt||0);
          const rowAsset=String(row?.asset||row?.direct?.asset||'').toUpperCase();
          const rowTf=String(row?.timeframe||row?.direct?.timeframe||tf).toUpperCase();
          const sameEntry=previousEntry>0&&rowEntry===previousEntry&&rowAsset===previousAsset&&rowTf===tf;
          const terminal=[row?.result,row?.finalResult,row?.direct?.result,row?.g1?.result,row?.g2?.result]
            .some(value=>['WIN','WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(String(value||'').toUpperCase()));
          return terminal&&(sameId||sameEntry);
        });
        if(finalized){
          if($('history')?.classList.contains('active')&&tf===selectedTimeframe)historyResultRefreshPending=true;
          cloudLiveByTf[tf].operation=null;
          const radar=cloudLiveByTf[tf].radar;
          if(radar){
            const matches=row=>{
              const rowIds=[row?.id,row?.signalId,row?.signal_id].filter(v=>v!=null).map(String);
              const sameId=ids.some(id=>rowIds.includes(id));
              const rowEntry=Number(row?.entryAt||row?.direct?.entryAt||0);
              const rowAsset=String(row?.asset||row?.direct?.asset||'').toUpperCase();
              return sameId||(previousEntry>0&&rowEntry===previousEntry&&rowAsset===previousAsset);
            };
            const opportunities=(Array.isArray(radar.opportunities)?radar.opportunities:[]).filter(row=>!matches(row));
            const best=matches(radar.best)?(opportunities[0]||null):radar.best;
            cloudLiveByTf[tf].radar={...radar,opportunities,best,candidateCount:opportunities.length};
          }
        }
      }
    }
    // Um evento final do Radar tem prioridade sobre operations[tf] atrasado no mesmo snapshot.
    // O feed radarResults usa signal_id = ID do sinal; ao casar, encerra a operação visual
    // e remove a oportunidade antiga antes de renderizar o estado selecionado.
    const liveOperation=cloudLiveByTf[tf].operation;
    if(liveOperation){
      const operationIds=[liveOperation.id,liveOperation.operationId,liveOperation.signalId,
        liveOperation.direct?.id,liveOperation.g1?.id,liveOperation.g2?.id]
        .filter(v=>v!=null).map(String);
      const operationEntry=Number(liveOperation.direct?.entryAt||liveOperation.entryAt||0);
      const operationAsset=String(liveOperation.asset||liveOperation.direct?.asset||'').toUpperCase();
      const finalEvent=(Array.isArray(s.radarResults)?s.radarResults:[]).find(evt=>{
        const result=String(evt?.result||'').toUpperCase();
        const eventTf=String(evt?.timeframe||'M1').toUpperCase();
        const eventId=String(evt?.signal_id||evt?.signalId||evt?.id||'');
        const sameId=Boolean(eventId)&&operationIds.includes(eventId);
        const sameEntry=operationEntry>0&&Number(evt?.entryAt||0)===operationEntry&&
          String(evt?.asset||'').toUpperCase()===operationAsset;
        return eventTf===tf&&['WIN','WIN_DIRECT','WIN_G1','LOSS','DRAW'].includes(result)&&(sameId||sameEntry);
      });
      if(finalEvent){
        cloudLiveByTf[tf].operation=null;
        const radar=cloudLiveByTf[tf].radar;
        if(radar){
          const matches=row=>{
            const rowIds=[row?.id,row?.signalId,row?.signal_id].filter(v=>v!=null).map(String);
            const sameId=operationIds.some(id=>rowIds.includes(id));
            const sameEntry=operationEntry>0&&Number(row?.entryAt||0)===operationEntry&&
              String(row?.asset||'').toUpperCase()===operationAsset;
            return sameId||sameEntry;
          };
          const opportunities=(Array.isArray(radar.opportunities)?radar.opportunities:[]).filter(row=>!matches(row));
          cloudLiveByTf[tf].radar={...radar,opportunities,best:matches(radar.best)?(opportunities[0]||null):radar.best,candidateCount:opportunities.length};
        }
      }
    }
    if(s.charts&&Object.prototype.hasOwnProperty.call(s.charts,tf)){
      cloudLiveByTf[tf].chart=s.charts[tf]||null;
    }
  }

  // Compatibilidade somente quando o snapshot antigo declara explicitamente
  // de qual timeframe é o campo singular. Nunca copiar M1 para M5 ou vice-versa.
  const declaredTf=String(s.config?.timeframe||s.radar?.timeframe||'').toUpperCase();
  if(['M1','M5'].includes(declaredTf)){
    if(!(s.operations&&Object.prototype.hasOwnProperty.call(s.operations,declaredTf)) && 'operation' in s)
      cloudLiveByTf[declaredTf].operation=s.operation||null;
    if(!(s.radars&&Object.prototype.hasOwnProperty.call(s.radars,declaredTf)) && 'radar' in s)
      cloudLiveByTf[declaredTf].radar=s.radar||null;
    if(!(s.charts&&Object.prototype.hasOwnProperty.call(s.charts,declaredTf)) && 'chart' in s)
      cloudLiveByTf[declaredTf].chart=s.chart||null;
  }
}

function resetLiveVisualForTimeframe(tf){
  // Limpa SOMENTE o estado visual compartilhado antes de pintar o outro motor.
  // Não altera o motor Cloud e não apaga histórico.
  activeSignal=null;
  nexusOperation=null;
  latestScan=null;
  lastCloudSignalPaintKey='';
  entryPulseDone=false;
  points=[];
  $('timeframe').textContent=tf;
  $('scannerTf').textContent=tf;
  $('expiryText').textContent=expiryLabelForTf(tf);
}

function renderSelectedCloudTimeframe(){
  const tf=selectedTimeframe;
  const state=cloudLiveByTf[tf]||{};
  resetLiveVisualForTimeframe(tf);

  const strictSnapshot={
    nexus:'online',
    connected:lastCloudRawSnapshot?.connected,
    time:lastCloudRawSnapshot?.time,
    config:{...(lastCloudRawSnapshot?.config||{}),timeframe:tf},
    operations:{[tf]:state.operation},
    radars:{[tf]:state.radar},
    charts:{[tf]:state.chart}
  };
  applyCloudLiveView(strictSnapshot,true);
}

function applyCloudLiveView(s,strictTf=false){
  if(!s||s.nexus!=='online')return;
  if(signalSource()==='QUOTEX'&&s.source!=='QUOTEX')return;
  if(signalSource()!=='QUOTEX'&&s.source==='QUOTEX')return;
  if(marketMode()==='PRICE_ACTION' && Number(s?.historyResetAt)>0)priceActionHistoryResetAt=Number(s.historyResetAt);
  if(!s||s.nexus!=='online')return;
  if(!strictTf)cacheCloudTimeframes(s);
  const tfState=cloudLiveByTf[selectedTimeframe]||{};
  const selectedRadarRaw=strictTf
    ? ((s.radars&&Object.prototype.hasOwnProperty.call(s.radars,selectedTimeframe))?s.radars[selectedTimeframe]:null)
    : tfState.radar;
  const selectedOperationRaw=strictTf
    ? ((s.operations&&Object.prototype.hasOwnProperty.call(s.operations,selectedTimeframe))?s.operations[selectedTimeframe]:null)
    : tfState.operation;
  let radar=cloudScan(selectedRadarRaw);
  const rawOp=cloudOperation(selectedOperationRaw,radar);
  const opIsOtc=Boolean(rawOp?.isOtc)||String(rawOp?.asset||rawOp?.direct?.asset||'').toUpperCase().endsWith('-OTC');
  const currentMarketMode=marketMode();
  const opMarketAllowed=!rawOp||(currentMarketMode==='PRICE_ACTION'?rawOp.engine==='PRICE_ACTION':rawOp.engine!=='PRICE_ACTION'&&(currentMarketMode==='OTC'?opIsOtc:!opIsOtc));
  const opStatus=String(rawOp?.status||'').toUpperCase();
  // O recovery do sinal ativo é imutável desde o nascimento da operação.
  // Trocar Sem Gale/G1/G2 altera somente a próxima sequência.
  const op=opMarketAllowed?rawOp:null;
  // A operação nasce do Radar no Cloud. Se ela já existe, o card principal
  // nunca pode cair para "SEM OPORTUNIDADES" só porque o snapshot de radar
  // chegou vazio/desatualizado. Reconstrói o estado visual a partir da própria
  // operação ativa, sem usar o Histórico como fonte do Radar.
  if(op && !radar){
    const stage=op.status==='MG2'?op.g2:op.status==='MG1'?op.g1:op.direct;
    if(stage){
      radar=cloudScan({
        timeframe:String(stage.timeframe||op.timeframe||selectedTimeframe).toUpperCase(),
        opportunities:[stage],
        best:stage
      });
    }
  }
  nexusOperation=op;
  if(op){
    localStorage.setItem(OPERATION_KEY,JSON.stringify(op));
    const stage=op.status==='MG2'?op.g2:op.status==='MG1'?op.g1:op.direct;
    if(op.status==='WAIT_G1'||op.status==='WAIT_G2'){
      activeSignal=null;
      lastCloudSignalPaintKey='';
      upsertReal(operationHistoryRecord(op));
      renderHistory();
      paintWaitingG1(op);
    }else if(stage&&['DIRECT','MG1','MG2'].includes(op.status)){
      const paintKey=`${stage.id||op.id}|${stage.stage}|${stage.asset}|${stage.direction}|${stage.entryAt}`;
      activeSignal={...(activeSignal||{}),...stage,
        originalEntryAt:['MG1','MG2'].includes(String(stage.stage||'').toUpperCase())?Number(op.direct?.entryAt||stage.entryAt):Number(stage.entryAt)};
      persistActiveSignal(activeSignal);
      if(paintKey!==lastCloudSignalPaintKey){
        paintSignalState(activeSignal,{real:false,restored:true});
        lastCloudSignalPaintKey=paintKey;
      }else{
        updateSignalStaticMetrics(activeSignal);
        updateClock();
      }
      // v6.6.6: push de sinal real é responsabilidade exclusiva do Cloud/FCM.
    }
  }else{
    localStorage.removeItem(OPERATION_KEY);
    clearPersistedActive();
    activeSignal=null;
    lastCloudSignalPaintKey='';
  }

  if(radar){
    latestScan=radar;
    renderScanner(radar);
  }else if(!op){
    paintIdleCard();
    $('scannerGrid').innerHTML='<div class="connection-msg">Sem oportunidades</div>';
    $('scannerCount').textContent='0 PARES';
  }

  const selectedChart=strictTf
    ? ((s.charts&&Object.prototype.hasOwnProperty.call(s.charts,selectedTimeframe))?s.charts[selectedTimeframe]:null)
    : (cloudLiveByTf[selectedTimeframe]?.chart||null);
  if(op&&selectedChart)cloudPaintChart(selectedChart,op);
  else if(radar&&selectedChart&&Array.isArray(selectedChart.candles)&&selectedChart.candles.length){
    const best=radar.best||radar.opportunities?.[0];
    const asset=String(selectedChart.asset||best?.asset||'').toUpperCase();
    if(asset){
      assetIndex=ensureAsset(asset,best?.price||selectedChart.candles.at(-1)?.close);
      const a=currentAsset(),last=selectedChart.candles.at(-1);
      if(a&&last&&Number.isFinite(Number(last.close))){a.price=Number(last.close);setTextStable('priceText',fmtPrice(a.price,a.name));}
      chartCandles=selectedChart.candles.slice(-44);points=chartCandles.map(c=>Number(c.close)).filter(Number.isFinite);
      if(points.length===1)points.push(points[0]);
      drawChart();updatePriceChange();
    }
  }
}

// A confirmação G1 do Cloud é um evento de estado, não uma notificação visual.
// Projeta imediatamente a etapa confirmada no Radar/Histórico; o próximo snapshot
// continua sendo a fonte final e reconcilia todos os campos.
window.addEventListener('nexus:radar-g1',event=>{
  const d=event?.detail?.data||{};
  const tf=String(d.timeframe||'M1').toUpperCase()==='M5'?'M5':'M1';
  const entryAt=Number(d.entryAt||0);
  const op=nexusOperation;
  if(!op||!op.direct||!entryAt||!['DIRECT','WAIT_G1','MG1'].includes(String(op.status||'').toUpperCase()))return;
  if(String(op.asset||op.direct.asset||'').toUpperCase()!==String(d.asset||'').toUpperCase())return;
  if(String(op.direct.direction||op.direction||'').toUpperCase()!==String(d.direction||'').toUpperCase())return;
  if(op.profileKey&&d.profileKey&&String(op.profileKey)!==String(d.profileKey))return;
  const expectedEntry=Number(op.direct.expiryAt||op.waitG1Since||0);
  if(expectedEntry&&Math.abs(expectedEntry-entryAt)>2000)return;
  const direct={...op.direct,result:'LOSS',resultTimestamp:entryAt};
  const g1={
    ...direct,
    id:`${op.id}-G1`,
    stage:'MG1',
    timeframe:tf,
    generatedAt:Number(d.sent_at||Date.now()),
    entryAt,
    expiryAt:entryAt+tfMs(tf),
    entryPrice:null,
    exitPrice:null,
    result:'PENDING',
    resultTimestamp:null
  };
  nexusOperation={...op,status:'MG1',direct,g1,waitG1Since:entryAt};
  saveOperation(nexusOperation);
  activeSignal={...g1,originalEntryAt:Number(op.direct.entryAt||entryAt)};
  persistActiveSignal(activeSignal);
  upsertReal(operationHistoryRecord(nexusOperation));
  paintSignalState(activeSignal,{real:false,restored:true});
  lastCloudSignalPaintKey=`${g1.id}|${g1.stage}|${g1.asset}|${g1.direction}|${g1.entryAt}`;
  renderHistory();
});
 
function paintEngineStatuses(status){
  for(const tf of ['M1','M5']){
    const el=$('engineStatus'+tf);if(!el)continue;
    const s=status?.[tf]||{};
    const state=String(s.state||'OFFLINE').toUpperCase();
    el.textContent=`${tf} ${state==='RECOVERING'?'RECUPERANDO':s.active===true?'ATIVO':'OFF'}`;
    el.classList.remove('active','recovering','offline');
    el.classList.add(state==='RECOVERING'?'recovering':s.active?'active':'offline');
  }
}

function applyCloudSnapshot(s){
  if(!s||s.nexus!=='online')return;
  const reconnected=!cloudLastSnapshotAt||Date.now()-cloudLastSnapshotAt>=7000;
  if(reconnected){historyBackfillNeeded=true;historyNotificationCutoff=Number(s.time)||Date.now();}
  // Tombstones do Cloud precisam ser aplicados antes de mesclar o snapshot com o localStorage.
  if(signalSource()!=='QUOTEX')rememberH1M1OtcHiddenIds(s.hiddenIds);
  const hiddenIds=new Set((signalSource()==='QUOTEX'?[]:(Array.isArray(s.hiddenIds)?s.hiddenIds:[])).map(id=>String(id||'')).filter(Boolean));
  if(hiddenIds.size){
    // Tombstones do Cloud valem para qualquer engine/timeframe/mercado.
    saveRealHistory(getRealHistory().filter(row=>!hiddenIds.has(String(row?.id||''))));
    cloudPagedHistory=cloudPagedHistory.filter(row=>!hiddenIds.has(String(row?.id||'')));
    for(const cached of cloudHistoryViewCache.values()){
      if(Array.isArray(cached?.rows))cached.rows=cached.rows.filter(row=>!hiddenIds.has(String(row?.id||'')));
    }
  }
  lastCloudRawSnapshot=s;
  cloudSnapshotReceived=true;
  cloudLastSnapshotAt=Date.now();
  syncServerClock(Number(s.sync?.serverTime||s.time)||Date.now(),Number(s.__requestStartedAt||0),Date.now());
  // O aviso flutuante é exclusivamente o resultado calculado pelo Radar do Binary.
  // Resultado de execução do Nexus Bot não alimenta esta interface.
  const radarResults=Array.isArray(s.radarResults)?s.radarResults:[];
  // O primeiro snapshot serve apenas como linha de base: nunca reproduz resultados antigos.
  // Nos snapshots seguintes, só notifica IDs inéditos cujo resultado acabou de acontecer.
  if(!window.__nexusRadarToastSeenIds)window.__nexusRadarToastSeenIds=new Set();
  const radarToastSeenIds=window.__nexusRadarToastSeenIds;
  const radarToastBaselineReady=Boolean(window.__nexusRadarToastBaselineReady);
  for(const radarResult of radarResults){
    const resultId=String(radarResult?.signal_id||radarResult?.signalId||radarResult?.id||'');
    if(!resultId)continue;
    const alreadySeen=radarToastSeenIds.has(resultId);
    radarToastSeenIds.add(resultId);
    if(!radarToastBaselineReady||alreadySeen)continue;
    const resultAt=Number(radarResult?.resultTimestamp||radarResult?.createdAt||radarResult?.timestamp||0);
    if(resultAt>0&&serverNow()-resultAt>=0&&serverNow()-resultAt<=90000){
      showNexusResultToast(radarResult);
      // O resultado do Radar confirma que a sequência terminou; recarrega
      // o histórico autoritativo do Cloud para não deixar WAIT_G1/MG1 em cache.
      historyResultRefreshPending=true;
    }
  }
  window.__nexusRadarToastBaselineReady=true;
  if(radarToastSeenIds.size>500){
    const recentIds=radarResults.map(x=>String(x?.signal_id||x?.signalId||x?.id||'')).filter(Boolean);
    window.__nexusRadarToastSeenIds=new Set(recentIds);
  }
  cloudSetOnline(signalSource()==='QUOTEX'?Boolean(s.connected):true,signalSource()==='QUOTEX'?false:Boolean(s.connected));
  // Só iniciar depois de marcar o transporte online: antes disso a fila
  // retornava sem enviar a primeira consulta e ficava aguardando o timer.
  if(reconnected)startInitialHistoryPrefetch();
  // Um resultado novo precisa atualizar o histórico mesmo quando a aba Histórico está fechada.
  // Se já houver uma página em carregamento, o callback dela consome esta pendência.
  if(historyResultRefreshPending&&!cloudHistoryPageLoading){
    historyResultRefreshPending=false;
    requestMoreHistory(true);
  }
  if(signalSource()==='QUOTEX'&&$('signalSourceStatus')){
    const count=Number(s.marketDiagnostics?.instruments||0);
    $('signalSourceStatus').textContent=!s.connected?'Quotex offline • reconectando':!s.authenticated?'Socket conectado • aguardando autorização da sessão Quotex':`Quotex conectada • ${count} ativos recebidos`;
  }
  cacheCloudTimeframes(s);
  // cacheCloudTimeframes identifica mudanças reais de operação/etapa (ex.: DIRECT → G1).
  // Consumir a pendência aqui, após comparar o snapshot, sem aguardar outro ciclo.
  if(historyResultRefreshPending&&!cloudHistoryPageLoading){
    historyResultRefreshPending=false;
    requestMoreHistory(true);
  }
  paintEngineStatuses(s.engineStatus);

  if(s.config){
    // v6.7.26: preferências explícitas do aparelho/usuário são a autoridade.
    // Snapshot do Cloud pode chegar atrasado e NÃO pode mais trocar G1/G2,
    // timeframe ou Mercado/OTC no meio do uso.
    if(!localStorage.getItem('nexusMarketMode')){
      const rawCloudMarketMode=String(s.config.marketMode||'REGULAR').toUpperCase();
      const cloudMarketMode=['REGULAR','OTC','PRICE_ACTION'].includes(rawCloudMarketMode)?rawCloudMarketMode:'REGULAR';
      if(['REGULAR','OTC','PRICE_ACTION'].includes(cloudMarketMode)){
        localStorage.setItem('nexusMarketMode',cloudMarketMode);
        localStorage.setItem('nexusOTC',cloudMarketMode==='REGULAR'?'0':'1');
      }
    }
    if(!localStorage.getItem('nexusStrategyTf')&&typeof s.config.timeframe==='string'){
      const tf=String(s.config.timeframe).toUpperCase();
      if(['M1','M5'].includes(tf)){
        selectedTimeframe=tf;
        localStorage.setItem('nexusStrategyTf',tf);
      }
    }
    if(!localStorage.getItem('nexusRecoveryMode')){
      const rawRec=String(s.config.recovery||((s.config.mg1===true)?'G1':'NONE')).toUpperCase();
      const rec=rawRec==='G2'?'G1':rawRec;
      if(['NONE','G1'].includes(rec)){
        selectedRecovery=rec;
        localStorage.setItem('nexusRecoveryMode',rec);
        localStorage.setItem('nexusMG1',rec==='NONE'?'0':'1');
      }
    }
    paintMarketMode();
    qsa('[data-strategy-tf]').forEach(b=>b.classList.toggle('selected',b.dataset.strategyTf===selectedTimeframe));
    qsa('[data-recovery]').forEach(b=>b.classList.toggle('selected',b.dataset.recovery===selectedRecovery));
    refreshStrategyLabels();
  }

  const previousTodayKey=cloudTodayKey;
  cloudTodayKey=String(s.todayKey||cloudTodayKey||saoPauloDateKey());
  // Novo marcador: limpa também cópias antigas do localStorage e dos caches paginados.
  const rangePurgeMarker='nexusHistoryRangePurge20261211V1';
  if(!localStorage.getItem(rangePurgeMarker)){
    saveRealHistory(getRealHistory());
    cloudPagedHistory=cloudPagedHistory.filter(row=>!isRemovedHistoryRow(row));
    for(const cached of cloudHistoryViewCache.values()){
      if(Array.isArray(cached?.rows))cached.rows=cached.rows.filter(row=>!isRemovedHistoryRow(row));
    }
    cloudHistoryViewCache.clear();
    cloudHistoryPageOffset=0;
    cloudHistoryPageTotal=0;
    cloudHistoryHasMore=false;
    cloudHistoryPageLoadedOnce=false;
    cloudHistoryStats=null;
    localStorage.setItem(rangePurgeMarker,'1');
  }
  // One-time client cache purge matching the server's 2026-12-08 Mercado/OTC reset.
  // Old localStorage and paginated-view rows must not repopulate the cleared day.
  const historyResetKey=`nexusHistoryResetMercadoOtcV1:${cloudTodayKey}`;
  if(!localStorage.getItem(historyResetKey)){
    saveRealHistory(getRealHistory().filter(row=>historyRowDateKey(row)!==cloudTodayKey));
    cloudPagedHistory=[];
    cloudHistoryViewCache.clear();
    cloudHistoryPageOffset=0;
    cloudHistoryPageTotal=0;
    cloudHistoryHasMore=false;
    cloudHistoryPageLoadedOnce=false;
    cloudHistoryStats=null;
    localStorage.setItem(historyResetKey,'1');
  }
  cloudHistoryDays=Array.isArray(s.historyDays)?s.historyDays.map(String):cloudHistoryDays;
  if(!historySelectedDate||(previousTodayKey&&historySelectedDate===previousTodayKey&&previousTodayKey!==cloudTodayKey)){
    historySelectedDate=cloudTodayKey;cloudHistoryStats=null;resetHistoryPaging();
  }
  syncHistoryDateUi();
  const snapshotHistoryByTf=s.historiesByTimeframe&&typeof s.historiesByTimeframe==='object'?s.historiesByTimeframe:null;
  const rows=(Array.isArray(s.history)?s.history:[]).map(cloudHistoryRow).filter(x=>!hiddenIds.has(String(x?.id||''))).filter(x=>!isRemovedHistoryRow(x));
  if(signalSource()==='QUOTEX'){
    quotexHistoryRows=rows;
  }else{
    const incomingById=new Map();
    if(snapshotHistoryByTf){
      for(const tf of ['M1','M5']){
        for(const raw of Array.isArray(snapshotHistoryByTf[tf])?snapshotHistoryByTf[tf]:[]){
          const row=cloudHistoryRow(raw);
          if(row?.id&&!hiddenIds.has(String(row.id))&&!isRemovedHistoryRow(row))incomingById.set(String(row.id),row);
        }
      }
    }else{
      for(const row of rows)if(row?.id)incomingById.set(String(row.id),row);
    }
    const incoming=[...incomingById.values()];
    const merged=incoming.reduce((acc,row)=>upsert(acc,row),getRealHistory());
    saveRealHistory(merged);
    // Atualiza a página e os caches M1/M5 sem nova consulta de histórico.
    const mergeRows=(existing,updates)=>{
      const map=new Map((Array.isArray(existing)?existing:[]).map(row=>[String(row?.id||''),row]).filter(([id])=>id));
      for(const row of updates){
        const id=String(row?.id||'');if(!id)continue;
        const previous=map.get(id);
        if(!previous||preferHistoryRow(row,previous))map.set(id,row);
      }
      return [...map.values()].sort((a,b)=>Number(b.entryAt||b.createdAt||0)-Number(a.entryAt||a.createdAt||0));
    };
    for(const [key,cached] of cloudHistoryViewCache){
      const parts=key.split('|'),tf=String(parts[2]||'').toUpperCase(),date=String(parts[1]||'');
      if(!['M1','M5'].includes(tf)||date!==cloudTodayKey)continue;
      const updates=incoming.filter(row=>String(row.timeframe||row.direct?.timeframe||'M1').toUpperCase()===tf);
      if(updates.length)cached.rows=mergeRows(cached.rows,updates);
    }
    const currentUpdates=incoming.filter(row=>String(row.timeframe||row.direct?.timeframe||'M1').toUpperCase()===selectedTimeframe);
    if(currentUpdates.length&&historySelectedDate===cloudTodayKey){
      cloudPagedHistory=mergeRows(cloudPagedHistory,currentUpdates);
      cloudHistoryPageLoadedOnce=true;
      saveHistoryViewCache();
    }
  }
  if(s.statsByStrategy){
    cloudStatsMatrix=s.statsByStrategy;
    cloudStatsScope={timeframe:String(s.config?.timeframe||'').toUpperCase(),market:String(s.config?.marketMode||'').toUpperCase(),date:cloudTodayKey};
    if(historySelectedDate===cloudTodayKey&&cloudStatsScope.timeframe===selectedTimeframe&&cloudStatsScope.market===marketMode())cloudHistoryStats=null;
  }
  if(signalSource()!=='QUOTEX'&&!cloudHistoryPageLoadedOnce&&!cloudHistoryPageLoading&&!historyPrefetchBusy&&!historyPrefetchInitialQueue.length&&Date.now()>=cloudHistoryRetryAt)requestMoreHistory();

  paintPriceActionStats(s);
  applyCloudLiveView(s);
  renderHistory();

  // Primeiro snapshot já foi pintado: agora a interface pode aparecer sem estado vazio intermediário.
  runHistoryBackfill();
  if(nexusBootAwaitCloud)finishNexusBootAfterHistoryPrefetch();
}

function paintCloudSyncIssue(message='NEXUS Cloud online • sincronizando dados'){
  // Resposta vazia/atrasada não é resultado. Preserve o sinal e sinalize
  // apenas a reconexão enquanto o Cloud recupera o snapshot.
  if(activeSignal || (nexusOperation && !['FINAL','FINALIZED'].includes(String(nexusOperation.status||'').toUpperCase()))){
    $('scannerSubtitle').textContent='Sinal preservado • '+String(message||'Sincronizando dados');
    $('signalTime').textContent='Aguardando confirmação do resultado';
    return;
  }
  // Sem operação publicada, exibe o estado normal de sincronização.
  activeSignal=null;
  lastCloudSignalPaintKey='';
  resetSignalVisual();
  $('assetFlag').textContent='◆';
  $('assetName').textContent='AGUARDANDO DADOS';
  $('assetName').classList.add('idle-name');
  $('timeframe').textContent=selectedTimeframe;
  if($('assetPayout'))$('assetPayout').textContent='--%';
  $('expiryText').textContent='--';
  $('priceText').textContent='--';
  $('priceChange').textContent='--';
  $('priceChange').className='';
  $('signalTime').textContent='Sincronizando';
  $('scannerTitle').textContent='NEXUS CLOUD ONLINE';
  $('scannerSubtitle').textContent='Sincronizando dados do Radar';
  $('bestNow').textContent='Aguardando snapshot do Cloud';
  $('radarEntryLabel').textContent='PRÓXIMA ENTRADA';
  $('radarEntryTime').textContent='--:--';
  $('radarEntryMeta').textContent=marketMode()==='PRICE_ACTION'&&activeSignal?.expiryAt?'Expiração '+timeShort(activeSignal.expiryAt):'';
  $('scannerGrid').innerHTML=`<div class="connection-msg">${String(message||'Sincronizando dados do NEXUS Cloud…')}</div>`;
  $('scannerCount').textContent='-- PARES';
  $('timingGuard').textContent='SINCRONIZANDO';
  $('timingGuard').className='timing-pill';
  points=[];
  drawChart();
}

function nexusCloudSessionAuthorized(){
  try{return localStorage.getItem(NEXUS_ACCESS_SESSION_KEY)==='1'&&!!nexusFirebaseAuth?.currentUser;}catch(e){return false;}
}


// Secure identity bridge for the embedded Nexus Bot iframe.
// Trust the exact iframe browsing context and derive its origin from its src.
(function installNexusBotAuthBridge(){
  window.addEventListener('message',async function(event){
    const frame=$('nexusBotFrame');
    if(!frame||event.source!==frame.contentWindow)return;
    let botOrigin;
    try{botOrigin=new URL(frame.src,window.location.href).origin;}catch(_){return;}
    if(event.origin!==botOrigin)return;
    const request=event.data;
    if(!request||request.type!=='NEXUS_BOT_AUTH_REQUEST'||typeof request.requestId!=='string')return;
    const reply=function(payload){
      try{frame.contentWindow.postMessage({type:'NEXUS_BOT_AUTH_RESPONSE',requestId:request.requestId,...payload},event.origin);}catch(_){}
    };
    try{
      const user=nexusFirebaseAuth?.currentUser;
      if(!nexusCloudSessionAuthorized()||!user){reply({error:'login_required'});return;}
      const token=await user.getIdToken();
      if(nexusFirebaseAuth?.currentUser!==user||!nexusCloudSessionAuthorized()){reply({error:'login_required'});return;}
      const identity={uid:user.uid,token};
      if(request.cloudSession===true){
        if(typeof user.refreshToken!=='string'||user.refreshToken.length<20){reply({error:'session_unavailable'});return;}
        identity.refreshToken=user.refreshToken;
      }
      reply(identity);
    }catch(_){reply({error:'auth_unavailable'});}
  });
})();

window.NexusCloud={
  onSnapshot(payload){
    try{
      if(!nexusCloudSessionAuthorized()){accessPauseCloud();return;}
      applyCloudSnapshot(payload);
    }catch(e){console.log('NEXUS Cloud UI:',e.message);}
  },
  onSnapshotMismatch(info){
    try{
      if(!nexusCloudSessionAuthorized())return;
      if(nexusBootAwaitCloud){nexusBootAwaitCloud=false;clearTimeout(nexusBootFallbackTimer);accessSetAuthPending(false);accessFinishBootVisual({hideGate:true});}
      paintCloudSyncIssue('Ajustando sincronização do mercado…');
      console.warn('[NEXUS Cloud] snapshot de outro mercado; acesso liberado, aguardando configuração válida',info||{});
    }catch(e){}
  },
  onHistoryCleared(payload){
    try{
      const btn=$('clearHistory');
      if(payload?.ok){
        historyBackfillGeneration++;
        cloudHistoryViewCache.clear();
        const clearedDate=String(payload?.date||historySelectedDate||cloudTodayKey||saoPauloDateKey());
        const clearedTf=String(payload?.timeframe||selectedTimeframe||'M1').toUpperCase();
        const preserved=new Set((Array.isArray(payload?.preservedIds)?payload.preservedIds:[]).map(String));
        saveRealHistory(getRealHistory().filter(row=>{
          const rowTf=String(row?.timeframe||row?.direct?.timeframe||'M1').toUpperCase();
          const sameScope=historyRowDateKey(row)===clearedDate&&rowTf===clearedTf;
          return !sameScope||preserved.has(String(row?.id||''));
        }));
        cloudPagedHistory=cloudPagedHistory.filter(row=>{
          const rowTf=String(row?.timeframe||row?.direct?.timeframe||'M1').toUpperCase();
          const sameScope=historyRowDateKey(row)===clearedDate&&rowTf===clearedTf;
          return !sameScope||preserved.has(String(row?.id||''));
        });
        cloudStatsMatrix=null;cloudHistoryStats=null;resetHistoryPaging();
        localStorage.removeItem('nexusCloudLastFinalSeen');
        renderHistory();requestMoreHistory();
        toast(`Histórico ${clearedTf} do dia limpo`);
      }else{
        toast('Não foi possível limpar');
      }
      if(btn){
        btn.disabled=false;
        btn.textContent='Limpar dia';
      }
    }catch(e){}
  },
  onHistoryPage(payload){
    try{
      if(historyPrefetchBusy&&historyPrefetchExpectedKey&&payload?.viewKey===historyPrefetchExpectedKey&&payload.viewKey!==historyViewKey()){
        applyHistoryPrefetchPage(payload,{key:historyPrefetchExpectedKey,date:String(payload?.date||historySelectedDate||cloudTodayKey||saoPauloDateKey())});
        return;
      }
      if(!payload?.viewKey&&historyPrefetchBusy&&!cloudHistoryPageLoading&&historyPrefetchExpectedKey&&historyPrefetchExpectedKey!==historyViewKey()){
        applyHistoryPrefetchPage(payload,{key:historyPrefetchExpectedKey,date:String(payload?.date||historySelectedDate||cloudTodayKey||saoPauloDateKey())});
        return;
      }
      if(payload?.viewKey&&payload.viewKey!==historyViewKey())return;
      if(historyPrefetchBusy&&historyPrefetchExpectedKey===historyViewKey()){historyPrefetchBusy=false;historyPrefetchExpectedKey='';}
      if(payload?.date&&String(payload.date)!==String(historySelectedDate||cloudTodayKey||saoPauloDateKey()))return;
      if(payload?.error){
        cloudHistoryPageLoading=false;cloudHistoryRetryAt=Date.now()+3000;
        const b=$('loadMoreHistory');if(b){b.disabled=false;b.textContent='Tentar novamente';}
        return;
      }
      cloudHistoryPageLoading=false;cloudHistoryPageLoadedOnce=true;
      lastPendingHistoryRefreshAt=Date.now();
      rememberH1M1OtcHiddenIds(payload?.hiddenIds);
      const hiddenIds=new Set((Array.isArray(payload?.hiddenIds)?payload.hiddenIds:[]).map(String));
      if(hiddenIds.size){
        saveRealHistory(getRealHistory().filter(row=>!hiddenIds.has(String(row?.id||""))));
        cloudPagedHistory=cloudPagedHistory.filter(row=>!hiddenIds.has(String(row?.id||"")));
      }
      const rows=(Array.isArray(payload?.rows)?payload.rows:[]).map(cloudHistoryRow).filter(x=>!hiddenIds.has(String(x?.id||''))&&!isRemovedHistoryRow(x));
      const map=new Map(cloudPagedHistory.map(x=>[String(x.id),x]));for(const r of rows){const old=map.get(String(r.id));if(!old||preferHistoryRow(r,old))map.set(String(r.id),r);}cloudPagedHistory=[...map.values()];
      reconcileHistoryPagePresence(payload,rows);
      cloudHistoryPageOffset=Number(payload?.offset||0)+(payload?.rows||[]).length;
      cloudHistoryPageTotal=Number(payload?.total||0);
      cloudHistoryHasMore=Boolean(payload?.hasMore);
      if(payload?.todayKey)cloudTodayKey=String(payload.todayKey);
      if(Array.isArray(payload?.availableDays))cloudHistoryDays=payload.availableDays.map(String);
      if(payload?.date&&String(payload.date)===String(historySelectedDate))cloudHistoryStats={...(payload.stats||{}),total:Number(payload?.stats?.total??cloudHistoryPageTotal)};
      syncHistoryDateUi();
      saveHistoryViewCache();
      const b=$('loadMoreHistory');if(b){b.disabled=false;b.textContent='Carregar mais';}
      renderHistory();
      if(historyResultRefreshPending){
        historyResultRefreshPending=false;
        requestMoreHistory(true);
      }
    }catch(e){cloudHistoryPageLoading=false;}
  },
  onStatus(payload){
    try{
      const online=Boolean(payload?.online);
      const hasIq=typeof payload?.iq==='boolean';
      if(hasIq)cloudIqConnected=Boolean(payload.iq);

      if(online){
        cloudSetOnline(true,cloudIqConnected);

        // Snapshot válido: a própria chamada onSnapshot repinta Radar/operação.
        if(payload?.snapshotReady===true)return;

        // /health está online, mas os dados protegidos ainda não chegaram.
        // Não chamamos isso de "reconectando" porque o Cloud não caiu.
        const http=Number(payload?.http||0);
        const msg=String(payload?.message||'NEXUS Cloud online • sincronizando dados');
        $('iqStatus').textContent=msg.toUpperCase();
        $('connectionMsg').textContent=msg;
        $('clockSkew').textContent=http?`SYNC ${http}`:'SYNC';
        $('feedHealth').textContent=cloudIqConnected?'IQ ONLINE':'IQ RECONECTANDO';
        $('feedHealth').className=cloudIqConnected?'feed-live':'feed-off';

        // Mantém um snapshot recente durante uma oscilação curta. Depois disso,
        // limpa os dados antigos sem marcar o Cloud como offline.
        if(!cloudLastSnapshotAt||Date.now()-cloudLastSnapshotAt>=7000){
          paintCloudSyncIssue(msg);
        }
        return;
      }

      // Um poll isolado pode falhar no 4G/Wi-Fi sem significar queda real.
      // Só muda a interface para offline quando o último snapshot já envelheceu.
      if(cloudLastSnapshotAt&&Date.now()-cloudLastSnapshotAt<7000)return;
      cloudSetOnline(false,cloudIqConnected);
      paintCloudDisconnected(String(payload?.message||'Reconectando ao NEXUS Cloud…'));
    }catch(e){}
  }
};

// Browser mode has no native bridge to push Cloud snapshots into the page.
// Poll the lightweight live snapshot directly so result toasts and operation
// transitions are delivered immediately instead of waiting for a slow bridge cycle.
let nexusBrowserLivePollTimer=null;
let nexusBrowserLivePollBusy=false;
let nexusBrowserLivePollLastErrorAt=0;
async function nexusBrowserLivePoll(){
  if(window.NexusAndroid&&typeof NexusAndroid.requestCloudSync==='function')return;
  const user=nexusFirebaseAuth?.currentUser;
  if(!user||!nexusCloudSessionAuthorized()||document.hidden||nexusBrowserLivePollBusy)return;
  nexusBrowserLivePollBusy=true;
  const startedAt=Date.now();
  try{
    const token=await user.getIdToken();
    if(nexusFirebaseAuth?.currentUser!==user||!nexusCloudSessionAuthorized())return;
    const params=new URLSearchParams({
      timeframe:String(selectedTimeframe||'M1'),
      marketMode:String(marketMode()||'REGULAR'),
      recovery:String(selectedRecovery||'G1')
    });
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),2500);
    try{
      const response=await fetch('/web-api/live-snapshot?'+params.toString(),{
        method:'GET',
        headers:{Authorization:'Bearer '+token,'Cache-Control':'no-cache'},
        cache:'no-store',
        signal:controller.signal
      });
      if(!response.ok)throw new Error('live_snapshot_http_'+response.status);
      const payload=await response.json();
      if(nexusFirebaseAuth?.currentUser!==user||!nexusCloudSessionAuthorized())return;
      payload.__requestStartedAt=startedAt;
      window.NexusCloud?.onSnapshot?.(payload);
    }finally{clearTimeout(timeout);}
  }catch(error){
    const nowAt=Date.now();
    if(nowAt-nexusBrowserLivePollLastErrorAt>10000){
      nexusBrowserLivePollLastErrorAt=nowAt;
      console.warn('[NEXUS Browser live sync]',String(error?.message||error));
    }
  }finally{nexusBrowserLivePollBusy=false;}
}
function startNexusBrowserLivePolling(){
  if(window.NexusAndroid&&typeof NexusAndroid.requestCloudSync==='function')return false;
  if(!nexusBrowserLivePollTimer){
    nexusBrowserLivePollTimer=setInterval(nexusBrowserLivePoll,750);
  }
  void nexusBrowserLivePoll();
  return true;
}

setTimeout(()=>{
  try{
    if(nexusCloudSessionAuthorized()&&window.NexusAndroid&&typeof NexusAndroid.requestCloudSync==='function')NexusAndroid.requestCloudSync();
    else accessPauseCloud();
  }catch(e){}
},300);

// ── NEXUS v6.7.40 • Retomada automática do Cloud/Histórico ─────────────
let nexusResumeRefreshAt=0;
function nexusForegroundRefresh(){
  const t=Date.now();
  if(t-nexusResumeRefreshAt<700)return;
  nexusResumeRefreshAt=t;
  try{
    const allowed=localStorage.getItem(NEXUS_ACCESS_SESSION_KEY)==='1'&&!!nexusFirebaseAuth?.currentUser;
    if(!allowed){accessPauseCloud();return;}
    if(window.NexusAndroid&&typeof NexusAndroid.startCloud==='function')NexusAndroid.startCloud();
    if(window.NexusAndroid&&typeof NexusAndroid.requestCloudSync==='function')NexusAndroid.requestCloudSync();
  }catch(e){}
  startNexusBrowserLivePolling();
  // Snapshot e histórico são atualizados já no primeiro frame de retorno.
  // Nada de aguardar 180/550 ms para repintar estado, resultado ou placar.
  try{
    cloudHistoryStats=null;
    if(typeof resetHistoryPaging==='function')resetHistoryPaging();
    if(typeof requestMoreHistory==='function')requestMoreHistory();
    if(typeof renderHistory==='function')renderHistory();
  }catch(e){}
}
window.NexusAppResume=nexusForegroundRefresh;

// Radar recebe os snapshots normais da ponte Cloud. Não força requestCloudSync
// em loop: essa chamada também percorre a ponte/autorização e pode reabrir
// "Verificando acesso..." durante uma sessão válida.

document.addEventListener('visibilitychange',()=>{if(!document.hidden)nexusForegroundRefresh();});
window.addEventListener('focus',nexusForegroundRefresh);
window.addEventListener('pageshow',nexusForegroundRefresh);




// ── NEXUS v6.7.20 • Assinatura / Planos ────────────────────────────────
let nexusSubscriptionReturnLocked=false;
function openSubscriptionScreen(){
  const overlay=$('subscriptionOverlay');
  if(!overlay)return;
  nexusSubscriptionReturnLocked=document.body.classList.contains('access-locked');
  overlay.classList.add('open');
  overlay.setAttribute('aria-hidden','false');
  document.body.classList.add('subscription-open');
}
function closeSubscriptionScreen(){
  const overlay=$('subscriptionOverlay');
  if(!overlay)return;
  overlay.classList.remove('open');
  overlay.setAttribute('aria-hidden','true');
  document.body.classList.remove('subscription-open');
}
function subscriptionSelectPlan(plan,price){
  const labels={
    monthly:'Mensal',
    quarterly:'Trimestral',
    annual:'Anual'
  };
  try{
    localStorage.setItem('nexusSelectedPlanV1',JSON.stringify({
      plan:String(plan||''),
      price:Number(price||0),
      selectedAt:Date.now()
    }));
  }catch(e){}
  toast(`Plano ${labels[plan]||plan} selecionado • pagamento será conectado na próxima etapa`);
}

// ── NEXUS v6.6.2 • Access & Trial + Firebase Authentication + Admin ──────
const NEXUS_ACCESS_ACCOUNT_KEY='nexusAccessFirebaseAccountV1';
const NEXUS_ACCESS_TRIAL_PREFIX='nexusAccessTrialV1:';
const NEXUS_ACCESS_SESSION_KEY='nexusAccessFirebaseSessionV1';
let nexusFirebaseAuth=null;
let nexusFirebaseDb=null;
let nexusAuthReady=false;
let nexusIsAdmin=false;
let nexusAdminOverview=null;
let nexusAdminOverviewAt=0;
let nexusAdminOverviewLoading=false;
let nexusBootAwaitCloud=false;
let nexusBootFallbackTimer=null;
function accessSetAuthPending(on){const g=$('accessGate');if(g)g.classList.toggle('auth-pending',!!on)}
function accessFinishBootVisual({hideGate=false}={}){
  const gate=$('accessGate');
  if(gate&&hideGate)gate.classList.add('boot-reveal');
  if(hideGate)accessSetGate(false);
  document.body.classList.remove('nexus-booting');
  if(gate&&hideGate)setTimeout(()=>gate.classList.remove('boot-reveal'),80);
}

function accessAccount(){try{return JSON.parse(localStorage.getItem(NEXUS_ACCESS_ACCOUNT_KEY)||'null')}catch(e){return null}}
function accessTrialKey(uid){return NEXUS_ACCESS_TRIAL_PREFIX+String(uid||'anonymous')}
function accessTrial(){const uid=nexusFirebaseAuth?.currentUser?.uid||accessAccount()?.uid;try{return uid?JSON.parse(localStorage.getItem(accessTrialKey(uid))||'null'):null}catch(e){return null}}
function accessSaveAccount(account){localStorage.setItem(NEXUS_ACCESS_ACCOUNT_KEY,JSON.stringify(account));accessPaintAccount()}
function accessShowView(id){qsa('.access-view').forEach(v=>v.classList.remove('active'));const v=$(id);if(v)v.classList.add('active');const sc=document.querySelector('.access-scroll');if(sc)sc.scrollTop=0}
function accessSwitchPane(mode){
  const login=mode==='login';
  $('accessLoginTab')?.classList.toggle('active',login);$('accessSignupTab')?.classList.toggle('active',!login);
  $('accessLoginPane')?.classList.toggle('active',login);$('accessSignupPane')?.classList.toggle('active',!login);
}
function accessSetGate(open){
  const gate=$('accessGate');if(!gate)return;
  document.body.classList.toggle('access-locked',open);
  gate.classList.toggle('is-hidden',!open);
}
function accessStartCloud(){
  try{if(window.NexusAndroid&&typeof NexusAndroid.setAccessAuthorized==='function')NexusAndroid.setAccessAuthorized(true);}catch(e){}
  try{if(window.NexusAndroid&&typeof NexusAndroid.startCloud==='function')NexusAndroid.startCloud();}catch(e){}
  setTimeout(()=>{try{if(window.NexusAndroid&&typeof NexusAndroid.requestCloudSync==='function')NexusAndroid.requestCloudSync();}catch(e){}},220);
}
function accessPauseCloud(){
  try{if(window.NexusAndroid&&typeof NexusAndroid.setAccessAuthorized==='function')NexusAndroid.setAccessAuthorized(false);}catch(e){}
  try{if(window.NexusAndroid&&typeof NexusAndroid.pauseCloud==='function')NexusAndroid.pauseCloud();}catch(e){}
}
function accessUnlock({silent=false}={}){
  localStorage.setItem(NEXUS_ACCESS_SESSION_KEY,'1');
  // v6.6.6: não libera o Radar antes do primeiro snapshot do Cloud.
  // Evita o flash visual "AGUARDAR" entre a autenticação e a restauração do sinal ativo.
  nexusBootAwaitCloud=true;
  accessSetGate(true);
  accessSetAuthPending(true);
  const txt=$('accessAuthLoading')?.querySelector('.access-auth-text');if(txt)txt.textContent='Sincronizando NEXUS…';
  accessPaintAccount();accessStartCloud();startNexusBrowserLivePolling();
  clearTimeout(nexusBootFallbackTimer);
  // O acesso já foi validado: abre com o último snapshot salvo e sincroniza
  // Radar/históricos em segundo plano, sem aguardar o prefetch inicial.
  nexusBootFallbackTimer=setTimeout(()=>{
    if(!nexusBootAwaitCloud)return;
    nexusBootAwaitCloud=false;accessSetAuthPending(false);
    accessFinishBootVisual({hideGate:true});
    if(txt)txt.textContent='Atualizando dados…';
  },1800);
  setTimeout(()=>{try{drawChart();window.dispatchEvent(new Event('resize'));}catch(e){}},120);
  if(!silent)toast('Acesso liberado • Bem-vindo ao NEXUS');
}
function accessLock(){
  localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);accessPauseCloud();accessSetGate(true);accessShowView('accessHome');accessSwitchPane('login');accessPaintAccount();
}
async function nexusLoadAdminOverview(force=false){
  const row=$('nexusAdminAccountsRow'),total=$('nexusAdminAccountsTotal');
  if(!nexusHasAdminAccess()){
    nexusAdminOverview=null;nexusAdminOverviewAt=0;
    if(row)row.hidden=true;
    if(total)total.textContent='—';
    return null;
  }
  if(row)row.hidden=false;
  if(nexusAdminOverview&&!force&&Date.now()-nexusAdminOverviewAt<30000){
    if(total)total.textContent=Number.isFinite(Number(nexusAdminOverview.accountsTotal))?String(Number(nexusAdminOverview.accountsTotal)):'—';
    return nexusAdminOverview;
  }
  if(nexusAdminOverviewLoading)return nexusAdminOverview;
  nexusAdminOverviewLoading=true;
  if(total)total.textContent='…';
  try{
    if(window.NexusAndroid&&typeof NexusAndroid.getAdminOverview==='function'){
      const raw=await NexusAndroid.getAdminOverview();
      const r=typeof raw==='string'?(()=>{try{return JSON.parse(raw)}catch(e){return null}})():raw;
      if(r?.ok&&r?.admin===true){
        nexusAdminOverview=r;nexusAdminOverviewAt=Date.now();
        if(total)total.textContent=Number.isFinite(Number(r.accountsTotal))?String(Number(r.accountsTotal)):'—';
        return r;
      }
    }
    if(total)total.textContent='—';
    return null;
  }catch(err){
    console.warn('[NEXUS Admin overview]',err);
    if(total)total.textContent='—';
    return null;
  }finally{
    nexusAdminOverviewLoading=false;
  }
}
async function nexusRefreshAdmin(user){
  nexusIsAdmin=false;
  window.NEXUS_IS_ADMIN=false;
  localStorage.removeItem('nexusAdminV1');
  nexusAdminOverview=null;nexusAdminOverviewAt=0;
  if(!user){accessPaintAccount();return false}

  // A verificação administrativa nunca pode bloquear a restauração da sessão.
  // A autorização privilegiada continua sendo validada pelo servidor.
  const withDeadline=(promise,ms,label)=>Promise.race([
    Promise.resolve(promise),
    new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+'_timeout')),ms))
  ]);

  const verifiedEmail=String(user.email||'').trim().toLowerCase();
  const authorizedAdminEmails=new Set(['guilhermeferreira2819@gmail.com','eguedesdelatorre@gmail.com']);
  if(authorizedAdminEmails.has(verifiedEmail)){
    // A identidade administrativa autorizada é suficiente para liberar o app.
    // Uma consulta auxiliar ao Firestore não pode revogar essa autorização
    // quando o documento admins/{uid} ainda não existe ou está desatualizado.
    nexusIsAdmin=true;
    window.NEXUS_IS_ADMIN=true;
    localStorage.setItem('nexusAdminV1','1');
    accessPaintAccount();
    void nexusLoadAdminOverview(true);
    return true;
  }

  // Android bridge pode não existir no navegador; se existir, não pode travar o login.
  try{
    if(window.NexusAndroid&&typeof NexusAndroid.getAdminOverview==='function'){
      const rawOverview=await withDeadline(NexusAndroid.getAdminOverview(),2500,'android_admin');
      const overview=typeof rawOverview==='string'?(()=>{try{return JSON.parse(rawOverview)}catch(e){return null}})():rawOverview;
      if(overview?.ok&&overview?.admin===true){
        nexusIsAdmin=true;window.NEXUS_IS_ADMIN=true;
        localStorage.setItem('nexusAdminV1','1');
        nexusAdminOverview=overview;nexusAdminOverviewAt=Date.now();
        accessPaintAccount();void nexusLoadAdminOverview(false);return true;
      }
    }
  }catch(err){}

  // A API tem prazo curto; indisponibilidade não impede usuário comum de entrar.
  try{
    const idToken=await withDeadline(user.getIdToken(),3500,'firebase_token');
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),4500);
    try{
      const response=await fetch('/web-api/admin/overview',{
        headers:{Authorization:'Bearer '+idToken,'Cache-Control':'no-cache'},
        cache:'no-store',signal:controller.signal
      });
      const overview=await response.json().catch(()=>null);
      if(response.ok&&overview?.ok&&overview?.admin===true){
        nexusIsAdmin=true;window.NEXUS_IS_ADMIN=true;
        localStorage.setItem('nexusAdminV1','1');
        nexusAdminOverview=overview;nexusAdminOverviewAt=Date.now();
        accessPaintAccount();return true;
      }
    }finally{clearTimeout(timer)}
  }catch(err){}

  // Consulta Firestore também é limitada; falha de rede não mantém o gate aberto.
  if(nexusFirebaseDb){
    try{
      const snap=await withDeadline(
        nexusFirebaseDb.collection('admins').doc(user.uid).get(),
        2500,'firestore_admin'
      );
      const data=snap.exists?snap.data():null;
      nexusIsAdmin=!!(data&&data.role==='admin'&&data.active===true);
      window.NEXUS_IS_ADMIN=nexusIsAdmin;
      if(nexusIsAdmin)localStorage.setItem('nexusAdminV1','1');
      accessPaintAccount();
      if(nexusIsAdmin)void nexusLoadAdminOverview(true);
      return nexusIsAdmin;
    }catch(err){}
  }
  accessPaintAccount();
  return nexusIsAdmin;
}
function nexusHasAdminAccess(){return nexusIsAdmin===true}
function accessPaintAccount(){
  const a=accessAccount(),t=accessTrial(),isAdmin=nexusHasAdminAccess();
  const accessType=String(t?.accessType||'').toUpperCase();
  const premium=accessType==='SUBSCRIPTION';
  if($('nexusAccountEmail'))$('nexusAccountEmail').textContent=a?.email||'Conta NEXUS';
  if($('nexusAccountStatus'))$('nexusAccountStatus').textContent=isAdmin?'Administrador • acesso permanente':premium?'Assinatura ativa':(t?.startedAt?'Teste ativado':'Conta autenticada');
  if($('nexusAccountBadge')){
    $('nexusAccountBadge').textContent=isAdmin?'ADMIN':premium?'PREMIUM':(t?.startedAt?'TESTE':'CONTA');
    $('nexusAccountBadge').classList.toggle('is-admin',isAdmin);
  }
  const adminLaunch=$('nxAdminLaunch');if(adminLaunch){adminLaunch.hidden=!isAdmin;adminLaunch.onclick=async()=>{for(let i=0;i<30&&typeof window.NEXUS_ADMIN_OPEN!=='function';i++)await new Promise(r=>setTimeout(r,100));const open=window.NEXUS_ADMIN_OPEN;if(typeof open==='function'){try{await open()}catch(e){console.error('[NEXUS Admin open]',e);toast('Não foi possível abrir o painel: '+(e?.message||'erro de inicialização'))}}else{toast('Módulo administrativo não carregou. Verifique a conexão e tente novamente.')}};}
  const planBox=$('nexusPlanRemaining'),planLabel=$('nexusPlanRemainingLabel'),planDays=$('nexusPlanRemainingDays'),planFill=$('nexusPlanRemainingFill');
  if(planBox&&planLabel&&planDays&&planFill){const end=Number(t?.endsAt||0),start=Number(t?.startedAt||0),now=Date.now(),total=Math.max(1,end-start),remaining=end?Math.max(0,end-now):0;
    if(!isAdmin&&end>0){const days=Math.ceil(remaining/86400000),pct=Math.max(0,Math.min(100,remaining/total*100));planBox.hidden=false;planLabel.textContent=premium?'Plano Premium':'Período de teste';planDays.textContent=days===1?'1 dia restante':days+' dias restantes';planFill.style.width=pct.toFixed(1)+'%';planFill.style.background=days<=3?'#f59e0b':'var(--green)';}
    else if(isAdmin){planBox.hidden=false;planLabel.textContent='Acesso administrativo';planDays.textContent='Permanente';planFill.style.width='100%';}else planBox.hidden=true;}
  const clearBtn=$('clearHistory');if(clearBtn){clearBtn.hidden=true;clearBtn.disabled=true;}
  const adminAccountsRow=$('nexusAdminAccountsRow');if(adminAccountsRow)adminAccountsRow.hidden=!isAdmin;
  if(!isAdmin&&$('nexusAdminAccountsTotal'))$('nexusAdminAccountsTotal').textContent='—';
  if(isAdmin&&nexusAdminOverview&&$('nexusAdminAccountsTotal')){
    $('nexusAdminAccountsTotal').textContent=Number.isFinite(Number(nexusAdminOverview.accountsTotal))?String(Number(nexusAdminOverview.accountsTotal)):'—';
  }
  if(a?.email&&$('accessLoginEmail')&&!$('accessLoginEmail').value)$('accessLoginEmail').value=a.email;
}
function accessOpenTrial(){
  if(nexusHasAdminAccess()){accessUnlock();return}
  const a=accessAccount();
  if($('accessTrialAccount'))$('accessTrialAccount').textContent=a?.email?`${a.email} • conta pronta para ativação.`:'Conta pronta para ativação.';
  accessShowView('accessTrial');
}
function firebaseErrorMessage(err){
  const code=String(err?.code||'');
  const map={
    'auth/email-already-in-use':'Este e-mail já possui uma conta.',
    'auth/invalid-email':'Digite um e-mail válido.',
    'auth/weak-password':'Use uma senha com pelo menos 6 caracteres.',
    'auth/invalid-credential':'E-mail ou senha incorretos.',
    'auth/user-not-found':'Conta não encontrada.',
    'auth/wrong-password':'E-mail ou senha incorretos.',
    'auth/too-many-requests':'Muitas tentativas. Tente novamente mais tarde.',
    'auth/network-request-failed':'Sem conexão com a internet.',
    'auth/operation-not-allowed':'Ative E-mail/Senha no Firebase Authentication.'
  };
  return map[code]||String(err?.message||'Não foi possível concluir a autenticação.');
}
function accessRequireFirebase(){
  if(nexusFirebaseAuth)return true;
  toast('Firebase ainda não configurado. Preencha o firebase-config.js.');
  return false;
}
async function accessCreateAccount(){
  const name=$('accessSignupName')?.value.trim()||'',email=($('accessSignupEmail')?.value.trim()||'').toLowerCase();
  const pass=$('accessSignupPassword')?.value||'',confirm=$('accessSignupConfirm')?.value||'';
  if(!name||!email||!pass||!confirm){toast('Preencha todos os campos.');return}
  if(!/^\S+@\S+\.\S+$/.test(email)){toast('Digite um e-mail válido.');return}
  if(pass.length<6){toast('Use uma senha com pelo menos 6 caracteres.');return}
  if(pass!==confirm){toast('As senhas não coincidem.');return}
  if(!accessRequireFirebase())return;
  const previous=accessAccount();
  if(previous?.uid||previous?.email){toast('Este aparelho já possui uma conta NEXUS. Entre com a conta existente ou recupere a senha.');accessSwitchPane('login');return}
  try{
    const cred=await nexusFirebaseAuth.createUserWithEmailAndPassword(email,pass);
    if(name&&cred.user)await cred.user.updateProfile({displayName:name});
    const idToken=await cred.user.getIdToken();
    if(window.NexusAndroid&&typeof NexusAndroid.setCloudAuthToken==='function')NexusAndroid.setCloudAuthToken(idToken);
    const binding=await nexusBindCurrentAccount();
    if(!binding.ok){
      if(binding.error==='secondary_account_not_allowed'){
        try{await cred.user.delete()}catch(e){try{await nexusFirebaseAuth.signOut()}catch(_){} }
        toast('Este aparelho já está vinculado a outra conta NEXUS. Entre na conta original ou recupere a senha.');accessSwitchPane('login');return;
      }
      if(binding.error==='account_device_limit_reached'){
        try{await cred.user.delete()}catch(e){try{await nexusFirebaseAuth.signOut()}catch(_){} }
        toast('Esta conta atingiu o limite de dispositivos permitidos.');accessSwitchPane('login');return;
      }
      toast('Não foi possível validar o aparelho agora. Verifique a internet e tente entrar novamente.');return;
    }
    accessSaveAccount({uid:cred.user.uid,name,email:cred.user.email||email,createdAt:Date.now()});
    localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);
    if($('accessLoginEmail'))$('accessLoginEmail').value=email;
    if($('accessLoginPassword'))$('accessLoginPassword').value='';
    accessOpenTrial();toast('Conta criada • teste ainda não iniciado');
  }catch(err){toast(firebaseErrorMessage(err))}
}
let nexusAccountBindResolver=null;
function nexusBindCurrentAccount(){
  return new Promise(resolve=>{
    if(!window.NexusAndroid||typeof NexusAndroid.bindAccountSecure!=='function'){resolve({ok:false,error:'secure_version_required'});return}
    nexusAccountBindResolver=resolve;
    NexusAndroid.bindAccountSecure();
    setTimeout(()=>{if(nexusAccountBindResolver===resolve){nexusAccountBindResolver=null;resolve({ok:false,error:'timeout'})}},15000);
  });
}
window.NexusAccountBindResult=function(raw){
  let result={ok:false,error:'invalid_response'};
  try{result=typeof raw==='string'?JSON.parse(raw):raw||result}catch(e){}
  const done=nexusAccountBindResolver;nexusAccountBindResolver=null;if(done){done(result);return}
  if(result.error==='secondary_account_not_allowed'||result.error==='account_device_limit_reached'){
    localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);accessPauseCloud();accessSetGate(true);accessSwitchPane('login');
    try{if(nexusFirebaseAuth)nexusFirebaseAuth.signOut()}catch(e){}
    toast(result.error==='account_device_limit_reached'?'Esta conta atingiu o limite de dispositivos permitidos.':'Este aparelho pertence a outra conta NEXUS. Entre na conta original ou recupere a senha.');
  }
};
async function accessLogin(){
  const email=($('accessLoginEmail')?.value.trim()||'').toLowerCase(),pass=$('accessLoginPassword')?.value||'';
  if(!email||!pass){toast('Digite seu e-mail e sua senha.');return}
  if(!accessRequireFirebase())return;
  try{
    const persistence=firebase.auth.Auth.Persistence.LOCAL;
    await nexusFirebaseAuth.setPersistence(persistence);
    const cred=await nexusFirebaseAuth.signInWithEmailAndPassword(email,pass);
    accessSaveAccount({uid:cred.user.uid,name:cred.user.displayName||'',email:cred.user.email||email});
    if($('accessLoginPassword'))$('accessLoginPassword').value='';
    const isAdmin=await nexusRefreshAdmin(cred.user);
    if(isAdmin){accessUnlock();toast('Administrador autenticado • acesso permanente');return}
    const t=accessTrial();
    try{if(window.NexusAndroid&&typeof NexusAndroid.checkTrialSecure==='function')NexusAndroid.checkTrialSecure();}catch(e){}
    localStorage.setItem(NEXUS_ACCESS_SESSION_KEY,'1');
    if(!t?.startedAt||t?.server!==true){accessOpenTrial();toast('Conta autenticada • validando acesso no servidor');return}
    if(t.endsAt&&Date.now()>=t.endsAt){localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);accessSetGate(true);openSubscriptionScreen();toast('Seu período grátis terminou • escolha um plano para continuar');return}
    accessUnlock();
  }catch(err){toast(firebaseErrorMessage(err))}
}
async function accessForgotPassword(){
  const email=($('accessLoginEmail')?.value.trim()||'').toLowerCase();
  if(!email){toast('Digite seu e-mail primeiro.');return}
  if(!accessRequireFirebase())return;
  try{await nexusFirebaseAuth.sendPasswordResetEmail(email);toast('E-mail de recuperação enviado.')}catch(err){toast(firebaseErrorMessage(err))}
}
function nexusSecureTrialResult(raw){
  try{
    const r=typeof raw==='string'?JSON.parse(raw):raw||{};
    if(r.ok&&r.startedAt){
      const u=nexusFirebaseAuth?.currentUser;if(u)localStorage.setItem(accessTrialKey(u.uid),JSON.stringify({uid:u.uid,startedAt:Number(r.startedAt),endsAt:Number(r.endsAt||0),server:true}));
      accessPaintAccount();accessShowView('accessActivated');toast('Teste de 2 dias ativado com segurança.');return;
    }
    if(r.error==='trial_already_used'||r.error==='trial_already_used_account'){toast('O teste grátis deste dispositivo/conta já foi utilizado.');return}
    toast('Não foi possível ativar o teste agora. Tente novamente.');
  }catch(e){toast('Não foi possível validar o teste.');}
}
window.NexusSecureTrialResult=nexusSecureTrialResult;
function nexusSecureTrialStatus(raw){
  try{
    const r=typeof raw==='string'?JSON.parse(raw):raw||{};
    const u=nexusFirebaseAuth?.currentUser;
    if(!u)return;
    if(nexusHasAdminAccess()){accessUnlock({silent:true});return}

    if(r.ok&&(r.active===true||r.accessAllowed===true)){
      const accessType=String(r.accessType||'TRIAL').toUpperCase();
      const startedAt=Number(r.startedAt||Date.now());
      const endsAt=Number(r.endsAt||0);
      localStorage.setItem(accessTrialKey(u.uid),JSON.stringify({uid:u.uid,startedAt,endsAt,server:true,accessType}));
      localStorage.setItem(NEXUS_ACCESS_SESSION_KEY,'1');
      accessPaintAccount();
      accessUnlock({silent:true});
      return;
    }

    const expired=Boolean(r.consumed)||(Number(r.endsAt||0)>0&&Date.now()>=Number(r.endsAt));
    const t=accessTrial();
    if(t?.server===true)localStorage.removeItem(accessTrialKey(u.uid));
    localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);
    accessPauseCloud();accessSetGate(true);accessSetAuthPending(false);

    if(expired||String(r.accessType||'').toUpperCase()==='EXPIRED'){
      openSubscriptionScreen();
      toast('Seu acesso terminou • escolha um plano para continuar');
    }else{
      accessOpenTrial();
    }
  }catch(e){
    localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);
    accessPauseCloud();accessSetGate(true);
  }
}
window.NexusSecureTrialStatus=nexusSecureTrialStatus;
function accessActivateTrial(){
  if(nexusHasAdminAccess()){accessUnlock();toast('Conta administradora • acesso permanente');return}
  const user=nexusFirebaseAuth?.currentUser;
  if(!user){toast('Entre na sua conta antes de ativar o teste.');accessShowView('accessHome');accessSwitchPane('login');return}
  const existing=accessTrial();
  if(existing?.startedAt){accessShowView('accessActivated');return}
  if(window.NexusAndroid&&typeof NexusAndroid.activateTrialSecure==='function'){
    toast('Validando dispositivo…');NexusAndroid.activateTrialSecure();return;
  }
  toast('Versão segura do NEXUS necessária para ativar o teste.');
}

async function accessLogout(){
  try{if(window.NexusAndroid&&typeof NexusAndroid.endCloudSession==='function')await NexusAndroid.endCloudSession()}catch(e){}
  nexusIsAdmin=false;window.NEXUS_IS_ADMIN=false;localStorage.removeItem('nexusAdminV1');
  nexusAdminOverview=null;nexusAdminOverviewAt=0;
  try{if(nexusFirebaseAuth)await nexusFirebaseAuth.signOut()}catch(e){}
  accessLock();toast('Sessão encerrada');
}
function accessInitFirebase(){
  try{
    if(!window.firebase)throw new Error('SDK do Firebase não carregou.');
    const cfg=window.NEXUS_FIREBASE_CONFIG;
    if(!cfg||!cfg.apiKey||String(cfg.apiKey).includes('COLE_'))throw new Error('Firebase ainda não configurado.');
    if(!firebase.apps.length)firebase.initializeApp(cfg);
    nexusFirebaseAuth=firebase.auth();
    nexusFirebaseDb=firebase.firestore();
    let authBootstrapFinished=false;
    // Limite absoluto: o callback pode iniciar e depois ficar preso em uma ponte/API.
    // Nesse caso, mostrar o formulário de login é seguro; não concede sessão.
    const authFlowWatchdog=setTimeout(()=>{
      if(!document.body.classList.contains('access-locked'))return;
      accessSetAuthPending(false);
      accessSetGate(true);
      accessShowView('accessHome');
      accessSwitchPane('login');
      accessFinishBootVisual({hideGate:false});
      const txt=$('accessAuthLoading')?.querySelector('.access-auth-text');
      if(txt)txt.textContent='Conecte-se para continuar';
      console.warn('[NEXUS Firebase] autenticação excedeu o tempo limite; formulário liberado sem conceder acesso');
    },15000);
    const authBootstrapWatchdog=setTimeout(()=>{
      if(authBootstrapFinished)return;
      // Nunca deixar todos os clientes presos na tela de carregamento se o
      // Firebase demorar para restaurar a sessão. Isto só revela o login;
      // não concede acesso nem ignora a autenticação.
      accessSetAuthPending(false);
      accessSetGate(true);
      accessShowView('accessHome');
      accessSwitchPane('login');
      accessFinishBootVisual({hideGate:false});
      const txt=$('accessAuthLoading')?.querySelector('.access-auth-text');
      if(txt)txt.textContent='Conecte-se para continuar';
    },8000);
    nexusFirebaseAuth.onAuthStateChanged(async user=>{
      nexusAuthReady=true;
      authBootstrapFinished=true;
      clearTimeout(authBootstrapWatchdog);
      try{
        if(user){
          accessSaveAccount({uid:user.uid,name:user.displayName||'',email:user.email||''});
          try{
            // getIdToken pode ficar pendente durante falha de rede do Firebase.
            // Limite a espera para não bloquear a inicialização de todos os clientes.
            const idToken=await Promise.race([
              user.getIdToken(),
              new Promise(resolve=>setTimeout(()=>resolve(null),3000))
            ]);
            if(idToken&&window.NexusAndroid&&typeof NexusAndroid.setCloudAuthToken==='function')NexusAndroid.setCloudAuthToken(idToken);
            if(window.NexusAndroid&&typeof NexusAndroid.bindAccountSecure==='function')NexusAndroid.bindAccountSecure();
            if(idToken)setTimeout(()=>syncCloudStrategy(),120);
            nexusStartCloudTokenRefresh(user);
          }catch(e){}
          const isAdmin=await nexusRefreshAdmin(user);
          const t=accessTrial();
          if(isAdmin){accessUnlock({silent:true});return}
          try{if(window.NexusAndroid&&typeof NexusAndroid.checkTrialSecure==='function')NexusAndroid.checkTrialSecure();}catch(e){}
          if(localStorage.getItem(NEXUS_ACCESS_SESSION_KEY)==='1'&&t?.startedAt&&t?.server===true&&(!t.endsAt||Date.now()<t.endsAt))accessUnlock({silent:true});
          else{
            accessPauseCloud();accessSetGate(true);accessSetAuthPending(false);
            accessFinishBootVisual({hideGate:false});
          }
        }else{
          try{if(window.NexusAndroid&&typeof NexusAndroid.setCloudAuthToken==='function')NexusAndroid.setCloudAuthToken('')}catch(e){}
          nexusIsAdmin=false;window.NEXUS_IS_ADMIN=false;localStorage.removeItem('nexusAdminV1');
          localStorage.removeItem(NEXUS_ACCESS_SESSION_KEY);accessPauseCloud();accessSetGate(true);accessPaintAccount();
          accessSetAuthPending(false);accessFinishBootVisual({hideGate:false});
        }
      }finally{
        clearTimeout(authFlowWatchdog);
        if(!nexusBootAwaitCloud)accessSetAuthPending(false);
      }
    });
  }catch(err){
    nexusAuthReady=true;nexusFirebaseAuth=null;nexusFirebaseDb=null;accessPauseCloud();accessSetGate(true);accessSetAuthPending(false);
    accessFinishBootVisual({hideGate:false});
    console.warn('[NEXUS Firebase]',err);
  }
}
let nexusCloudTokenRefreshTimer=null;
function nexusStartCloudTokenRefresh(user){
  if(nexusCloudTokenRefreshTimer)clearInterval(nexusCloudTokenRefreshTimer);
  if(!user)return;
  nexusCloudTokenRefreshTimer=setInterval(async()=>{
    try{
      const token=await user.getIdToken();
      if(window.NexusAndroid&&typeof NexusAndroid.setCloudAuthToken==='function')NexusAndroid.setCloudAuthToken(token);
      setTimeout(()=>syncCloudStrategy(),120);
    }catch(e){}
  },45*60*1000);
}
function accessInit(){
  const gate=$('accessGate');if(!gate)return;
  accessPaintAccount();accessPauseCloud();accessSetGate(true);accessSetAuthPending(true);accessShowView('accessHome');
  qsa('.access-eye').forEach(btn=>btn.addEventListener('click',()=>{const input=$(btn.dataset.password);if(input)input.type=input.type==='password'?'text':'password'}));
  $('accessLoginTab')?.addEventListener('click',()=>accessSwitchPane('login'));
  $('accessSignupTab')?.addEventListener('click',()=>accessSwitchPane('signup'));
  $('accessGoSignup')?.addEventListener('click',()=>accessSwitchPane('signup'));
  $('accessTrialSignupBtn')?.addEventListener('click',()=>{accessShowView('accessHome');accessSwitchPane('signup');setTimeout(()=>$('accessSignupName')?.focus(),80);});
  $('accessGoLogin')?.addEventListener('click',()=>accessSwitchPane('login'));
  $('accessCreateBtn')?.addEventListener('click',accessCreateAccount);
  $('accessLoginBtn')?.addEventListener('click',accessLogin);
  $('accessForgot')?.addEventListener('click',accessForgotPassword);
  $('accessTrialBack')?.addEventListener('click',()=>{accessShowView('accessHome');accessSwitchPane('signup')});
  $('accessTrialLogin')?.addEventListener('click',()=>{accessShowView('accessHome');accessSwitchPane('login')});
  $('accessActivateTrial')?.addEventListener('click',accessActivateTrial);
  $('accessViewPlans')?.addEventListener('click',openSubscriptionScreen);
  $('manageSubscriptionBtn')?.addEventListener('click',openSubscriptionScreen);
  $('subscriptionBack')?.addEventListener('click',closeSubscriptionScreen);
  $('subscriptionOverlay')?.addEventListener('click',e=>{if(e.target===$('subscriptionOverlay'))closeSubscriptionScreen()});
  qsa('.subscription-plan-btn').forEach(btn=>btn.addEventListener('click',()=>subscriptionSelectPlan(btn.dataset.plan,btn.dataset.price)));
  $('accessEnterApp')?.addEventListener('click',()=>accessUnlock());
  $('nexusLogoutBtn')?.addEventListener('click',accessLogout);
  ['accessLoginEmail','accessLoginPassword'].forEach(id=>$(id)?.addEventListener('keydown',e=>{if(e.key==='Enter')accessLogin()}));
  accessInitFirebase();
}
accessInit();


