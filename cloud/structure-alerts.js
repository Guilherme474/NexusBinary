'use strict';
// Price-region observations only: no order, automatic signal or Gale dispatch.
const VERSION='structure-watch-v1';
const duration=tf=>tf==='M5'?300000:60000;
function ema(values,n){if(values.length<n)return null;let e=values.slice(0,n).reduce((a,b)=>a+b,0)/n;for(const v of values.slice(n))e+=(v-e)*2/(n+1);return e;}
function valid(c){return c&&['open','high','low','close','from','to'].every(k=>typeof c[k]==='number'&&Number.isFinite(c[k]))&&c.low>0&&c.high>=Math.max(c.open,c.close)&&c.low<=Math.min(c.open,c.close)&&c.to>c.from;}
function metrics(rows){
 const closes=rows.map(c=>c.close),fast=ema(closes,9),slow=ema(closes,21),long=ema(closes,50),prior=ema(closes.slice(0,-3),21);
 const ranges=rows.slice(-15).map((c,i,a)=>i?Math.max(c.high-c.low,Math.abs(c.high-a[i-1].close),Math.abs(c.low-a[i-1].close)):c.high-c.low);
 const atr=ranges.reduce((a,b)=>a+b,0)/ranges.length;
 const trend=fast>slow&&slow>long&&slow>prior+atr*.03?'UP':fast<slow&&slow<long&&slow<prior-atr*.03?'DOWN':'NEUTRAL';
 return {atr,trend};
}
function zones(rows,atr){
 const found=[],width=atr*.18;
 for(let i=2;i<rows.length-3;i++)for(const kind of ['SUPPORT','RESISTANCE']){
  const c=rows[i],v=kind==='SUPPORT'?c.low:c.high,neighbors=[rows[i-2],rows[i-1],rows[i+1],rows[i+2]];
  const pivot=kind==='SUPPORT'?neighbors.every(r=>r.low>v):neighbors.every(r=>r.high<v);
  const reaction=kind==='SUPPORT'?Math.max(rows[i+1].high,rows[i+2].high)-v:v-Math.min(rows[i+1].low,rows[i+2].low);
  if(!pivot||reaction<atr*1.05)continue;
  let z=found.find(z=>z.kind===kind&&Math.abs(z.price-v)<=width);
  if(!z){z={kind,price:v,touches:0,lastIndex:-99,formedAt:rows[i+2].to};found.push(z);}
  if(i-z.lastIndex<4)continue;
  z.price=(z.price*z.touches+v)/(z.touches+1);z.touches++;z.lastIndex=i;z.formedAt=rows[i+2].to;
 }
 return found.filter(z=>z.touches>=1).map(z=>({...z,lower:z.price-width,upper:z.price+width}));
}
// Project confirmed pivot-to-pivot trend lines into the current candle.
// Accept high-high, low-low and alternating high-low pivots only when the
// projected level is supported by a directional reaction and is not too steep.
function diagonalZones(rows,atr){
 const pivots=[];
 for(let i=2;i<rows.length-2;i++){
  const c=rows[i],near=[rows[i-2],rows[i-1],rows[i+1],rows[i+2]];
  if(near.every(x=>x.high<c.high))pivots.push({i,price:c.high,type:'HIGH'});
  if(near.every(x=>x.low>c.low))pivots.push({i,price:c.low,type:'LOW'});
 }
 const out=[],n=rows.length,width=atr*.18;
 for(let j=1;j<pivots.length;j++){
  const b=pivots[j];
  if(b.i<n-65)continue;
  for(let k=Math.max(0,j-12);k<j;k++){
   const a=pivots[k],gap=b.i-a.i;
   if(gap<5||gap>65)continue;
   const slope=(b.price-a.price)/gap;
   if(Math.abs(slope)>atr*.24)continue;
   const price=b.price+slope*(n-b.i);
   if(!(price>0)||Math.abs(price-rows[n-1].close)>atr*1.3)continue;
   const kind=price<=rows[n-1].close?'SUPPORT':'RESISTANCE';
   // Reject lines already crossed decisively by recent candle closes.
   const recent=rows.slice(-3);
   const intact=recent.every((c,i)=>{
    const projected=price-slope*(3-i);
    return kind==='SUPPORT'?c.close>=projected-atr*.22:c.close<=projected+atr*.22;
   });
   if(!intact)continue;
   if(out.some(z=>z.kind===kind&&Math.abs(z.price-price)<width))continue;
   out.push({kind,price,touches:2,lower:price-width,upper:price+width,
    formedAt:rows[b.i+2].to,diagonal:true,slope,anchorTypes:a.type+'_'+b.type});
  }
 }
 return out.slice(-12);
}
// Count distinct visits to a region, not every candle within the same visit.
// A visit ends once price leaves the region; the next return is a new touch.
function countRegionVisits(zone,rows){
 let visits=0,inside=false;
 for(let i=0;i<rows.length;i++){
  const c=rows[i];
  if(c.to<zone.formedAt)continue;
  const price=zone.diagonal&&Number.isFinite(zone.slope)
    ?zone.price-zone.slope*(rows.length-i):zone.price;
  const width=(zone.upper-zone.lower)/2;
  const intersects=c.low<=price+width&&c.high>=price-width;
  if(intersects&&!inside)visits++;
  inside=intersects;
 }
 return visits;
}
function evaluate(zone,rows,live,trend,atr,t,tf){
 const last=rows.at(-1),prev=rows.at(-2),d=duration(tf),expiryAt=live.to;
 let role=zone.kind,setup='REJECTION';
 if(role==='SUPPORT'&&last.close<zone.lower&&trend==='DOWN'&&prev.close<zone.lower){role='RESISTANCE';setup='BREAKOUT_RETEST';}
 if(role==='RESISTANCE'&&last.close>zone.upper&&trend==='UP'&&prev.close>zone.upper){role='SUPPORT';setup='BREAKOUT_RETEST';}
 // M1: anticipate a failed break from the PREVIOUS CLOSED candle.
 // Only a shallow, low-momentum break of an established zone is eligible;
 // the new candle is not used to decide the direction.
 const previousRange=Math.max(last.high-last.low,atr*0.01);
 const previousBody=Math.abs(last.close-last.open);
 const weakBreak=previousBody/previousRange<=0.48 && Math.abs(last.close-last.open)<=atr*0.65;
 const recent=rows.slice(-8,-1);
 const priorRespected=zone.kind==='SUPPORT'
   ? recent.filter(c=>c.close>=zone.lower).length>=5
   : recent.filter(c=>c.close<=zone.upper).length>=5;
 const shallow=zone.kind==='SUPPORT'
   ? last.close<zone.lower&&last.close>=zone.lower-atr*0.42&&prev.close>=zone.lower
   : last.close>zone.upper&&last.close<=zone.upper+atr*0.42&&prev.close<=zone.upper;
 const falseBreak=tf==='M1'&&priorRespected&&shallow&&weakBreak;
 if(falseBreak){role=zone.kind;setup='ANTICIPATED_FALSE_BREAKOUT';}
 const direction=role==='SUPPORT'?'CALL':'PUT';
 if(!falseBreak&&((direction==='CALL'&&trend!=='UP')||(direction==='PUT'&&trend!=='DOWN')))return null;
 const buy=direction==='CALL',wrong=p=>buy?p<zone.lower:p>zone.upper;
 // A level already broken against the intended direction is not a support/rejection.
 if(!falseBreak&&wrong(last.close))return null;
 const touched=live.low<=zone.upper&&live.high>=zone.lower;
 const range=live.high-live.low,body=Math.abs(live.close-live.open);
 const adverse=buy?live.close<live.open:live.close>live.open;
 const pressure=touched&&adverse&&range>atr*.8&&body>range*.65;
 const late=expiryAt-t<=(tf==='M5'?20000:8000);
 let state=late?'EXPIRED':!falseBreak&&wrong(buy?live.low:live.high)?'CANCELLED':pressure?'PRESSURE':touched?'TOUCHED':'WATCH';
 const wick=buy?Math.min(live.open,live.close)-live.low:live.high-Math.max(live.open,live.close);
 const reacted=buy?live.close>zone.upper:live.close<zone.lower;
 if(state==='TOUCHED'&&reacted&&wick>=range*.35)state='REJECTION_OBSERVED';
 if((state==='TOUCHED'||state==='REJECTION_OBSERVED')&&Math.abs(live.close-zone.price)>atr*.65)state='MISSED';
 const lastTouched=last.low<=zone.upper&&last.high>=zone.lower;
 const lastWick=buy?Math.min(last.open,last.close)-last.low:last.high-Math.max(last.open,last.close);
 const closedReaction=(setup!=='BREAKOUT_RETEST'||!wrong(prev.close))&&lastTouched&&!wrong(last.close)&&lastWick>=(last.high-last.low)*.35&&(buy?last.close>last.open:last.close<last.open);
 const reclaimed=setup==='REJECTION'&&wrong(prev.close)&&!wrong(last.close)&&closedReaction;
 return {id:tf+':'+zone.kind+':'+zone.formedAt+':'+expiryAt,kind:role,originalKind:zone.kind,setup:reclaimed?'FALSE_BREAKOUT':setup,
  direction,price:zone.price,lower:zone.lower,upper:zone.upper,touches:zone.touches,formedAt:zone.formedAt,
  state,trend,anticipatory:falseBreak,expiryAt,watchUntil:expiryAt-(tf==='M5'?20000:8000),observedPrice:live.close,
  next:closedReaction?{entryAt:last.to,expiryAt:last.to+d,state:t<=last.to+5000?'CONFIRMED':'PASSED'}:null,
  executable:false};
}
class StructureAlerts{
 constructor(){this.cache=new Map();this.states=new Map();}
 analyze({asset,timeframe,isOtc,rows,now,available}){
  const key=timeframe+':'+(isOtc?'OTC':'REGULAR')+':'+asset,d=duration(timeframe),boundary=Math.floor(now/d)*d;
  const live=rows.find(c=>c.from===boundary&&c.to===boundary+d);
  if(!available||!valid(live)||!Number.isFinite(live.receivedAt)||now-live.receivedAt>10000||live.receivedAt>now){
   this.cache.delete(key);this.states.delete(key);return {asset,timeframe,isOtc,status:'UNAVAILABLE',alerts:[]};
  }
  const closed=rows.filter(c=>valid(c)&&c.confirmed===true&&c.to<=boundary&&c.to-c.from===d).slice(-160);
  if(closed.length<60||closed.at(-1).to!==boundary||closed.slice(-60).some((c,i,a)=>i&&a[i-1].to!==c.from))return {asset,timeframe,isOtc,status:'WARMING',alerts:[]};
  let cached=this.cache.get(key);
  if(!cached||cached.boundary!==boundary){const m=metrics(closed);cached={boundary,...m,zones:m.atr>0?[...zones(closed,m.atr),...diagonalZones(closed,m.atr)]:[]};this.cache.set(key,cached);this.states.set(key,new Map());}
  const memory=this.states.get(key);
  const alerts=cached.zones
   .filter(z=>Math.abs(z.price-live.close)<=cached.atr*.7)
   .map(z=>({...z,touches:countRegionVisits(z,closed)}))
   .filter(z=>z.touches>=1&&z.touches<=3)
   .map(z=>evaluate(z,closed,live,cached.trend,cached.atr,now,timeframe))
   .filter(a=>a&&['WATCH','TOUCHED','REJECTION_OBSERVED'].includes(a.state));
  for(const a of alerts){
   // Once invalidated, don't re-arm the same level during the same candle.
   if(memory.get(a.id)==='CANCELLED')a.state='CANCELLED';
   if(a.state==='CANCELLED')memory.set(a.id,a.state);
   a.asset=asset;a.timeframe=timeframe;a.isOtc=isOtc;a.source='IQ_OPTION';a.updatedAt=now;
  }
  return {asset,timeframe,isOtc,status:cached.trend==='NEUTRAL'?'NO_TREND':'ANALYZING',alerts:alerts.sort((a,b)=>b.touches-a.touches||Math.abs(a.price-live.close)-Math.abs(b.price-live.close)).slice(0,2)};
 }
}
module.exports={StructureAlerts,VERSION,zones,diagonalZones,metrics,evaluate};
