'use strict';
const {normalizeCandles}=require('./engine');
const clamp=(x,a=-5,b=5)=>Math.max(a,Math.min(b,Number(x)||0));
function sequenceFeatures(candles=[]){
 const cs=normalizeCandles(candles),x=cs.slice(-12);if(x.length<6)return null;
 const last=x.at(-1),prev=x.at(-2),atr=x.slice(-6).reduce((s,c)=>s+(c.h-c.l),0)/6||1e-12;
 const ret=n=>{const a=x.at(-1-n);return a&&a.c?(last.c-a.c)/a.c:0};
 const ranges=x.slice(-6).map(c=>c.h-c.l),recent=ranges.slice(-3).reduce((a,b)=>a+b,0)/3,older=ranges.slice(0,3).reduce((a,b)=>a+b,0)/3||1e-12;
 const range=Math.max(last.h-last.l,1e-12),body=last.c-last.o;
 let streak=0,sgn=0;for(let i=x.length-1;i>0;i--){const d=Math.sign(x[i].c-x[i-1].c);if(!d)break;if(!sgn)sgn=d;if(d!==sgn)break;streak+=d}
 const emaSlope=(x.slice(-3).reduce((s,c)=>s+c.c,0)/3-x.slice(-6,-3).reduce((s,c)=>s+c.c,0)/3)/atr;
 return{ret1:clamp(ret(1)*1000),ret3:clamp(ret(3)*1000),ret5:clamp(ret(5)*1000),accel:clamp((last.c-prev.c-(prev.c-x.at(-3).c))/atr),closePos:(last.c-last.l)/range,bodyNorm:body/range,upperWick:(last.h-Math.max(last.o,last.c))/range,lowerWick:(Math.min(last.o,last.c)-last.l)/range,rangeExpansion:recent/older,streak,emaSlope:clamp(emaSlope)};
}
module.exports={sequenceFeatures};