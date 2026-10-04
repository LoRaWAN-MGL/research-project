"""Thin SQLite helpers for development. The DDL itself lives in db/schema.sql."""

from __future__ import annotations

import sqlite3
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

SCHEMA_PATH = Path(__file__).resolve().parents[2] / "db" / "schema.sql"


def connect(path: str | Path = ":memory:") -> sqlite3.Connection:
    """Open a SQLite connection with foreign keys enforced."""
    conn = sqlite3.connect(str(path))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def create_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))


def _to_sql(value: object) -> object:
    if isinstance(value, datetime):
        return value.strftime("%Y-%m-%d %H:%M:%S.%f")
    return value


def insert(conn: sqlite3.Connection, row: object) -> None:
    """Insert one model dataclass into its table."""
    values = {k: _to_sql(v) for k, v in asdict(row).items()}  # type: ignore[call-overload]
    cols = ", ".join(values)
    marks = ", ".join("?" for _ in values)
    conn.execute(f"INSERT INTO {row.__table__} ({cols}) VALUES ({marks})", list(values.values()))  # type: ignore[attr-defined]
