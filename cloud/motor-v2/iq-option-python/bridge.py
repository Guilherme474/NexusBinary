#!/usr/bin/env python3
import json,os,sys,time,threading,re
from iqoptionapi.stable_api import IQ_Option

STREAM_DEPTH=max(10,min(int(os.getenv("IQ_STREAM_DEPTH","120")),1000))
RECOVERY_GRACE_SECONDS=max(5,int(os.getenv("IQ_RECOVERY_GRACE_SECONDS","15")))

EMAIL=os.getenv("IQ_IDENTIFIER") or os.getenv("IQ_OPTION_EMAIL","")
PASSWORD=os.getenv("IQ_PASSWORD") or os.getenv("IQ_OPTION_PASSWORD","")
SSID=os.getenv("IQ_SSID") or os.getenv("IQ_OPTION_SSID","")
if not SSID and (not EMAIL or not PASSWORD): raise SystemExit("IQ_IDENTIFIER/IQ_PASSWORD or IQ_SSID required")
# The current wrapper supports reusing an authenticated SSID. Prefer it when
# supplied so Railway restarts do not repeatedly hit the credential-login path.
try:
    iq=IQ_Option(EMAIL or "ssid-session",PASSWORD or "",set_ssid=SSID or None)
except TypeError:
    iq=IQ_Option(EMAIL,PASSWORD)
    if SSID and hasattr(iq,"set_session"):
        try: iq.set_session(SSID)
        except Exception: pass
def connect_with_retry(attempts=6):
    last=None
    for n in range(attempts):
        try:
            ok,reason=iq.connect()
            if ok:return
            last=reason
        except Exception as e:last=e
        time.sleep(min(30,2**n))
    # Preserve the broker's complete reason in one JSON line for diagnostics.
    try: reason_text=json.dumps(last,separators=(",",":")) if isinstance(last,(dict,list)) else str(last)
    except Exception: reason_text=repr(last)
    raise RuntimeError("IQ Option connect failed after retries: "+reason_text)
connect_with_retry()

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
        # Keep enough closed candles in memory to bridge short broker/feed stalls.
        # Older candles are tagged as recovered downstream and never open a
        # retroactive paper-trade signal.
        iq.start_candles_stream(symbol,size,STREAM_DEPTH)
        streams[key]=True
        emit({"type":"stream_started","symbol":symbol,"timeframe":tf,"size":size,"depth":STREAM_DEPTH})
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
                closed=[c for c in vals if int(c.get("from",0))+size<=now]
                if not closed:
                    time.sleep(0.5)
                    continue
                # History is loaded immediately before each subscription. On the
                # first snapshot emit only the newest closed candle, otherwise
                # the stream buffer would replay the bootstrap history.
                if last is None:
                    c=closed[-1]
                    start=int(c.get("from",0));last=start
                    emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":"CRYPTO" if re.match(r"^(BTC|ETH|LTC|XRP)",symbol.upper()) else "FOREX","candle":{"t":start*1000,"o":c.get("open"),"h":c.get("max"),"l":c.get("min"),"c":c.get("close"),"v":c.get("volume",0),"closed":True,"recovered":False}})
                    time.sleep(0.5)
                    continue
                for c in closed:
                    start=int(c.get("from",0)); end=start+size
                    if start<=last: continue
                    if start>last+size:
                        emit({"type":"stream_gap","symbol":symbol,"timeframe":tf,"after":last*1000,"before":start*1000,"missing":max(0,(start-last)//size-1)})
                    recovered=end+RECOVERY_GRACE_SECONDS<now
                    last=start
                    emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":"CRYPTO" if re.match(r"^(BTC|ETH|LTC|XRP)",symbol.upper()) else "FOREX","candle":{"t":start*1000,"o":c.get("open"),"h":c.get("max"),"l":c.get("min"),"c":c.get("close"),"v":c.get("volume",0),"closed":True,"recovered":recovered}})
            except Exception as e: emit({"type":"error","message":str(e)})
            time.sleep(0.5)
    threading.Thread(target=loop,daemon=True).start()

emit({"type":"ready","source":"IQ_OPTION"})
for line in sys.stdin:
    m=None
    try:
        try:
            if hasattr(iq,'check_connect') and not iq.check_connect(): connect_with_retry(4)
        except Exception:
            connect_with_retry(4)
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
