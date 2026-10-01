import asyncio
import unittest
from resilient_session import RecoverableSession, retry_delay


class FakeClient:
    def __init__(self, error=None):
        self.error = error
        self.closed = False

    async def connect(self):
        await asyncio.sleep(0)
        if self.error:
            raise self.error

    async def close(self):
        self.closed = True


class RecoveryTests(unittest.IsolatedAsyncioTestCase):
    async def test_concurrent_streams_reconnect_only_once(self):
        old = FakeClient()
        created, delays, events = [], [], []

        def factory():
            candidate = FakeClient()
            created.append(candidate)
            return candidate

        async def sleep(delay):
            delays.append(delay)
            await asyncio.sleep(0)

        session = RecoverableSession(old, factory, events.append, sleep)
        await asyncio.gather(*(session.recover(old, ConnectionError("no close frame")) for _ in range(7)))
        self.assertEqual(len(created), 1)
        self.assertEqual(delays, [30])
        self.assertIs(session.client, created[0])
        self.assertTrue(old.closed)
        self.assertEqual(events[-1]["type"], "reconnected")

    async def test_timeout_keeps_authenticated_client(self):
        old = FakeClient()
        delays = []

        async def sleep(delay):
            delays.append(delay)

        session = RecoverableSession(old, lambda: self.fail("unexpected login"), lambda _: None, sleep)
        await session.recover(old, TimeoutError("history timeout"))
        self.assertIs(session.client, old)
        self.assertFalse(old.closed)
        self.assertEqual(delays, [30])

    async def test_rate_limit_backs_off_and_recovers(self):
        old = FakeClient()
        rejected = FakeClient(RuntimeError("HTTP 429 requests_limit_exceeded"))
        ready = FakeClient()
        clients = iter([rejected, ready])
        delays = []

        async def sleep(delay):
            delays.append(delay)

        session = RecoverableSession(old, lambda: next(clients), lambda _: None, sleep)
        await session.recover(old, ConnectionError("lost"))
        self.assertEqual(delays, [30, 1800])
        self.assertTrue(rejected.closed)
        self.assertIs(session.client, ready)
        self.assertEqual(retry_delay(RuntimeError("429"), 9), 7200)


if __name__ == "__main__":
    unittest.main()
