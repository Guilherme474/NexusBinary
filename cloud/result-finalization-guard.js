"use strict";
const Module=require("module"),fs=require("fs"),original=Module._extensions[".js"];
Module._extensions[".js"]=function(mod,filename){
 if(!/[\\/]cloud[\\/]server\.js$/.test(filename))return original(mod,filename);
 let source=fs.readFileSync(filename,"utf8");
 const patches=[
  ['finalize("DRAW", "result_data_timeout");\n    return true;','requestOperationHistory(stage.asset);\n    return false;'],
  ['finalize("DRAW", "m5_result_data_timeout");\n    return true;','requestOperationHistory(stage.asset);\n    return false;']
 ];
 let applied=0;
 for(const [from,to] of patches){if(source.includes(from)){source=source.replace(from,to);applied++;}}
 if(applied!==patches.length)throw new Error(`NEXUS result guard: expected ${patches.length} patches, applied ${applied}`);
 mod._compile(source,filename);
};
