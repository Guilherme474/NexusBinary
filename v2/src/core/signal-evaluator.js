function emaSeries(v,n){const o=Array(v.length).fill(null);if(v.length<n)return o;const k=2/(n+1);let e=v.slice(0,n).reduce((a,b)=>a+b,0)/n;o[n-1]=e;for(let i=n;i<v.length;i++){e=v[i]*k+e*(1-k);o[i]=e;}return o;}const ema=(v,n)=>emaSeries(v,n).at(-1);
function rsi(v,n=14){if(v.length<n+1)return null;let g=0,l=0;for(let i=v.length-n;i<v.length;i++){const d=v[i]-v[i-1];if(d>0)g+=d;else l-=d;}return l===0?100:100-100/(1+g/l);}
function macd(v){if(v.length<40)return null;const a=emaSeries(v,12),b=emaSeries(v,26),m=[];for(let i=0;i<v.length;i++)if(a[i]!=null&&b[i]!=null)m.push(a[i]-b[i]);return m.length<10?null:m.at(-1)-emaSeries(m,9).at(-1);}
function atr(rows,n=14){if(rows.length<n+1)return null;const tr=[];for(let i=1;i<rows.length;i++){const c=rows[i],p=rows[i-1];tr.push(Math.max(c.high-c.low,Math.abs(c.high-p.close),Math.abs(c.low-p.close)));}let a=tr.slice(0,n).reduce((x,y)=>x+y,0)/n;for(let i=n;i<tr.length;i++)a=(a*(n-1)+tr[i])/n;return a;}
function aggregate(rows,ms){const m=new Map();for(const c of rows){const k=Math.floor(c.from/ms)*ms;let g=m.get(k);if(!g)m.set(k,{from:k,to:k+ms,open:c.open,high:c.high,low:c.low,close:c.close});else{g.high=Math.max(g.high,c.high);g.low=Math.min(g.low,c.low);g.close=c.close;}}return [...m.values()].sort((a,b)=>a.from-b.from);}
export function nexusSignalEvaluator({asset,scope,candles,at}){
 const tf=scope.timeframe,duration=tf==="M5"?300000:60000,rows=candles.filter(c=>c.to<=at).slice(tf==="M5"?-90:-260);if(rows.length<(tf==="M5"?35:80))return null;
 const closes=rows.map(x=>x.close),last=rows.at(-1),prev=rows.at(-2),e9=ema(closes,9),e21=ema(closes,21),e50=ema(closes,50),e200=ema(closes,200),rv=rsi(closes),mh=macd(closes),av=atr(rows),range=Math.max(last.high-last.low,1e-10),body=Math.abs(last.close-last.open)/range;
 const confirm=aggregate(candles,tf==="M5"?900000:300000).filter(c=>c.to<=at).slice(-90),cc=confirm.map(x=>x.close),ce9=ema(cc,9),ce21=ema(cc,21),cr=rsi(cc),up=ce9!=null&&ce21!=null&&ce9>ce21&&(cr==null||cr>=50),down=ce9!=null&&ce21!=null&&ce9<ce21&&(cr==null||cr<=50);
 let call=0,put=0;if(e9>e21)call+=18;if(e9<e21)put+=18;if(e50!=null&&last.close>e50)call+=13;if(e50!=null&&last.close<e50)put+=13;if(e200!=null&&last.close>e200)call+=9;if(e200!=null&&last.close<e200)put+=9;if(rv!=null&&rv>=52&&rv<=70)call+=13;if(rv!=null&&rv>=30&&rv<=48)put+=13;if(mh!=null&&mh>0)call+=12;if(mh!=null&&mh<0)put+=12;if(last.close>last.open&&body>=.34)call+=8;if(last.close<last.open&&body>=.34)put+=8;if(last.close>prev.high)call+=8;if(last.close<prev.low)put+=8;if(up)call+=19;if(down)put+=19;
 let direction=call>put?"CALL":put>call?"PUT":"WAIT";if(direction==="WAIT")return null;const confidence=Math.max(call,put),edge=Math.abs(call-put),confirmOk=direction==="CALL"?up:down,regimeOk=av&&e9!=null&&e21!=null?Math.abs(e9-e21)>=av*.18:false,fresh=at-Number(last.to)<=duration;
 if(!fresh||!confirmOk||!regimeOk)return null;if(tf==="M5")direction=direction==="CALL"?"PUT":"CALL";
 return {id:`${tf}:${scope.market}:${asset}:${last.from}`,asset,direction,entryPrice:last.close,confidence,edge,rsi:rv??0,generatedAt:at,source:"NEXUS_SCORE_V3_PORT",m5Inverse:tf==="M5"};
}

export const nexusSignalEvaluator=evaluateSignal;
