#!/usr/bin/env python3
import asyncio,json,os,re,sys,time
from iqoptionapi.aio import AsyncIQOption
import iqoptionapi.constants as op_codes

EMAIL=os.getenv("IQ_IDENTIFIER") or os.getenv("IQ_OPTION_EMAIL","")
PASSWORD=os.getenv("IQ_PASSWORD") or os.getenv("IQ_OPTION_PASSWORD","")
if not EMAIL or not PASSWORD: raise SystemExit("IQ_IDENTIFIER/IQ_PASSWORD required")

def emit(obj):
    sys.stdout.write(json.dumps(obj,separators=(",",":"))+"\n");sys.stdout.flush()
def market_of(s): return "OTC" if s.upper().endswith("-OTC") else "REGULAR"
def asset_class(s): return "CRYPTO" if re.match(r"^(BTC|ETH|LTC|XRP)",s.upper()) else "FOREX"
def normalize(c):
    start=int(c.get("from",c.get("at",0)))
    if start>10**12:start//=1000
    return {"t":start*1000,"o":c.get("open"),"h":c.get("max",c.get("high")),"l":c.get("min",c.get("low")),"c":c.get("close"),"v":c.get("volume",0),"closed":True}

async def main():
    client=AsyncIQOption(EMAIL,PASSWORD)
    try:
        await client.connect()
    except Exception as e:
        emit({"type":"auth_error","errorClass":type(e).__name__,"message":str(e),"repr":repr(e)})
        return
    emit({"type":"ready","source":"IQ_OPTION_ASYNC"})
    streams={}
    async def run_stream(symbol,tf):
        size=300 if tf=="M5" else 60
        last=0
        try:
            while True:
                now=int(time.time())
                raw=await client.get_candles(symbol,size,4,now,timeout=30.0)
                closed=[]
                for c in raw:
                    row=normalize(c)
                    start=row["t"]
                    if start and start//1000+size<=now:
                        closed.append(row)
                closed.sort(key=lambda x:x["t"])
                for row in closed:
                    if row["t"]<=last: continue
                    if last and row["t"]>last+size*1000:
                        emit({"type":"stream_gap","symbol":symbol,"timeframe":tf,"after":last,"before":row["t"],"missing":max(0,(row["t"]-last)//(size*1000)-1)})
                    row["recovered"]=bool(last and row["t"]>last+size*1000)
                    last=row["t"]
                    emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":asset_class(symbol),"candle":row})
                await asyncio.sleep(5)
        except asyncio.CancelledError:
            raise
        except Exception as e:
            emit({"type":"error","message":"async_stream "+symbol+" "+tf+": "+repr(e)})

    loop=asyncio.get_running_loop()
    while True:
        line=await loop.run_in_executor(None,sys.stdin.readline)
        if not line: break
        m=None
        try:
            m=json.loads(line); cmd=m.get("cmd")
            if cmd=="assets":
                items=[]
                for symbol in op_codes.ACTIVES:
                    if str(symbol).upper().endswith("-OTC"):
                        items.append({"symbol":symbol,"available":True,"market":"OTC","assetClass":asset_class(symbol),"timeframes":["M1","M5"]})
                emit({"type":"assets","requestId":m.get("requestId"),"items":items})
            elif cmd=="history":
                symbol=m["symbol"];tf=m["timeframe"];size=300 if tf=="M5" else 60
                count=max(1,min(int(m.get("count",120)),1000));end=int(min(float(m.get("end") or time.time()),time.time()))
                raw=await client.get_candles(symbol,size,count,end,timeout=30.0)
                now=int(time.time())
                items=[normalize(c) for c in raw if int(c.get("from",0))+size<=now]
                emit({"type":"history","symbol":symbol,"timeframe":tf,"requestId":m.get("requestId"),"items":items})
            elif cmd=="subscribe":
                key=(m["symbol"],m["timeframe"])
                if key not in streams:
                    streams[key]=asyncio.create_task(run_stream(*key))
                    emit({"type":"stream_started","symbol":key[0],"timeframe":key[1],"size":300 if key[1]=="M5" else 60})
            elif cmd=="ping": emit({"type":"pong","source":"IQ_OPTION_ASYNC"})
        except Exception as e:
            emit({"type":"error","requestId":m.get("requestId") if isinstance(m,dict) else None,"message":repr(e)})
    for t in streams.values():t.cancel()
    await client.close()
asyncio.run(main())
