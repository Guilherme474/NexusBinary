'use strict';
const {normalizeCandles}=require('./engine');
function rel(a,b){const d=Math.max(Math.abs(a),Math.abs(b),1e-12);return Math.abs(a-b)/d}
function compareFeeds(a,b,{priceTolerance=2e-5,minOverlap=30}={}){const A=normalizeCandles(a),B=normalizeCandles(b),bm=new Map(B.map(c=>[c.t,c]));let overlap=0,matched=0,error=0;for(const x of A){const y=bm.get(x.t);if(!y)continue;overlap++;const e=(rel(x.o,y.o)+rel(x.h,y.h)+rel(x.l,y.l)+rel(x.c,y.c))/4;error+=e;if(e<=priceTolerance)matched++}return {overlap,matchRate:overlap?matched/overlap:0,meanRelativeError:overlap?error/overlap:null,sameFeed:overlap>=minOverlap&&matched/overlap>=0.95}}
function classifyFeed({candles,references=[]}){let best=null;for(const r of references){const cmp=compareFeeds(candles,r.candles,r.options);if(!best||cmp.matchRate>best.matchRate||(cmp.matchRate===best.matchRate&&(cmp.overlap>best.overlap)))best={label:r.label||'UNKNOWN',market:String(r.market||'UNKNOWN').toUpperCase(),...cmp}}return best&&best.sameFeed?{classification:best.market,reference:best.label,evidence:best}:{classification:'UNKNOWN',reference:null,evidence:best}}
module.exports={compareFeeds,classifyFeed};
