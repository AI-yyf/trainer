"""Shielded singleflight future helpers preventing cascading waiter cancellations."""

from __future__ import annotations

import asyncio
from typing import TypeVar

_T = TypeVar("_T")


async def await_shared_future(shared_future: asyncio.Future[_T]) -> _T:
    """Await a shared singleflight future through ``asyncio.shield`` so one
    disconnecting waiter never cancels peer waiters or clears the active flight."""
    return await asyncio.shield(shared_future)
