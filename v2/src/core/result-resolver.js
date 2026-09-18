const steps={NONE:0,G1:1,G2:2};
function result(direction,entry,close){if(close===entry)return "DRAW";return direction==="CALL"?(close>entry?"WIN":"LOSS"):(close<entry?"WIN":"LOSS");}
export function resolveOperation({direction,entryPrice,recovery,settlements=[]}){
 const max=steps[recovery];if(max===undefined)throw new Error("invalid_recovery");const dir=String(direction).toUpperCase();if(!["CALL","PUT"].includes(dir))throw new Error("invalid_direction");
 for(let i=0;i<=max;i++){const close=Number(settlements[i]?.close);if(!Number.isFinite(close))return {status:"PENDING",step:i};const r=result(dir,Number(entryPrice),close);if(r==="DRAW")return {status:"DRAW",step:i,close};if(r==="WIN")return {status:i===0?"WIN_DIRECT":"WIN_G"+i,step:i,close};}
 return {status:"LOSS",step:max,close:Number(settlements[max]?.close)};
}
