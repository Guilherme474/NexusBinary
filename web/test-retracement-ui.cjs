const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
function harness(){
 const source=fs.readFileSync(process.env.RETRACEMENT_UI_SOURCE||path.join(__dirname,'app.js'),'utf8');
 const section=source.slice(source.indexOf('let currentStructure=null;'),source.indexOf('\nfunction applyCloudLiveView',source.indexOf('let currentStructure=null;')));
 const el=()=>({children:[],textContent:'',style:{},classList:{add(){}},append(...a){this.children.push(...a)},appendChild(a){this.children.push(a)},replaceChildren(){this.children=[]}}),nodes=new Map(['structureCards','structureStatus','retracementHistory'].map(k=>[k,el()]));
 const ctx={selectedTimeframe:'M1',serverNow:()=>1800000000000,$:id=>nodes.get(id),document:{createElement:el},setInterval(){},Date,Number,Set};vm.createContext(ctx);vm.runInContext(section,ctx);return {ctx,nodes,text:n=>n.textContent+' '+n.children.map(x=>h.text(x)).join(' ')};
}
let h;
test('watch rate visible with duration after touch; history includes market/touch/date and no duplicate cards',()=>{
 h=harness();h.ctx.payload={timeframe:'M1',marketMode:'BOTH',generatedAt:1800000000000,alerts:[{id:'a',asset:'AUD/USD',timeframe:'M1',direction:'CALL',price:0.650001,kind:'SUPPORT',status:'WATCH',expiryAt:null}],retracementHistory:[{asset:'AUD/USD',timeframe:'M1',isOtc:false,direction:'CALL',price:.65,touchedAt:1799999950000,expiryAt:1800000000000,status:'WIN'}]};
 vm.runInContext('renderStructureAlerts(payload)',h.ctx);let text=h.text(h.nodes.get('structureCards'));assert(text.includes('AGUARDANDO TOQUE'));assert(text.includes('3 min após o toque'));assert(!text.includes('Fechamento da vela do toque'));assert(!text.includes('Janela'));assert(!text.includes('Resistência'));assert(text.includes('CALL'));assert(text.includes('0,650001'));const hist=h.text(h.nodes.get('retracementHistory'));assert(hist.includes('Toque'));assert(hist.includes('Mercado'));assert(hist.includes('DIA'));
 vm.runInContext('renderStructureAlerts()',h.ctx);assert.equal(h.nodes.get('structureCards').children.length,1);
 h.ctx.payload.alerts[0].status='TOUCHED';h.ctx.payload.alerts[0].expiryAt=1800000060000;vm.runInContext('renderStructureAlerts(payload)',h.ctx);assert(h.text(h.nodes.get('structureCards')).includes('TOCOU NA TAXA'));
 h.ctx.selectedTimeframe='M5';h.ctx.payload.timeframe='M5';h.ctx.payload.alerts[0].timeframe='M5';h.ctx.payload.alerts[0].status='WATCH';vm.runInContext('renderStructureAlerts(payload)',h.ctx);assert(!h.text(h.nodes.get('structureCards')).includes('15 min · fechamento da 3ª vela M5'));assert(h.text(h.nodes.get('structureCards')).includes('10 min após o toque'));
});

