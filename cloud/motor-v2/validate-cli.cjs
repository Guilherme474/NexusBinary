'use strict';
const {DatasetStore}=require('./dataset');const {validateDataset}=require('./validation');
const [symbol,timeframe='M1',market='OTC']=process.argv.slice(2);if(!symbol){console.error('Uso: node validate-cli.cjs SYMBOL M1|M5 OTC|CRYPTO');process.exit(2)}
const store=new DatasetStore(),candles=store.read({symbol,timeframe,market});const report=validateDataset({candles,symbol,timeframe});console.log(JSON.stringify({...report,candles:candles.length},null,2));process.exit(report.qualified?0:1);
