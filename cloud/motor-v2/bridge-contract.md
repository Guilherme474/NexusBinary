# IQ Option bridge contract — Motor V2

The bridge is read-only for Motor V2. It must use an authorized IQ Option session and expose market data only.

## health()
Returns `{ source: "IQ_OPTION", connected: true }`.

## listAssets()
Returns the assets currently exposed by the IQ Option session:
`[{ symbol, available, market: "OTC"|"REGULAR", assetClass, timeframes:["M1","M5"] }]`.

Do not infer crypto from a hard-coded symbol list. The IQ Option session is the source of truth.

## subscribe({symbol,timeframe}, callback)
Calls callback only with candle updates from IQ Option. The transport converts the final update to:
`{t,o,h,l,c,v,closed:true}`.

Motor V2 only analyzes closed candles. Running candles, duplicates and out-of-order candles are rejected.

## Security
Credentials/session tokens stay inside the bridge and are never persisted in Motor V2 datasets. The V2 dataset stores source/market/symbol/timeframe/assetClass and OHLC only.

## History
Historical candles may seed/warm the dataset, but live decisions must use the real-time stream. Any historical import must be explicitly tagged source=IQ_OPTION.
