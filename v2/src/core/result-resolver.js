const steps={NONE:0,G1:1,G2:2};
export function resolveOperation({direction,entryPrice,recovery,settlements=[]}){
  const max=steps[recovery]; if(max===undefined) throw new Error("invalid_recovery");
  const dir=String(direction).toUpperCase(); if(!["CALL","PUT"].includes(dir)) throw new Error("invalid_direction");
  for(let i=0;i<=max;i++){
    const close=Number(settlements[i]?.close); if(!Number.isFinite(close)) return {status:"PENDING",step:i};
    const win=dir==="CALL"?close>entryPrice:close<entryPrice;
    if(win) return {status:i===0?"WIN":"WIN_G"+i,step:i,close};
  }
  return {status:"LOSS",step:max,close:Number(settlements[max]?.close)};
}
