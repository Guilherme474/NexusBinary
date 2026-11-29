// Prova: linhas removidas do Cloud (3 LOSS M1 OTC de 2026-11-29) não aparecem na lista,
// mesmo quando existem cópias em localStorage / estado em memória / cache de visão,
// enquanto WINs, outros LOSS e LOSS futuros permanecem.
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(__dirname+'/app.js','utf8');
const seg=(a,b)=>{const i=source.indexOf(a);assert(i>=0,'missing '+a);const j=source.indexOf(b,i);assert(j>i,'missing '+b);return source.slice(i,j)};

const store=new Map();
const ctx={assert,console,Date,Intl,Map,Set,Math,JSON,Number,String,Array,Object,Boolean,
  localStorage:{getItem:k=>store.has(k)?store.get(k):null,setItem:(k,v)=>store.set(k,String(v)),removeItem:k=>store.delete(k)},
  selectedTimeframe:'M1',selectedRecovery:'NONE',demoMode:false,nexusOperation:null,activeSignal:null,lastCloudRawSnapshot:null,
  priceActionHistoryResetAt:0,historyMarketFilter:'ALL',historySelectedDate:'2026-11-29',cloudTodayKey:'2026-11-29',
  cloudPagedHistory:[],cloudHistoryPageOffset:0,cloudHistoryPageTotal:0,cloudHistoryHasMore:false,cloudHistoryPageLoading:true,
  cloudHistoryPageLoadedOnce:false,cloudHistoryStats:null,cloudHistoryDays:[],cloudStatsMatrix:null,cloudStatsScope:null,
  cloudHistoryViewCache:new Map(),NOW:Date.parse('2026-11-29T05:00:00-03:00'),
  serverNow:()=>ctx.NOW,marketMode:()=>'OTC',$:()=>null,toast(){},renderHistory(){},syncHistoryDateUi(){},
  cloudHistoryRow:x=>x,requestMoreHistory(){},
  historyViewKey:()=>'k',syncCloudStrategy(){}};
ctx.window=ctx;vm.createContext(ctx);
vm.runInContext([
  seg('function getDemoHistory','function upsert('),
  seg('function projectHistoryForRecovery','function currentCloudStats('),
  seg('function mergedRealHistory','function resetHistoryPaging'),
  'function saveHistoryViewCache(){}',
  'window.NexusCloud={'+seg('  onHistoryPage(payload){','  onStatus(payload){')+'};'
].join('\n'),ctx);

const at=(hhmm)=>Date.parse(`2026-11-29T${hhmm}:00-03:00`);
const mk=(id,hhmm,asset,direction,result,extra={})=>({id,asset,direction,timeframe:'M1',market:'OTC',isOtc:true,profileKey:'M1:OTC',
  result,entryAt:at(hhmm),createdAt:at(hhmm)-5000,direct:{entryAt:at(hhmm),expiryAt:at(hhmm)+60000,result:result==='LOSS'?'LOSS':'WIN',timeframe:'M1'},...extra});
const removed=[
  mk('OP-M1:OTC-1795924080000','00:48','CAD/JPY-OTC','PUT','LOSS'),
  mk('OP-M1:OTC-1795923360000','00:36','AUD/NZD-OTC','CALL','LOSS'),
  mk('OP-M1:OTC-1795922640000','00:24','AUD/CAD-OTC','PUT','LOSS')];
const kept=[
  mk('OP-M1:OTC-1795923840000','00:44','CAD/CHF-OTC','CALL','WIN_DIRECT'),
  mk('OP-M1:OTC-1795924320000','00:52','CHF/JPY-OTC','CALL','WIN_DIRECT'),
  mk('OP-M1:OTC-1795923600000','00:40','AUD/USD-OTC','PUT','WIN_G1'),
  mk('OP-M1:OTC-1795922400000','00:20','USD/ZAR-OTC','CALL','WIN_G1'),
  mk('OP-M1:OTC-1795922880000','00:28','AUD/CHF-OTC','CALL','WIN_G1'),
  mk('OP-M1:OTC-1795925000000','00:55','EUR/USD-OTC','PUT','WIN_DIRECT')];
const ids=rows=>Array.from(rows,r=>String(r.id));
const rendered=()=>vm.runInContext('mergedRealHistory()',ctx);
const page=(rows,extra={})=>({offset:0,date:'2026-11-29',rows,hasMore:false,total:rows.length,stats:{},...extra});

// 1) Cópias antigas em localStorage + estado em memória + cache de visão.
store.set('nexusHistoryRealV3',JSON.stringify([...removed,...kept]));
ctx.cloudPagedHistory=[...removed,...kept];
ctx.cloudHistoryViewCache.set('k',{rows:[...removed,...kept]});
assert.deepEqual(ids(rendered()).filter(id=>removed.some(r=>r.id===id)),[],'3 IDs removidos nunca são renderizados (tombstone por ID)');
assert.equal(rendered().length,kept.length,'WINs e demais registros permanecem');
assert(!JSON.parse(store.get('nexusHistoryRealV3')).some(r=>removed.some(x=>x.id===r.id)),'localStorage é limpo');

// 2) Reconciliação genérica: o Cloud devolve a página 0 sem essas linhas; um LOSS antigo
//    que o Cloud não lista mais (ID não conhecido pelo cliente) também é descartado.
const ghost=mk('OP-M1:OTC-1795923000000','00:30','GBP/USD-OTC','CALL','LOSS');
const lossKept=mk('OP-M1:OTC-1795923480000','00:38','EUR/JPY-OTC','PUT','LOSS');
store.set('nexusHistoryRealV3',JSON.stringify([ghost,lossKept,...kept]));
ctx.cloudPagedHistory=[ghost,lossKept,...kept];
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:page([lossKept,...kept])}));
assert(!ids(rendered()).includes(ghost.id),'LOSS finalizado ausente do Cloud é reconciliado');
assert(!ids(JSON.parse(store.get('nexusHistoryRealV3'))).includes(ghost.id),'removido também do localStorage');
assert(ids(rendered()).includes(lossKept.id),'LOSS presente no Cloud permanece');
for(const k of kept)assert(ids(rendered()).includes(k.id),'WIN permanece '+k.id);

// 3) LOSS futuro/recente (ainda não arquivado) e linha ativa não são escondidos.
const futureLoss=mk('OP-M1:OTC-1795926000000','00:58','NZD/USD-OTC','PUT','LOSS',{finalizedAt:ctx.NOW-30000,direct:{entryAt:at('00:58'),expiryAt:ctx.NOW-60000,result:'LOSS'}});
const olderUnknown=mk('OP-M1:OTC-1795926300000','04:00','USD/CHF-OTC','CALL','LOSS');
store.set('nexusHistoryRealV3',JSON.stringify([futureLoss,...kept]));
ctx.cloudPagedHistory=[futureLoss,...kept];
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:page(kept)}));
assert(ids(rendered()).includes(futureLoss.id),'LOSS recém-finalizado (dentro da janela de graça) não some');
// o Cloud passa a listar um LOSS novo: ele aparece
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:page([olderUnknown,...kept])}));
assert(ids(rendered()).includes(olderUnknown.id),'novo LOSS vindo do Cloud é exibido');

// 4) Páginas seguintes (offset>0) e erros nunca apagam nada; hasMore protege linhas mais antigas.
const before=ids(rendered()).length;
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:{...page([]),offset:250}}));
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:{error:'network',rows:[]}}));
assert.equal(ids(rendered()).length,before,'offset>0 e erro não removem linhas');
store.set('nexusHistoryRealV3',JSON.stringify([ghost,...kept]));ctx.cloudPagedHistory=[ghost,...kept];
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:page([kept[1]],{hasMore:true})}));
assert(ids(rendered()).includes(ghost.id),'com hasMore, linhas mais antigas que a página não são descartadas');

// 5) Outra data/mercado não é tocada.
const other=mk('OP-M1:OTC-1795836000000','00:00','USD/JPY-OTC','PUT','LOSS',{entryAt:at('00:00')-86400000,direct:{entryAt:at('00:00')-86400000,expiryAt:at('00:00')-86400000+60000,result:'LOSS'}});
store.set('nexusHistoryRealV3',JSON.stringify([other,...kept]));ctx.cloudPagedHistory=[];
vm.runInContext('window.NexusCloud.onHistoryPage(P)',Object.assign(ctx,{P:page(kept)}));
assert(JSON.parse(store.get('nexusHistoryRealV3')).some(r=>r.id===other.id),'outra data permanece no localStorage');
console.log('PASS: 3 IDs removidos não aparecem; WINs, LOSS atuais/futuros, outras datas e páginas seguintes preservados; localStorage e memória reconciliados');
