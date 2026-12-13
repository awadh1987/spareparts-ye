from __future__ import annotations

import os
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.engine import make_url

TEST_STAFF_TOKEN = "test-staff-token-b1"
TEST_ADMIN_TOKEN = "test-admin-token-b1"

_FORBIDDEN_DBS = {"spareparts_ye", "spmp_platform", "postgres", "template0", "template1"}
_FORBIDDEN_SUBSTRINGS = ("eventledger", "trading_ye", "trading-ye", "uas_qat", "uas-qat")


def _read_dotenv_value(key: str) -> str:
    env_path = Path(__file__).resolve().parents[1] / ".env"
    if not env_path.is_file():
        return ""
    for line in env_path.read_text(encoding="utf-8", errors="ignore").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, _, v = stripped.partition("=")
        if k.strip() == key:
            return v.strip().strip('"').strip("'")
    return ""


def assert_safe_test_database_url(raw_url: str, env_label: str = "DATABASE_URL") -> str:
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise pytest.UsageError(
            f"Refusing to start pytest: {env_label} is unset. "
            "Set SPMP_TEST_DATABASE_URL to an isolated disposable *_test PostgreSQL database."
        )
    try:
        url = make_url(cleaned)
    except Exception as exc:
        raise pytest.UsageError(
            f"Refusing to start pytest: invalid {env_label} URL ({type(exc).__name__})."
        ) from exc

    db_name = (url.database or "").strip().lower()
    host = (url.host or "").strip().lower()

    if not url.drivername.startswith("postgresql"):
        raise pytest.UsageError(
            f"Refusing to start pytest: {env_label} must use a PostgreSQL driver."
        )
    if host not in {"127.0.0.1", "localhost", "::1"}:
        raise pytest.UsageError(
            f"Refusing to start pytest: {env_label} host {host!r} is not loopback."
        )
    if (
        not db_name
        or db_name in _FORBIDDEN_DBS
        or any(blocked in db_name for blocked in _FORBIDDEN_SUBSTRINGS)
    ):
        raise pytest.UsageError(
            f"Refusing to start pytest against protected/live database {db_name!r} ({env_label})."
        )
    if not (db_name.startswith("test_") or db_name.endswith("_test") or "_test_" in db_name):
        raise pytest.UsageError(
            f"Refusing to start pytest: {env_label} database {db_name!r} must use a *_test / test_* name."
        )
    return cleaned


_raw_test_db_url = (
    os.environ.get("SPMP_TEST_DATABASE_URL")
    or os.environ.get("DATABASE_URL")
    or _read_dotenv_value("DATABASE_URL")
).strip()
_safe_test_db_url = assert_safe_test_database_url(
    _raw_test_db_url, "SPMP_TEST_DATABASE_URL / DATABASE_URL"
)
os.environ["DATABASE_URL"] = _safe_test_db_url

_raw_test_platform_url = os.environ.get("SPMP_TEST_PLATFORM_DATABASE_URL", "").strip()
if _raw_test_platform_url:
    _safe_test_platform_url = assert_safe_test_database_url(
        _raw_test_platform_url, "SPMP_TEST_PLATFORM_DATABASE_URL"
    )
    os.environ["SPMP_PLATFORM_DATABASE_URL"] = _safe_test_platform_url
else:
    os.environ["SPMP_PLATFORM_DATABASE_URL"] = ""

os.environ["APP_ENV"] = "test"
os.environ["API_WRITE_TOKEN"] = TEST_STAFF_TOKEN
os.environ["API_ADMIN_TOKEN"] = TEST_ADMIN_TOKEN

from app.main import engine, settings  # noqa: E402

assert_safe_test_database_url(settings.database_url, "settings.database_url")
settings.app_env = "test"
settings.api_write_token = TEST_STAFF_TOKEN
settings.api_admin_token = TEST_ADMIN_TOKEN
if not _raw_test_platform_url:
    settings.platform_database_url = None


@pytest_asyncio.fixture(autouse=True)
async def _dispose_engine_each_test():
    assert_safe_test_database_url(settings.database_url, "settings.database_url")
    settings.app_env = "test"
    settings.api_write_token = TEST_STAFF_TOKEN
    settings.api_admin_token = TEST_ADMIN_TOKEN
    if not _raw_test_platform_url:
        settings.platform_database_url = None
    yield
    await engine.dispose()
