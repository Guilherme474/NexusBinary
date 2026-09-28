'use strict';
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const stepOf=tf=>tf==='M5'?300000:60000;

// Requests are sequential: the unofficial IQ websocket bridge cannot safely multiplex get_candles.
async function collectHistory({transport,symbol,timeframe,count=6000,endTime,onProgress=()=>{},pageSize=800,maxRetries=2}){
  if(!['M1','M5'].includes(timeframe))throw new Error('UNSUPPORTED_TIMEFRAME');
  if(endTime!==undefined&&(!Number.isSafeInteger(endTime)||endTime<=0))throw new Error('INVALID_HISTORY_END_TIME');
  const target=Math.max(120,Math.min(12000,Math.floor(count)));
  const unique=new Map();let end=Math.min(endTime??Infinity,Math.floor(Date.now()/1000)),pages=0;
  const maxPages=Math.ceil(target/pageSize)+2;
  while(unique.size<target&&pages<maxPages){
    const before=unique.size;
    let items;
    for(let attempt=0;attempt<=maxRetries;attempt++){
      try{
        if(!transport.connected)await transport.connect();
        items=await transport.history({symbol,timeframe,count:Math.min(pageSize,target-unique.size),end});
        break;
      }catch(error){
        onProgress({type:'retry',symbol,timeframe,page:pages+1,attempt:attempt+1,error:error.message});
        // Keep a valid authenticated session for recoverable candle request errors.
        // The bridge closes itself on a Node history timeout; reconnect only then.
        if(/IQ_BRIDGE_EXIT|IQ_HISTORY_TIMEOUT|IQ_BRIDGE_READY_TIMEOUT|IQ_BRIDGE_AUTH_/.test(error.message)){
          await transport.disconnect();
        }
        if(attempt===maxRetries)throw error;
        await sleep(Math.min(5000,1000*(attempt+1)));
      }
    }
    const step=stepOf(timeframe),now=Date.now();
    for(const raw of items){
      const t=Number(raw.t);
      if(!Number.isFinite(t)||t+step>now||t+step>end*1000)continue;
      if(![raw.o,raw.h,raw.l,raw.c].every(x=>Number.isFinite(Number(x))))continue;
      unique.set(t,{t,o:Number(raw.o),h:Number(raw.h),l:Number(raw.l),c:Number(raw.c),v:Number(raw.v||0),closed:true});
    }
    pages++;
    const oldest=Math.min(...[...unique.keys()]);
    onProgress({type:'page',symbol,timeframe,page:pages,received:items.length,unique:unique.size});
    if(!Number.isFinite(oldest)||oldest/1000>=end||unique.size===before||items.length<2)break;
    end=Math.floor(oldest/1000);
    await sleep(450);
  }
  return [...unique.values()].sort((a,b)=>a.t-b.t).slice(-target);
}
module.exports={collectHistory};
