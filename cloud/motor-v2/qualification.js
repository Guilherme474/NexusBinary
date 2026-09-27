'use strict';
const {validateDataset}=require('./validation');const {segmentedValidation}=require('./segmented-validation');
function qualificationReport(args){const base=validateDataset(args),segments=segmentedValidation(args),weakHours=Object.entries(segments.byHour).filter(([,m])=>m.wins+m.losses>=30&&m.accuracy<0.80).map(([hour,m])=>({hour,...m})),weakRegimes=Object.entries(segments.byRegime).filter(([,m])=>m.wins+m.losses>=50&&m.accuracy<0.80).map(([regime,m])=>({regime,...m}));return{...base,segments,weakHours,weakRegimes,recommendation:base.qualified&&weakHours.length===0&&weakRegimes.length===0?'PAPER_TRADE':'KEEP_EXPERIMENTAL'}}
module.exports={qualificationReport};
