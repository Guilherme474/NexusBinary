#!/usr/bin/env python3
import json,os,sys,time,threading,re
from iqoptionapi.stable_api import IQ_Option

EMAIL=os.getenv("IQ_IDENTIFIER") or os.getenv("IQ_OPTION_EMAIL","")
PASSWORD=os.getenv("IQ_PASSWORD") or os.getenv("IQ_OPTION_PASSWORD","")
if not EMAIL or not PASSWORD: raise SystemExit("IQ_IDENTIFIER/IQ_PASSWORD required")
iq=IQ_Option(EMAIL,PASSWORD)
ok,reason=iq.connect()
if not ok: raise SystemExit("IQ Option connect failed: "+str(reason))

def market_of(symbol):
    return "OTC" if symbol.upper().endswith("-OTC") else "REGULAR"

def list_assets():
    raw={}; out=[]; seen=set()
    # This fork's full open-time scan can block for tens of seconds.
    # Query the option catalog only; crypto can still be subscribed explicitly.
    for mode in ("digital","binary"):
        try:
            part=iq.get_all_open_time(mode) or {}
            for k,v in part.items(): raw[k]=v
        except Exception:
            pass
    for group,asset_class in (("turbo","FOREX"),("binary","FOREX"),("digital","FOREX"),("crypto","CRYPTO")):
        for symbol,info in (raw.get(group) or {}).items():
            key=(symbol,market_of(symbol))
            if key in seen: continue
            seen.add(key)
            out.append({"symbol":symbol,"available":bool(info.get("open")),"market":market_of(symbol),"assetClass":asset_class,"timeframes":["M1","M5"]})
    return out

def emit(obj):
    sys.stdout.write(json.dumps(obj,separators=(",",":"))+"\n");sys.stdout.flush()

streams={}
def stream(symbol,tf):
    size=60 if tf=="M1" else 300
    key=(symbol,size)
    if key in streams:return
    try:
        iq.start_candles_stream(symbol,size,5)
        streams[key]=True
        emit({"type":"stream_started","symbol":symbol,"timeframe":tf,"size":size})
    except Exception as e:
        emit({"type":"error","message":"start_stream "+symbol+" "+tf+": "+str(e)})
        return
    def loop():
        last=None
        while key in streams:
            try:
                data=iq.get_realtime_candles(symbol,size) or {}
                if not data:
                    emit({"type":"stream_empty","symbol":symbol,"timeframe":tf})
                    time.sleep(2)
                    continue
                vals=sorted(data.values(),key=lambda c:c.get("from",0))
                now=int(time.time())
                for c in vals:
                    start=int(c.get("from",0)); end=start+size
                    if end>now or (last is not None and start<=last): continue
                    last=start
                    emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":"CRYPTO" if re.match(r"^(BTC|ETH|LTC|XRP)",symbol.upper()) else "FOREX","candle":{"t":start*1000,"o":c.get("open"),"h":c.get("max"),"l":c.get("min"),"c":c.get("close"),"v":c.get("volume",0),"closed":True}})
            except Exception as e: emit({"type":"error","message":str(e)})
            time.sleep(0.5)
    threading.Thread(target=loop,daemon=True).start()

emit({"type":"ready","source":"IQ_OPTION"})
for line in sys.stdin:
    m=None
    try:
        m=json.loads(line)
        if m.get("cmd")=="assets": emit({"type":"assets","requestId":m.get("requestId"),"items":list_assets()})
        elif m.get("cmd")=="subscribe": stream(m["symbol"],m["timeframe"])
        elif m.get("cmd")=="history":
            symbol=m["symbol"]; tf=m["timeframe"]; size=60 if tf=="M1" else 300; count=max(1,min(int(m.get("count",120)),1000))
            end=min(float(m.get("end") or time.time()),time.time())
            raw=iq.get_candles(symbol,size,count,end) or []
            now=time.time()
            items=[{"t":int(c.get("from",0))*1000,"o":c.get("open"),"h":c.get("max"),"l":c.get("min"),"c":c.get("close"),"v":c.get("volume",0),"closed":True} for c in raw if int(c.get("from",0))+size<=now and int(c.get("from",0))+size<=end]
            emit({"type":"history","symbol":symbol,"timeframe":tf,"requestId":m.get("requestId"),"items":items})
        elif m.get("cmd")=="ping": emit({"type":"pong","source":"IQ_OPTION"})
    except Exception as e: emit({"type":"error","requestId":m.get("requestId") if isinstance(m,dict) else None,"message":str(e)})
