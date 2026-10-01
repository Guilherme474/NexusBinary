"""One reconnect coordinator for all experimental IQ candle streams."""
import asyncio


def connection_lost(error):
    if isinstance(error, TimeoutError):
        return False
    return (isinstance(error, (ConnectionError, OSError)) or
            "ConnectionClosed" in type(error).__name__ or
            any(x in str(error).lower() for x in
                ("no close frame", "connection is closed", "not connected", "websocket is closed")))


def retry_delay(error, attempt):
    if "429" in str(error) or "requests_limit_exceeded" in str(error):
        return min(7200, 1800 * 2 ** min(attempt, 2))
    return min(300, 30 * 2 ** min(attempt, 4))


class RecoverableSession:
    def __init__(self, client, factory, emit, sleep=asyncio.sleep):
        self.client = client
        self.factory = factory
        self.emit = emit
        self.sleep = sleep
        self.lock = asyncio.Lock()

    async def close(self, client):
        try:
            await asyncio.wait_for(client.close(), timeout=5)
        except Exception:
            pass

    async def recover(self, failed_client, error):
        if not connection_lost(error):
            # A history timeout must not trigger another login or end the stream.
            await self.sleep(30)
            return
        async with self.lock:
            if self.client is not failed_client:
                return  # A peer stream already restored this shared session.
            self.emit({"type": "reconnect_wait", "afterSeconds": 30,
                       "errorClass": type(error).__name__})
            await self.sleep(30)
            await self.close(failed_client)
            attempt = 0
            while True:
                candidate = self.factory()
                try:
                    await asyncio.wait_for(candidate.connect(), timeout=35)
                except asyncio.CancelledError:
                    await self.close(candidate)
                    raise
                except Exception as exc:
                    await self.close(candidate)
                    delay = retry_delay(exc, attempt)
                    attempt += 1
                    self.emit({"type": "reconnect_wait", "afterSeconds": delay,
                               "errorClass": type(exc).__name__})
                    await self.sleep(delay)
                else:
                    self.client = candidate
                    self.emit({"type": "reconnected", "source": "IQ_OPTION_ASYNC"})
                    return
