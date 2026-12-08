'use strict';
// Transport only: the existing Cloud remains the sole signal/result authority.
function createBotRelay({url,token,fetchImpl=globalThis.fetch,clock=Date.now,log=console,wait=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
  const seen=new Map();
  let endpoint;
  try{endpoint=new URL(url);}catch(_){endpoint=null;}
  const allowedEndpoint=endpoint&&(endpoint.origin==='https://nexus-bot-production-eec9129e.up.railway.app'||endpoint.origin==='https://nexus-bot-production-6b40.up.railway.app'||(endpoint.protocol==='http:'&&['nexusbot.railway.internal','nexus-bot.railway.internal'].includes(endpoint.hostname)&&endpoint.port==='8080'));
  const configured=Boolean(allowedEndpoint&&endpoint.pathname==='/api/signal'&&!endpoint.username&&!endpoint.password&&!endpoint.search&&token);
  const market=value=>value==='OTC'?'OTC':value==='REGULAR'?'MERCADO':null;
  const identity=e=>`OP-${e.profileKey}-${Number(e.entryAt)}`;
  async function deliver(kind,body,deadline){
    if(!configured){log.warn('NEXUS_BOT_RELAY_CONFIG_INVALID');return false;}
    const key=kind+'|'+body.signal_id;
    for(const [id,until] of seen)if(until<clock())seen.delete(id);
    if(seen.has(key)||clock()>=deadline)return false;
    seen.set(key,Math.max(deadline,clock()+600000));
    for(let attempt=0;attempt<3&&clock()<deadline;attempt++){
      try{
        const target=kind==='signal'?endpoint.href:new URL('/api/nexus-result',endpoint).href;
        const response=await fetchImpl(target,{method:'POST',redirect:'error',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(Math.max(1,Math.min(2500,deadline-clock())))});
        if(response.ok){log.info('NEXUS_BOT_RELAY_OK',kind,body.signal_id);return true;}
        log.warn('NEXUS_BOT_RELAY_HTTP',kind,response.status);
        if(response.status>=400&&response.status<500)return false;
      }catch(_){log.warn('NEXUS_BOT_RELAY_NETWORK',kind);}
      if(attempt<2&&clock()+300<deadline)await wait(300);
    }
    // Falha de rede/5xx esgotou as tentativas: libera a chave para que um novo envio
    // (ainda dentro do prazo) não seja descartado como duplicado. Sucesso e 4xx mantêm a chave.
    seen.delete(key);
    return false;
  }
  function entry(e){
    // Defesa final: nenhuma operação de recuperação interna pode alcançar o Nexus Bot,
    // mesmo que uma chamada futura contorne o filtro do Cloud.
    if(e?.internalRecovery===true)return Promise.resolve(false);
    const at=Number(e.entryAt),m=market(e.marketMode),tf=String(e.timeframe);
    if(e.stage!=='ENTRY'||!m||!['M1','M5'].includes(tf)||!['CALL','PUT'].includes(e.direction)||!e.asset||!e.profileKey||!Number.isFinite(at)||at%60000!==0||at<=clock()+1200||at>clock()+900000)return Promise.resolve(false);
    const time=new Intl.DateTimeFormat('en-GB',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).format(new Date(at));
    return deliver('signal',{signal_id:identity(e),pair:e.asset,direction:e.direction,time,expiry:tf,market:m,engine:String(e.profileKey).startsWith('PRICE_ACTION:')?'H1_RETEST':'STANDARD',operationType:'Binária'},at-1200);
  }
  function result(e){
    if(e?.internalRecovery===true)return Promise.resolve(false);
    const m=market(e.marketMode);
    if(!m||!e.asset||!e.profileKey||!Number.isFinite(Number(e.entryAt))||!['M1','M5'].includes(e.timeframe)||!['WIN_DIRECT','WIN_G1','WIN_G2','LOSS','DRAW'].includes(e.result))return Promise.resolve(false);
    return deliver('result',{signal_id:identity(e),pair:e.asset,expiry:e.timeframe,market:m,engine:String(e.profileKey).startsWith('PRICE_ACTION:')?'H1_RETEST':'STANDARD',result:e.result},clock()+6000);
  }
  return {entry,result};
}
module.exports={createBotRelay};
