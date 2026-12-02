// H1 Reteste legacy engine cleared on 2026-12-02.
// Keep only the interface consumed by server.js; no legacy strategy runs.
// The replacement strategy will be implemented from the user's new specification.
function createPriceAction({clock=Date.now,available=()=>[]}={}) {
  function tick() { return; }
  function snapshot() {
    return {
      operation:null,
      history:[],
      historyResetAt:0,
      radar:{
        engine:"PRICE_ACTION",
        timeframe:"M5",
        marketMode:"PRICE_ACTION",
        notice:"H1 Reteste aguardando nova estratégia",
        monitored:0,
        opportunities:[],
        best:null,
        signalAccepted:false,
        entryAt:0,
        generatedAt:clock()
      }
    };
  }
  return {tick,snapshot,get operation(){return null;}};
}
module.exports={createPriceAction};
