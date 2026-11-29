(function (root) {
'use strict';
function calculate(records, initial) {
 const rows=(Array.isArray(records)?records:[]).slice().sort((a,b)=>String(a.date).localeCompare(String(b.date)));
 const base=Number.isFinite(Number(initial))?Number(initial):0;
 let equity=base,peak=base,maxDrawdown=0,maxDrawdownPct=0,grossProfit=0,grossLoss=0,operations=0,positiveDays=0,negativeDays=0,flatDays=0,bestDay=null,worstDay=null;
 const series=[{date:'Banca inicial',balance:base}];
 for(const row of rows){
  const profit=Math.max(0,Number(row.profit)||0),loss=Math.max(0,Number(row.loss)||0),net=profit-loss;
  grossProfit+=profit;grossLoss+=loss;operations+=Math.max(0,Number(row.operations)||0);
  if(net>0)positiveDays++;else if(net<0)negativeDays++;else flatDays++;
  if(!bestDay||net>bestDay.net)bestDay={date:row.date,net};
  if(!worstDay||net<worstDay.net)worstDay={date:row.date,net};
  equity+=net;if(equity>peak)peak=equity;
  const dd=Math.max(0,peak-equity);if(dd>maxDrawdown){maxDrawdown=dd;maxDrawdownPct=peak>0?dd/peak*100:0;}
  series.push({date:row.date,balance:equity});
 }
 const tradedDays=positiveDays+negativeDays;
 return {grossProfit,grossLoss,net:grossProfit-grossLoss,currentBalance:base+grossProfit-grossLoss,operations,days:rows.length,positiveDays,negativeDays,flatDays,positiveRate:tradedDays?positiveDays/tradedDays*100:0,maxDrawdown,maxDrawdownPct,bestDay,worstDay,series};
}
function csv(records){
 const columns=['Data','Status','Lucro','Prejuízo','Resultado líquido','Operações','Observações'];
 const quote=value=>'"'+String(value??'').replace(/"/g,'""')+'"';
 const lines=[columns.map(quote).join(';')];
 for(const row of records||[])lines.push([row.date,row.status,Number(row.profit)||0,Number(row.loss)||0,(Number(row.profit)||0)-(Number(row.loss)||0),Number(row.operations)||0,row.note||''].map(quote).join(';'));
 return '\uFEFF'+lines.join('\r\n');
}
if(typeof module!=='undefined'&&module.exports)module.exports={calculate,csv};
if(!root||!root.document)return;
const doc=root.document;
const money=(value,currency)=>{try{return new Intl.NumberFormat('pt-BR',{style:'currency',currency:currency||'BRL'}).format(Number(value)||0)}catch(_){return 'R$ '+(Number(value)||0).toFixed(2)}};
const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const uid=()=>{try{return root.firebase?.auth?.()?.currentUser?.uid||'local'}catch(_){return 'local'}};
const readRecords=()=>{try{const value=JSON.parse(root.localStorage.getItem('nexusTradingJournalV1:'+uid())||'[]');return Array.isArray(value)?value.filter(r=>r&&/^\d{4}-\d{2}-\d{2}$/.test(String(r.date||''))).map(r=>({date:String(r.date),status:String(r.status||'operated'),profit:Math.max(0,Number(r.profit)||0),loss:Math.max(0,Number(r.loss)||0),operations:Math.max(0,Math.floor(Number(r.operations)||0)),note:String(r.note||'')})).sort((a,b)=>a.date.localeCompare(b.date)):[]}catch(_){return []}};
root.NEXUS_JOURNAL_ANALYTICS={calculate,csv};
function styles(){
 if(doc.getElementById('nxJournalAnalyticsStyle'))return;
 const style=doc.createElement('style');style.id='nxJournalAnalyticsStyle';
 style.textContent=[
 '.nx-journal-insights{margin:14px 0;padding:14px;border:1px solid var(--line);border-radius:16px;background:var(--panel2);color:var(--text)}',
 '.nx-journal-insights h4{margin:0 0 4px;font-size:14px}.nx-journal-subtitle{font-size:11px;color:var(--muted);margin:0 0 12px}',
 '.nx-journal-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(125px,1fr));gap:8px}',
 '.nx-journal-metric{padding:10px;border:1px solid var(--line);border-radius:11px;background:var(--panel);min-width:0}',
 '.nx-journal-metric span{display:block;font-size:9px;letter-spacing:.04em;color:var(--muted);line-height:1.35}.nx-journal-metric b{display:block;margin-top:5px;font-size:15px;overflow-wrap:anywhere;color:var(--text)}',
 '.nx-journal-chart{width:100%;height:120px;display:block;margin-top:10px;overflow:visible}.nx-journal-chart polyline{fill:none;stroke:var(--green);stroke-width:2.5;stroke-linecap:round;stroke-linejoin:round}',
 '.nx-journal-actions{display:flex;flex-wrap:wrap;gap:8px;margin:12px 0}.nx-journal-actions button{border:1px solid var(--line);background:var(--panel2);color:var(--text);border-radius:10px;padding:9px 12px;font-size:11px;font-weight:800;cursor:pointer}.nx-journal-actions button.primary{border-color:color-mix(in srgb,var(--green) 55%,var(--line));color:var(--green)}',
 '.nx-journal-month-note{font-size:11px;color:#aeb8b1;margin:0 0 8px}',
 '.nx-journal-insights h4{color:#fff}.nx-journal-subtitle,.nx-journal-metric span{color:#aeb8b1}.nx-journal-metric b{color:#00e676}.nx-journal-metric{border-color:rgba(255,255,255,.09);background:rgba(255,255,255,.025)}.nx-journal-actions button{border-color:rgba(255,255,255,.12);background:rgba(255,255,255,.035);color:#f2f5f3}.nx-journal-actions button.primary{color:#00e676;border-color:rgba(0,230,118,.35);background:rgba(0,230,118,.07)},
 'html[data-theme="light"] .nx-journal-insights h4{color:#17221b}html[data-theme="light"] .nx-journal-subtitle,html[data-theme="light"] .nx-journal-metric span,html[data-theme="light"] .nx-journal-month-note{color:#657269}html[data-theme="light"] .nx-journal-metric b{color:#078747}html[data-theme="light"] .nx-journal-metric{border-color:rgba(20,45,30,.12);background:rgba(20,45,30,.025)}html[data-theme="light"] .nx-journal-actions button{border-color:rgba(20,45,30,.14);background:rgba(20,45,30,.035);color:#243329}html[data-theme="light"] .nx-journal-actions button.primary{color:#078747;border-color:rgba(7,135,71,.3);background:rgba(7,135,71,.06)},
 '@media(max-width:560px){.nx-journal-insights{padding:11px}.nx-journal-metric b{font-size:13px}.nx-journal-chart{height:100px}}'
 ].join('');doc.head.appendChild(style);
}
function download(name,content,type){
 try{const blob=new Blob([content],{type:type||'text/csv;charset=utf-8'}),url=root.URL.createObjectURL(blob),a=doc.createElement('a');a.href=url;a.download=name;a.hidden=true;doc.body.appendChild(a);a.click();a.remove();root.setTimeout(()=>root.URL.revokeObjectURL(url),1000)}
 catch(_){root.alert('Não foi possível exportar o relatório neste navegador.')}
}
function chart(series){
 if(!series.length)return '';const values=series.map(x=>Number(x.balance)||0);let min=Math.min(...values),max=Math.max(...values);if(min===max){min-=1;max+=1}
 const points=values.map((v,i)=>{const x=8+(values.length===1?0:i*584/(values.length-1)),y=112-((v-min)/(max-min))*104;return x.toFixed(1)+','+y.toFixed(1)}).join(' ');
 return '<svg class="nx-journal-chart" viewBox="0 0 600 120" role="img" aria-label="Evolução da banca"><polyline points="'+points+'"></polyline></svg>';
}
function paint(){
 const journal=doc.querySelector('.tm-journal'),anchor=doc.getElementById('tmJournalStats');if(!journal||!anchor)return;styles();
 let insights=doc.getElementById('nxJournalInsights');if(!insights){insights=doc.createElement('section');insights.id='nxJournalInsights';insights.className='nx-journal-insights';anchor.insertAdjacentElement('afterend',insights)}
 let actions=doc.getElementById('nxJournalActions');if(!actions){
  actions=doc.createElement('div');actions.id='nxJournalActions';actions.className='nx-journal-actions';insights.insertAdjacentElement('afterend',actions);
  actions.innerHTML='<button type="button" class="primary" data-export-month>EXPORTAR MÊS (CSV)</button><button type="button" data-export-all>EXPORTAR HISTÓRICO (CSV)</button><button type="button" data-export-json>BACKUP COMPLETO (JSON)</button>';
  actions.addEventListener('click',event=>{
   const button=event.target.closest('button');if(!button)return;const records=readRecords(),month=doc.getElementById('tmJournalMonth')?.value||new Date().toISOString().slice(0,7);
   if(button.hasAttribute('data-export-month')){const rows=records.filter(r=>r.date.startsWith(month));if(!rows.length){root.alert('Não há registros para exportar neste mês.');return}download('nexus-relatorio-'+month+'.csv',csv(rows))}
   else if(button.hasAttribute('data-export-all')){if(!records.length){root.alert('Ainda não há registros para exportar.');return}download('nexus-historico-completo.csv',csv(records))}
   else if(button.hasAttribute('data-export-json'))download('nexus-backup-gerenciamento.json',JSON.stringify({product:'NEXUS Binary',type:'trading-journal-backup',version:1,exportedAt:new Date().toISOString(),records},null,2),'application/json;charset=utf-8');
  });
 }
 const records=readRecords(),initial=Number(doc.getElementById('tmInitial')?.value||0),currency=doc.getElementById('tmCurrency')?.value||'BRL',all=calculate(records,initial);
 const month=doc.getElementById('tmJournalMonth')?.value||new Date().toISOString().slice(0,7),monthly=calculate(records.filter(r=>r.date.startsWith(month)),0);
 const metrics=[
 ['TAXA DE DIAS POSITIVOS',all.positiveRate.toFixed(1)+'%'],
 ['DRAWDOWN MÁXIMO',money(all.maxDrawdown,currency)+' ('+all.maxDrawdownPct.toFixed(1)+'%)'],
 ['MELHOR DIA',all.bestDay?money(all.bestDay.net,currency):'—'],
 ['PIOR DIA',all.worstDay?money(all.worstDay.net,currency):'—'],
 ['RESULTADO DO MÊS',(monthly.net>0?'+':'')+money(monthly.net,currency)],
 ['DIAS REGISTRADOS NO MÊS',String(monthly.days)]
 ];
 insights.innerHTML='<h4>Análise de desempenho</h4><p class="nx-journal-subtitle">Indicadores calculados a partir dos registros salvos neste dispositivo. Dias sem operação e dias zerados não entram na taxa de dias positivos.</p><div class="nx-journal-metrics">'+metrics.map(([label,value])=>'<div class="nx-journal-metric"><span>'+esc(label)+'</span><b>'+esc(value)+'</b></div>').join('')+'</div><p class="nx-journal-month-note">Evolução da banca — base inicial de '+esc(money(initial,currency))+'</p>'+chart(all.series);
}
function mount(){
 const overlay=doc.getElementById('tradingManagerOverlay');if(!overlay)return;
 const stats=doc.getElementById('tmJournalStats'),rows=doc.getElementById('tmJournalRows');
 if(stats&&!stats.dataset.nxAnalyticsObserved){stats.dataset.nxAnalyticsObserved='1';new MutationObserver(paint).observe(stats,{childList:true,subtree:true,characterData:true})}
 if(rows&&!rows.dataset.nxAnalyticsObserved){rows.dataset.nxAnalyticsObserved='1';new MutationObserver(paint).observe(rows,{childList:true,subtree:true,characterData:true})}
 doc.getElementById('tmJournalMonth')?.addEventListener('change',paint);
 ['tmInitial','tmCurrency'].forEach(id=>doc.getElementById(id)?.addEventListener('input',paint));
 doc.getElementById('openTradingManager')?.addEventListener('click',()=>root.setTimeout(paint,0));
 if(overlay.classList.contains('open'))paint();
}
if(doc.readyState==='loading')doc.addEventListener('DOMContentLoaded',mount,{once:true});else mount();
})(typeof window!=='undefined'?window:(typeof globalThis!=='undefined'?globalThis:null));
