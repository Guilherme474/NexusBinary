'use strict';
const {DatasetStore}=require('./dataset');const {qualificationReport}=require('./qualification');
const [symbol,timeframe='M1',market='OTC',assetClass='UNKNOWN']=process.argv.slice(2);if(!symbol){console.error('Uso: node report-cli.cjs SYMBOL M1|M5 OTC|REGULAR FOREX|CRYPTO');process.exit(2)}
const store=new DatasetStore(),candles=store.read({source:'IQ_OPTION',symbol,timeframe,market,assetClass});const report=qualificationReport({candles,source:'IQ_OPTION',symbol,timeframe,market,assetClass});console.log(JSON.stringify({...report,candles:candles.length},null,2));
