function ema(values,p){const k=2/(p+1);let x=values[0];for(let i=1;i<values.length;i++)x=values[i]*k+x*(1-k);return x;}
function rsi(values,p=14){if(values.length<p+1)return 50;let g=0,l=0;for(let i=values.length-p;i<values.length;i++){const d=values[i]-values[i-1];if(d>0)g+=d;else l-=d;}if(l===0)return 100;const rs=(g/p)/(l/p);return 100-(100/(1+rs));}
export function nexusSignalEvaluator({asset,scope,candles,at}){
 if(candles.length<30)return null;const closes=candles.map(x=>x.close),fast=ema(closes.slice(-12),9),slow=ema(closes.slice(-28),21),momentum=rsi(closes),last=candles.at(-1);
 const bullish=fast>slow&&momentum>=54&&last.close>last.open,bearish=fast<slow&&momentum<=46&&last.close<last.open;if(!bullish&&!bearish)return null;
 return {id:`${scope.timeframe}:${scope.market}:${asset}:${last.from}`,direction:bullish?"CALL":"PUT",entryPrice:last.close,confidence:Math.round(Math.min(99,55+Math.abs(momentum-50))),generatedAt:at};
}
