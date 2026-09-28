'use strict';
function classify(direction,entry,exit){if(exit===entry)return'DRAW';return((exit>entry&&direction==='CALL')||(exit<entry&&direction==='PUT'))?'WIN':'LOSS'}
function simulateG1({candles,trades=[],horizon=1}){let directWins=0,g1Wins=0,finalLosses=0,draws=0,skipped=0;const byTime=new Map(candles.map((c,i)=>[Number(c.t),i]));
 for(const t of trades){const i=byTime.get(Number(t.t));if(i==null||i+horizon>=candles.length){skipped++;continue}const first=classify(t.direction,candles[i].c,candles[i+horizon].c);if(first==='WIN'){directWins++;continue}if(first==='DRAW'){draws++;continue}
  const g1EntryIndex=i+horizon,g1ExitIndex=g1EntryIndex+horizon;if(g1ExitIndex>=candles.length){skipped++;continue}const second=classify(t.direction,candles[g1EntryIndex].c,candles[g1ExitIndex].c);if(second==='WIN')g1Wins++;else if(second==='DRAW')draws++;else finalLosses++;
 }
 const decided=directWins+g1Wins+finalLosses;return{signals:trades.length,directWins,g1Wins,finalLosses,draws,skipped,cycleAccuracy:decided?(directWins+g1Wins)/decided:null};
}
module.exports={simulateG1};