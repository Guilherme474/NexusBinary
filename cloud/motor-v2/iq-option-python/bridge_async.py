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
    # Retry missing broker candles without blocking the live stream. The broker
    # occasionally publishes an OTC candle well after the following candle.
    # Keep two sparse, low-cost retries after the original 30-minute window so
    # delayed history can still be repaired at one and two hours. Every
    # recovered row remains marked as late and can never open an entry.
    recovery_delays=(0,30,120,300,900,1800,3600,7200)
    async def recover_gap(active_client,symbol,tf,size,state):
        expected=sorted(state["pending"])
        if not expected:
            return True
        step=size*1000
        found={}
        errors=[]
        state["attempt"]+=1
        end=int(time.time())
        earliest=expected[0]
        span=max(0,end*1000-earliest)
        need=min(1000,max(len(expected)+4,span//step+3))
        try:
            back=await active_client.get_candles(symbol,size,need,end,timeout=12.0)
        except Exception as error:
            errors.append(type(error).__name__+': '+str(error)[:120])
            back=[]
        wall_now=int(time.time())
        for candle in back:
            row=normalize(candle)
            if row["t"] in state["pending"] and row["t"]//1000+size<=wall_now:
                found[row["t"]]=row
        rows=[found[t] for t in expected if t in found]
        for row in rows:
            state["pending"].discard(row["t"])
            row["recovered"]=True
            emit({"type":"candle","symbol":symbol,"timeframe":tf,"market":market_of(symbol),"assetClass":asset_class(symbol),"candle":row})
        unresolved=sorted(state["pending"])
        complete=not unresolved
        final=complete or state["attempt"]>=len(recovery_delays)
        next_retry=None if final else recovery_delays[state["attempt"]]
        emit({"type":"stream_gap_recovered","symbol":symbol,"timeframe":tf,
              "count":len(rows),"recoveredTotal":state["expected"]-len(unresolved),
              "expected":state["expected"],"complete":complete,"final":final,
              "phase":"immediate" if state["attempt"]==1 else "deferred",
              "attempts":state["attempt"],"nextRetrySeconds":next_retry,
              "unresolved":unresolved,"errors":errors})
        return final

    async def run_stream(symbol,tf):
        size=300 if tf=="M5" else 60
        last=0
        pending_gaps=[]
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
                    expected=set(range(last+size*1000,gap_before,size*1000))
                    already=set().union(*(x["pending"] for x in pending_gaps)) if pending_gaps else set()
                    expected-=already
                    if expected:
                        emit({"type":"stream_gap","symbol":symbol,"timeframe":tf,"after":last,"before":gap_before,"missing":len(expected)})
                        pending_gaps.append({"pending":expected,"expected":len(expected),
                                             "attempt":0,"detected":time.monotonic()})
                for state in list(pending_gaps):
                    due=recovery_delays[state["attempt"]]
                    if time.monotonic()-state["detected"]<due:
                        continue
                    try:
                        final=await recover_gap(session.client,symbol,tf,size,state)
                    except Exception as ge:
                        emit({"type":"stream_gap_recovery_error","symbol":symbol,"timeframe":tf,"message":repr(ge)})
                        final=True
                    if final:
                        pending_gaps.remove(state)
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
