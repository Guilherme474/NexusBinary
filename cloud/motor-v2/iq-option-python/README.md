# IQ Option read-only bridge

Experimental Motor V2 sidecar. It reads the authorized IQ Option session and emits only asset metadata and closed candles as JSON Lines.

Environment:
- IQ_OPTION_EMAIL
- IQ_OPTION_PASSWORD

Run:
`python bridge.py`

Commands on stdin:
- `{"cmd":"assets"}`
- `{"cmd":"subscribe","symbol":"EURUSD-OTC","timeframe":"M1"}`
- `{"cmd":"ping"}`

No order/buy method is exposed. Motor V2 remains paper-trading only.
