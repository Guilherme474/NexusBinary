/* NEXUS Trading Manager • Progressão de Banca */
(()=>{
 const $=id=>document.getElementById(id);
 const money=(n,c)=>{
  const currency=['BRL','USD','EUR'].includes(String(c||'').toUpperCase())?String(c).toUpperCase():'BRL';
  return new Intl.NumberFormat('pt-BR',{style:'currency',currency}).format(Number(n)||0);
 };
 const state={config:{initial:1000,currency:'BRL',goal:3,days:30,mode:'conservative'}};
 const cfgKey=()=> 'nexusTradingManagerProjectionV2:'+((typeof nexusFirebaseAuth!=='undefined'&&nexusFirebaseAuth?.currentUser?.uid)||'local');
 function load(){
  try{
   const v=JSON.parse(localStorage.getItem(cfgKey())||'null');
   if(!v||typeof v!=='object')return;
   if(Number.isFinite(Number(v.initial))&&Number(v.initial)>0)state.config.initial=Number(v.initial);
   if(['BRL','USD','EUR'].includes(String(v.currency||'').toUpperCase()))state.config.currency=String(v.currency).toUpperCase();
   if(Number.isFinite(Number(v.goal))&&Number(v.goal)>=0)state.config.goal=Number(v.goal);
   if(Number.isFinite(Number(v.days))&&Number(v.days)>=1)state.config.days=Math.min(1000,Math.floor(Number(v.days)));
   if(['conservative','aggressive'].includes(v.mode))state.config.mode=v.mode;
  }catch(e){}
 }
 function save(){try{localStorage.setItem(cfgKey(),JSON.stringify(state.config))}catch(e){}}
 function configRead(){
  const initial=Number($('tmInitial').value),goal=Number($('tmGoal').value),days=Number($('tmDays').value);
  state.config.initial=Number.isFinite(initial)&&initial>0?initial:.01;
  state.config.currency=$('tmCurrency').value;
  state.config.goal=Number.isFinite(goal)&&goal>=0?Math.min(100,goal):0;
  state.config.days=Number.isFinite(days)&&days>=1?Math.min(1000,Math.floor(days)):1;
  save();
 }
 function configPaint(){
  const c=state.config;
  $('tmInitial').value=c.initial;$('tmCurrency').value=c.currency;$('tmGoal').value=c.goal;$('tmDays').value=c.days;
  modePaint();
 }
 function modePaint(){
  document.querySelectorAll('[data-tm-mode]').forEach(btn=>{
   const selected=btn.dataset.tmMode===state.config.mode;
   btn.classList.toggle('selected',selected);btn.setAttribute('aria-pressed',String(selected));
  });
 }
 function projection(){
  configRead();
  const c=state.config,initial=c.initial,rate=c.goal/100,days=c.days;
  const aggressive=c.mode==='aggressive',stages=aggressive?2:4,entriesPerStage=aggressive?2:6,totalEntries=stages*entriesPerStage;
  const dailyTarget=initial*rate,stageTarget=dailyTarget/stages,entryTarget=stageTarget/entriesPerStage,estimatedStake=entryTarget/.85;
  const final=initial*Math.pow(1+rate,days),gain=final-initial;
  $('tmStageHeading').textContent=aggressive?'Meta por período (2x)':'Meta por etapa (4x)';
  $('tmEntryHeading').textContent='Lucro por entrada ('+totalEntries+'x)';
  $('tmProjectionResult').innerHTML=
   '<div><span>BANCA INICIAL</span><b>'+money(initial,c.currency)+'</b></div>'+
   '<div><span>BANCA PROJETADA</span><b class="positive">'+money(final,c.currency)+'</b></div>'+
   '<div><span>META POR '+(aggressive?'PERÍODO':'ETAPA')+'</span><b>'+money(stageTarget,c.currency)+'</b></div>'+
   '<div><span>LUCRO POR ENTRADA</span><b>'+money(entryTarget,c.currency)+'</b></div>'+
   '<div><span>ENTRADA ESTIMADA • 85%</span><b>'+money(estimatedStake,c.currency)+'</b></div>'+
   '<div><span>LUCRO PROJETADO</span><b class="positive">+'+money(gain,c.currency)+'</b></div>';
  let balance=initial,rows='';
  for(let day=1;day<=days;day++){
   const dayStart=balance,dayProfit=dayStart*rate,perStage=dayProfit/stages,perEntry=perStage/entriesPerStage;
   balance=dayStart+dayProfit;
   rows+='<tr><td>'+day+'</td><td>'+money(dayStart,c.currency)+'</td><td>'+money(perStage,c.currency)+'</td><td>'+money(perEntry,c.currency)+'</td><td class="positive">'+money(balance,c.currency)+'</td><td class="positive">+'+money(balance-initial,c.currency)+'</td></tr>';
  }
  $('tmProjectionRows').innerHTML=rows;
 }
 const journalState={records:[]};
 const journalKey=()=> 'nexusTradingJournalV1:'+((typeof nexusFirebaseAuth!=='undefined'&&nexusFirebaseAuth?.currentUser?.uid)||'local');
 const journalMoney=n=>money(n,state.config.currency);
 const journalEscape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const journalToday=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
 function journalLoad(){
  try{const v=JSON.parse(localStorage.getItem(journalKey())||'[]');journalState.records=Array.isArray(v)?v.filter(x=>x&&/^\d{4}-\d{2}-\d{2}$/.test(x.date)).map(x=>({date:x.date,status:['operated','stop-win','stop-loss','no-trade'].includes(x.status)?x.status:'operated',profit:Math.max(0,Number(x.profit)||0),loss:Math.max(0,Number(x.loss)||0),operations:Math.max(0,Math.floor(Number(x.operations)||0)),note:String(x.note||'').slice(0,180)})):[]}catch(e){journalState.records=[]}
 }
 function journalPersist(){try{localStorage.setItem(journalKey(),JSON.stringify(journalState.records));return true}catch(e){toast('Não foi possível salvar no dispositivo. Verifique o espaço disponível.');return false}}
 function journalStatusLabel(s){return ({operated:'Operou', 'stop-win':'STOP WIN','stop-loss':'STOP LOSS','no-trade':'Sem operação'})[s]||'Operou'}
 function journalPaint(){
  const month=$('tmJournalMonth')?.value||journalToday().slice(0,7);
  const rows=journalState.records.slice().sort((a,b)=>b.date.localeCompare(a.date));
  const filtered=rows.filter(r=>r.date.startsWith(month));
  const sum=(list,k)=>list.reduce((n,r)=>n+(Number(r[k])||0),0);
  const profit=sum(rows,'profit'),loss=sum(rows,'loss'),net=profit-loss,ops=sum(rows,'operations');
  const days=rows.length,stopsWin=rows.filter(r=>r.status==='stop-win').length,stopsLoss=rows.filter(r=>r.status==='stop-loss').length;
  const positiveDays=rows.filter(r=>r.profit-r.loss>0).length,negativeDays=rows.filter(r=>r.profit-r.loss<0).length;
  const currentBalance=(Number(state.config.initial)||0)+net;
  $('tmJournalStats').innerHTML=[
   ['LUCRO ACUMULADO','<b class="positive">+'+journalMoney(profit)+'</b>'],
   ['PREJUÍZO ACUMULADO','<b class="negative">−'+journalMoney(loss)+'</b>'],
   ['RESULTADO LÍQUIDO','<b class="'+(net>=0?'positive':'negative')+'">'+(net>0?'+':'')+journalMoney(net)+'</b>'],
   ['BANCA ATUAL (BASE + RESULTADOS)','<b>'+journalMoney(currentBalance)+'</b>'],
   ['DIAS POSITIVOS / NEGATIVOS','<b>'+positiveDays+' / '+negativeDays+'</b>'],
   ['STOP WIN / STOP LOSS','<b>'+stopsWin+' / '+stopsLoss+'</b>'],
   ['OPERAÇÕES REGISTRADAS','<b>'+ops+'</b>']
  ].map(([label,value])=>'<div><span>'+label+'</span>'+value+'</div>').join('');
  $('tmJournalRows').innerHTML=filtered.map(r=>{
   const netDay=r.profit-r.loss;
   return '<tr><td>'+journalEscape(r.date.split('-').reverse().join('/'))+'</td><td><span class="tm-status '+journalEscape(r.status)+'">'+journalStatusLabel(r.status)+'</span>'+(r.note?'<small class="tm-note">'+journalEscape(r.note)+'</small>':'')+'</td><td class="positive">'+journalMoney(r.profit)+'</td><td class="negative">'+journalMoney(r.loss)+'</td><td class="'+(netDay>=0?'positive':'negative')+'">'+(netDay>0?'+':'')+journalMoney(netDay)+'</td><td>'+r.operations+'</td><td><button type="button" class="tm-row-edit" data-tm-edit="'+journalEscape(r.date)+'">Editar</button><button type="button" class="tm-row-delete" data-tm-delete="'+journalEscape(r.date)+'" aria-label="Excluir registro">×</button></td></tr>';
  }).join('');
  $('tmJournalEmpty').hidden=filtered.length>0;
 }
 function journalClear(){
  $('tmJournalDate').value=journalToday();$('tmJournalStatus').value='operated';$('tmJournalProfit').value='';$('tmJournalLoss').value='';$('tmJournalOperations').value='0';$('tmJournalNote').value='';
 }
 function journalSave(){
  const date=$('tmJournalDate').value,status=$('tmJournalStatus').value,profit=Number($('tmJournalProfit').value||0),loss=Number($('tmJournalLoss').value||0),operations=Number($('tmJournalOperations').value||0);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date)){toast('Informe uma data válida.');return}
  if(!['operated','stop-win','stop-loss','no-trade'].includes(status)||![profit,loss,operations].every(Number.isFinite)||profit<0||loss<0||operations<0||!Number.isInteger(operations)){toast('Confira os valores informados.');return}
  const record={date,status,profit,loss,operations,note:$('tmJournalNote').value.trim().slice(0,180)};
  const index=journalState.records.findIndex(r=>r.date===date);
  if(index>=0)journalState.records[index]=record;else journalState.records.push(record);
  if(!journalPersist())return;$('tmJournalMonth').value=date.slice(0,7);journalPaint();toast('Resultado do dia salvo.');journalClear();
 }
 function journalEdit(date){
  const r=journalState.records.find(x=>x.date===date);if(!r)return;
  $('tmJournalDate').value=r.date;$('tmJournalStatus').value=r.status;$('tmJournalProfit').value=r.profit;$('tmJournalLoss').value=r.loss;$('tmJournalOperations').value=r.operations;$('tmJournalNote').value=r.note;
  $('tmJournalDate').scrollIntoView({behavior:'smooth',block:'center'});
 }
 function open(){
  load();configPaint();projection();journalLoad();journalClear();$('tmJournalMonth').value=journalToday().slice(0,7);journalPaint();
  $('tradingManagerOverlay').classList.add('open');
  $('tradingManagerOverlay').setAttribute('aria-hidden','false');
  document.body.classList.add('tm-open');
 }
 function close(){
  $('tradingManagerOverlay').classList.remove('open');
  $('tradingManagerOverlay').setAttribute('aria-hidden','true');
  document.body.classList.remove('tm-open');
 }
 document.querySelectorAll('[data-tm-mode]').forEach(btn=>btn.addEventListener('click',()=>{
  state.config.mode=btn.dataset.tmMode;save();modePaint();projection();
 }));
 $('tmJournalSave')?.addEventListener('click',journalSave);
 $('tmJournalClear')?.addEventListener('click',journalClear);
 $('tmJournalMonth')?.addEventListener('change',journalPaint);
 $('tmJournalRows')?.addEventListener('click',e=>{
  const edit=e.target.closest('[data-tm-edit]'),del=e.target.closest('[data-tm-delete]');
  if(edit)journalEdit(edit.dataset.tmEdit);
  if(del){const date=del.dataset.tmDelete;if(!confirm('Excluir o registro de '+date.split('-').reverse().join('/')+'?'))return;const previous=journalState.records;journalState.records=previous.filter(r=>r.date!==date);if(!journalPersist()){journalState.records=previous;return}journalPaint();toast('Registro excluído.');}
 });
 $('openTradingManager')?.addEventListener('click',open);
 $('closeTradingManager')?.addEventListener('click',close);
 $('tradingManagerOverlay')?.addEventListener('click',e=>{if(e.target===$('tradingManagerOverlay'))close()});
 document.addEventListener('keydown',e=>{if(e.key==='Escape')close()});
 ['tmInitial','tmCurrency','tmGoal','tmDays'].forEach(id=>$(id)?.addEventListener('input',()=>{projection();journalPaint()}));
})();