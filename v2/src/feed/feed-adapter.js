export class FeedAdapter {
 constructor({marketStore}){this.marketStore=marketStore;}
 registerAsset({asset,market,activeId}){this.marketStore.upsertAsset(asset,{market,activeId});}
 ingestCandle({asset,timeframe,candle}){this.marketStore.pushCandle(asset,timeframe,candle);}
 ingestMetadata({asset,metadata}){this.marketStore.updateMeta(asset,metadata);}
}
