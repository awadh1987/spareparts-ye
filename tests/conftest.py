from __future__ import annotations

import os

import pytest_asyncio

os.environ.setdefault("APP_ENV", "test")

from app.main import engine  # noqa: E402


@pytest_asyncio.fixture(autouse=True)
async def _dispose_engine_each_test():
    yield
    await engine.dispose()
