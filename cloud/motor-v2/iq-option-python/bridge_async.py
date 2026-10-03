#!/usr/bin/env python3
import asyncio,json,os,re,sys,time
from iqoptionapi.aio import AsyncIQOption
from resilient_session import RecoverableSession
from iqoptionapi.stable_api import IQ_Option
import iqoptionapi.constants as op_codes

EMAIL=os.getenv("IQ_IDENTIFIER") or os.getenv("IQ_OPTION_EMAIL","")
PASSWORD=os.getenv("IQ_PASSWORD") or os.getenv("IQ_OPTION_PASSWORD","")
if not EMAIL or not PASSWORD: raise SystemExit("IQ_IDENTIFIER/IQ_PASSWORD required")

def emit(obj):
    sys.stdout.write(json.dumps(obj,separators=(",",":"))+"\n");sys.stdout.flush()
def market_of(s): return "OTC" if s.upper().endswith("-OTC") else "REGULAR"
def asset_class(s):
    x=s.upper().replace("-OTC","")
    fiat={"USD","EUR","GBP","JPY","AUD","CAD","CHF","NZD","SGD","HKD","INR","BRL","MXN","NOK","SEK","TRY","ZAR","THB","PLN","COP","PEN"}
    if len(x)==6 and x[:3] in fiat and x[3:] in fiat:return "FOREX"
    if x.endswith("USD"):return "CRYPTO"
    return "OTHER"
def normalize(c):
    start=int(c.get("from",c.get("at",0)))
    if start>10**12:start//=1000
    return {"t":start*1000,"o":c.get("open"),"h":c.get("max",c.get("high")),"l":c.get("min",c.get("low")),"c":c.get("close"),"v":c.get("volume",0),"closed":True}

def discover_otc_sync():
    discovered={}
    api=IQ_Option(EMAIL,PASSWORD)
    try:
        status=api.connect()
        if isinstance(status,tuple) and not status[0]: raise RuntimeError(str(status[1]))
        init=api.get_all_init_v2(0.1)
        for kind in ("turbo","binary"):
            for active_id,raw in (init.get(kind,{}).get("actives",{}) or {}).items():
                name=str(raw.get("name","")).split(".")[-1].upper()
                if name.endswith("-OTC"):
                    try: op_codes.ACTIVES[name]=int(active_id)
                    except Exception: pass
                    discovered[name]=True
        try:
            digital=api.get_digital_underlying_list_data(0.1) or {}
            now=time.time()
            for raw in digital.get("underlying",[]) or []:
                name=str(raw.get("underlying","")).upper()
                if not name.endswith("-OTC"): continue
                active_id=raw.get("active_id")
                if active_id is not None:
                    try:
                        op_codes.ACTIVES[name]=int(active_id)
                        discovered[name]=True
                    except Exception:
                        pass
                elif name in op_codes.ACTIVES:
                    discovered[name]=True
        except Exception:
            pass
    finally:
        try: api.close()
        except Exception: pass
    return sorted(discovered)

async def main():
    loop=asyncio.get_running_loop()
    dynamic_otc=[]
    try:
        dynamic_otc=await loop.run_in_executor(None,discover_otc_sync)
        emit({"type":"discovery","count":len(dynamic_otc),"symbols":dynamic_otc})
    except Exception as e:
        emit({"type":"discovery_error","message":repr(e)})
    client=AsyncIQOption(EMAIL,PASSWORD)
    try:
        await client.connect()
    except Exception as e:
        emit({"type":"auth_error","errorClass":type(e).__name__,"message":str(e),"repr":repr(e)})
        return
    emit({"type":"ready","source":"IQ_OPTION_ASYNC"})
    session=RecoverableSession(client,lambda: AsyncIQOption(EMAIL,PASSWORD),emit)
    streams={}
    async def recover_gap(active_client,symbol,tf,size,last,gap_before,now):
        step=size*1000
        expected=list(range(last+step,gap_before,step))
        found={}
        errors=[]
        attempts=0
        # IQ Option's `to` boundary can be inclusive or exclusive depending on
        # the active. Ask just beyond the gap and retry after the server has had
        # time to publish the missing closed candles. Never synthesize candles.
        for delay in (0,2,5):
            if delay:
                await asyncio.sleep(delay)
            attempts+=1
            end=max(int(time.time()),int(gap_before//1000)+size)
            earliest=expected[0] if expected else gap_before
            span=max(0,end*1000-earliest)
            need=min(1000,max(len(expected)+4,span//step+3))
            try:
                back=await active_client.get_candles(symbol,size,need,end,timeout=12.0)
            except Exception as error:
                errors.append(type(error).__name__+': '+str(error)[:120])
                continue
            for candle in back:
                row=normalize(candle)
                if row["t"] in expected and row["t"]//1000+size<=int(time.time()):
                    found[row["t"]]=row
            if len(found)==len(expected):
                break
        rows=[found[t] for t in expected if t in found]
        unresolved=[t for t in expected if t not in found]
        emit({"type":"stream_gap_recovered","symbol":symbol,"timeframe":tf,
              "count":len(rows),"expected":len(expected),"complete":not unresolved,
              "attempts":attempts,"unresolved":unresolved,"errors":errors})
        return rows

    async def run_stream(symbol,tf):
        size=300 if tf=="M5" else 60
        last=0
        while True:
            active_client=session.client
            try:
                now=int(time.time())
                raw=await active_client.get_candles(symbol,size,4,now,timeout=30.0)
                closed=[]
                for c in raw:
                    row=normalize(c)
                    start=row["t"]
                    if start and start//1000+size<=now:
                        closed.append(row)
                closed.sort(key=lambda x:x["t"])
                new_rows=[row for row in closed if row["t"]>last]
                if new_rows and last and new_rows[0]["t"]>last+size*1000:
                    gap_before=new_rows[0]["t"]
                    missing=max(0,(gap_before-last)//(size*1000)-1)
                    emit({"type":"stream_gap","symbol":symbol,"timeframe":tf,"after":last,"before":gap_before,"missing":missing})
                    # Backfill every missing closed candle. Recovered candles rebuild
                    # context/settle pending paper trades but MUST NOT open retroactive entries.
                    try:
                        recovered=await recover_gap(active_client,symbol,tf,size,last,gap_before,now)
                        for br in recovered:
                            br["recovered"]=True
                            last=br["t"]
                            emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":asset_class(symbol),"candle":br})
                    except Exception as ge:
                        emit({"type":"stream_gap_recovery_error","symbol":symbol,"timeframe":tf,"message":repr(ge)})
                for row in new_rows:
                    if row["t"]<=last: continue
                    # Re-evaluate wall time after any recovery attempts so a
                    # delayed row can never become a retroactive paper entry.
                    row["recovered"]=int(time.time())-(row["t"]//1000+size)>15
                    last=row["t"]
                    emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":asset_class(symbol),"candle":row})
                await asyncio.sleep(5)
            except asyncio.CancelledError:
                raise
            except KeyError as e:
                emit({"type":"error","message":"unsupported_stream "+symbol+" "+tf+": "+repr(e)})
                return
            except Exception as e:
                emit({"type":"error","message":"async_stream "+symbol+" "+tf+": "+repr(e)})
                await session.recover(active_client,e)

    while True:
        line=await loop.run_in_executor(None,sys.stdin.readline)
        if not line: break
        m=None
        try:
            m=json.loads(line); cmd=m.get("cmd")
            if cmd=="assets":
                items=[]
                symbols=dynamic_otc or sorted(str(x).upper() for x in op_codes.ACTIVES if str(x).upper().endswith("-OTC"))
                for symbol in symbols:
                    items.append({"symbol":symbol,"available":True,"market":"OTC","assetClass":asset_class(symbol),"timeframes":["M1","M5"]})
                emit({"type":"assets","requestId":m.get("requestId"),"items":items})
            elif cmd=="history":
                symbol=m["symbol"];tf=m["timeframe"];size=300 if tf=="M5" else 60
                count=max(1,min(int(m.get("count",120)),1000));end=int(min(float(m.get("end") or time.time()),time.time()))
                raw=await session.client.get_candles(symbol,size,count,end,timeout=30.0)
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
    await session.close(session.client)
asyncio.run(main())
