'use strict';

const M15=15*60000;

// Source candles carry their opening timestamp. A M15 bar is usable only after
// every underlying M1/M5 bar has closed, including the last one in the block.
function aggregateM15(cs,step){
  if(M15%step!==0)throw new Error('M15_SOURCE_TIMEFRAME_REQUIRED');
  const expected=M15/step,complete=[];
  let start=null,block=[];
  const flush=()=>{
    if(block.length!==expected||block.some((c,k)=>c.t!==start+k*step))return;
    complete.push({t:start,o:block[0].o,h:Math.max(...block.map(c=>c.h)),
      l:Math.min(...block.map(c=>c.l)),c:block.at(-1).c});
  };
  for(const candle of cs){
    const bucket=Math.floor(candle.t/M15)*M15;
    if(bucket!==start){if(start!==null)flush();start=bucket;block=[]}
    block.push(candle);
  }
  if(start!==null)flush();
  return complete;
}

// Two bars to the right must close before a top/bottom is confirmed. No
// information from a future M15 bar is visible to a lower-timeframe signal.
function m15Contexts(cs,step){
  const completed=aggregateM15(cs,step),contexts=new Array(cs.length).fill(null);
  let cursor=0,bars=[],supports=[],resistances=[],current=null;
  for(let i=0;i<cs.length;i++){
    const availableAt=cs[i].t+step;
    while(cursor<completed.length&&completed[cursor].t+M15<=availableAt){
      const bar=completed[cursor++];
      if(bars.length&&bar.t-bars.at(-1).t!==M15){bars=[];supports=[];resistances=[]}
      bars.push(bar);
      if(bars.length>=5){
        const x=bars.slice(-5),pivot=x[2],confirmedAt=bar.t+M15;
        if(pivot.l<=x[0].l&&pivot.l<=x[1].l&&pivot.l<x[3].l&&pivot.l<x[4].l)
          supports.push({price:pivot.l,t:pivot.t,confirmedAt});
        if(pivot.h>=x[0].h&&pivot.h>=x[1].h&&pivot.h>x[3].h&&pivot.h>x[4].h)
          resistances.push({price:pivot.h,t:pivot.t,confirmedAt});
      }
      supports=supports.filter(p=>bar.t-p.t<=64*M15);
      resistances=resistances.filter(p=>bar.t-p.t<=64*M15);
      if(bars.length>=16){
        const ranges=[];
        for(let k=bars.length-14;k<bars.length;k++){
          const c=bars[k],previous=bars[k-1];
          ranges.push(Math.max(c.h-c.l,Math.abs(c.h-previous.c),Math.abs(c.l-previous.c)));
        }
        const atr=ranges.reduce((a,b)=>a+b,0)/ranges.length;
        current=atr>0?{closedAt:bar.t+M15,atr,supports:[...supports],resistances:[...resistances]}:null;
      }else current=null;
    }
    contexts[i]=current;
  }
  return contexts;
}

function nearSwing(levels,extreme,close,atr,cfg,isSupport){
  if(!Number.isFinite(atr)||atr<=0||!Number.isFinite(extreme))return false;
  return levels.some(level=>{
    const distance=(isSupport?extreme-level.price:level.price-extreme)/atr;
    if(distance>cfg.touch||distance< -cfg.maxBreak)return false;
    if(isSupport?close<=level.price:close>=level.price)return false;
    const touches=levels.filter(x=>Math.abs(x.price-level.price)<=cfg.clusterWidth*atr).length;
    return touches>=cfg.minTouches;
  });
}

module.exports={aggregateM15,m15Contexts,nearSwing,M15};
