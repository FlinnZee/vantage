"""A small, bounded thread pool for the few blocking calls the engine makes.

dnspython lookups, getaddrinfo and raw TLS handshakes all block. Running them on
asyncio's default executor would let a burst of lookups (a depth-3 run touches
dozens of hosts) grow that pool and starve everything else that uses it, so
they share this fixed-size pool instead.
"""
from __future__ import annotations

import asyncio
import concurrent.futures
import threading
from collections.abc import Callable
from typing import TypeVar

T = TypeVar("T")

THREADS = 8

_pool: concurrent.futures.ThreadPoolExecutor | None = None
_lock = threading.Lock()


def executor() -> concurrent.futures.ThreadPoolExecutor:
    global _pool
    with _lock:
        if _pool is None:
            _pool = concurrent.futures.ThreadPoolExecutor(max_workers=THREADS, thread_name_prefix="vantage-io")
        return _pool


async def run_blocking(fn: Callable[..., T], *args: object, timeout: float) -> T:
    """Run fn(*args) on the shared pool. Raises asyncio.TimeoutError after timeout seconds.

    A call that times out keeps its thread until the blocking call returns on
    its own; the pool size is what keeps that from piling up.
    """
    loop = asyncio.get_running_loop()
    fut = loop.run_in_executor(executor(), fn, *args)
    return await asyncio.wait_for(fut, timeout=timeout)


def shutdown() -> None:
    global _pool
    with _lock:
        if _pool is not None:
            _pool.shutdown(wait=False, cancel_futures=True)
            _pool = None
