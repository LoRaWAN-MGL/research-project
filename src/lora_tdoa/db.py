"""Database access for SQLite (development) and PostgreSQL (target). The DDL is db/schema.sql.

Code elsewhere writes SQL with `?` placeholders and plain `conn.execute(...)`. For PostgreSQL the
connection is wrapped so that `?` becomes `%s`; nothing else differs.
"""

from __future__ import annotations

import sqlite3
import uuid
from dataclasses import asdict
from datetime import datetime
from pathlib import Path
from typing import Any

try:  # optional: pip install ".[postgres]"
    import psycopg
except ImportError:  # pragma: no cover
    psycopg = None

SCHEMA_PATH = Path(__file__).resolve().parents[2] / "db" / "schema.sql"


class PgConnection:
    """psycopg connection with the small sqlite3-style surface this project uses."""

    def __init__(self, raw: Any, schema: str | None = None) -> None:
        self.raw = raw
        self.schema = schema

    def execute(self, sql: str, params: tuple | list = ()):
        cur = self.raw.cursor()
        if params:
            cur.execute(sql.replace("?", "%s"), params)
        else:
            cur.execute(sql)  # no parameters, so a multi-statement script is allowed
        return cur

    def executescript(self, sql: str) -> None:
        self.execute(sql)
        self.commit()

    def commit(self) -> None:
        self.raw.commit()

    def rollback(self) -> None:
        self.raw.rollback()

    def close(self) -> None:
        self.raw.close()

    def drop_schema(self) -> None:
        """Drop the private schema created by connect(..., schema=...). For tests."""
        self.rollback()
        if self.schema:
            self.execute(f'DROP SCHEMA IF EXISTS "{self.schema}" CASCADE')
            self.commit()


Conn = sqlite3.Connection | PgConnection
INTEGRITY_ERRORS: tuple[type[Exception], ...] = (sqlite3.IntegrityError,) + (
    (psycopg.errors.IntegrityError,) if psycopg is not None else ())


def is_postgres(target: str | Path) -> bool:
    return str(target).startswith(("postgresql://", "postgres://"))


def connect(target: str | Path = ":memory:", schema: str | None = None) -> Conn:
    """Open SQLite (a path or ':memory:') or PostgreSQL (a postgresql:// URL).

    For PostgreSQL, `schema` selects a private schema, created if missing. Tests use this to stay
    isolated from each other.
    """
    if is_postgres(target):
        if psycopg is None:
            raise RuntimeError("PostgreSQL support needs psycopg: pip install '.[postgres]'")
        conn = PgConnection(psycopg.connect(str(target)), schema)
        if schema:
            conn.execute(f'CREATE SCHEMA IF NOT EXISTS "{schema}"')
            conn.execute(f'SET search_path TO "{schema}"')
            conn.commit()
        return conn
    conn = sqlite3.connect(str(target))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def new_test_schema_name() -> str:
    return "t_" + uuid.uuid4().hex[:12]


def create_schema(conn: Conn) -> None:
    conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))


def has_schema(conn: Conn) -> bool:
    if isinstance(conn, PgConnection):
        return conn.execute("SELECT to_regclass('runs') IS NOT NULL").fetchone()[0]
    return conn.execute("SELECT 1 FROM sqlite_master WHERE name = 'runs'").fetchone() is not None


def table_names(conn: Conn) -> set[str]:
    if isinstance(conn, PgConnection):
        rows = conn.execute("SELECT table_name FROM information_schema.tables "
                            "WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'")
    else:
        rows = conn.execute("SELECT name FROM sqlite_master WHERE type = 'table'")
    return {r[0] for r in rows.fetchall()}


def table_columns(conn: Conn, table: str) -> set[str]:
    if isinstance(conn, PgConnection):
        rows = conn.execute("SELECT column_name FROM information_schema.columns "
                            "WHERE table_schema = current_schema() AND table_name = ?", (table,))
        return {r[0] for r in rows.fetchall()}
    return {r[1] for r in conn.execute(f"PRAGMA table_info({table})")}


def _to_sql(value: object) -> object:
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M:%S.%f")
    return value


def insert(conn: Conn, row: object) -> None:
    """Insert one model dataclass into its table."""
    values = {k: _to_sql(v) for k, v in asdict(row).items()}  # type: ignore[call-overload]
    cols = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn.execute(f"INSERT INTO {row.__table__} ({cols}) VALUES ({marks})", list(values.values()))  # type: ignore[attr-defined]
