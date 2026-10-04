"""Shared fixtures. Database tests run on SQLite and, when reachable, on PostgreSQL.

Start the local PostgreSQL with `docker compose up -d --wait`. Override the target with the
LORA_TDOA_PG_URL environment variable. Without a reachable server the PostgreSQL variants skip.
Each PostgreSQL test works in its own schema, which is dropped afterwards.
"""

import os

import pytest

from lora_tdoa import db

PG_URL = os.environ.get("LORA_TDOA_PG_URL", "postgresql://lora_tdoa:lora_tdoa@127.0.0.1:55432/lora_tdoa")
BACKENDS = ["sqlite", "postgres"]


def _pg_reachable() -> bool:
    if db.psycopg is None:
        return False
    try:
        db.psycopg.connect(PG_URL, connect_timeout=2).close()
        return True
    except Exception:
        return False


def open_db(kind: str):
    """A fresh database with the schema loaded, on the given backend."""
    if kind == "sqlite":
        conn = db.connect()
    else:
        if not _pg_reachable():
            pytest.skip("PostgreSQL not reachable (docker compose up -d --wait)")
        conn = db.connect(PG_URL, schema=db.new_test_schema_name())
    db.create_schema(conn)
    return conn


def close_db(conn) -> None:
    if isinstance(conn, db.PgConnection):
        conn.drop_schema()
    conn.close()


@pytest.fixture(params=BACKENDS)
def conn(request):
    c = open_db(request.param)
    yield c
    close_db(c)
