from __future__ import annotations

import os

import pytest_asyncio

TEST_STAFF_TOKEN = "test-staff-token-b1"
TEST_ADMIN_TOKEN = "test-admin-token-b1"

os.environ["APP_ENV"] = "test"
os.environ["API_WRITE_TOKEN"] = TEST_STAFF_TOKEN
os.environ["API_ADMIN_TOKEN"] = TEST_ADMIN_TOKEN

from app.main import engine, settings  # noqa: E402

settings.app_env = "test"
settings.api_write_token = TEST_STAFF_TOKEN
settings.api_admin_token = TEST_ADMIN_TOKEN


@pytest_asyncio.fixture(autouse=True)
async def _dispose_engine_each_test():
    settings.app_env = "test"
    settings.api_write_token = TEST_STAFF_TOKEN
    settings.api_admin_token = TEST_ADMIN_TOKEN
    yield
    await engine.dispose()
