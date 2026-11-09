"""Локальна історія запитань і відповідей (SQLite, дані не залишають комп'ютер)."""
import sqlite3
from contextlib import contextmanager
from datetime import datetime, timezone

from .config import settings


@contextmanager
def _conn():
    settings.db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(settings.db_path)
    conn.row_factory = sqlite3.Row
    try:
        yield conn
        conn.commit()
    finally:
        conn.close()


def init_db() -> None:
    with _conn() as c:
        c.execute(
            """
            CREATE TABLE IF NOT EXISTS history (
                id             INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at     TEXT NOT NULL,
                question       TEXT NOT NULL,
                answer         TEXT NOT NULL,
                question_type  TEXT,
                difficulty     TEXT,
                specialization TEXT,
                mode           TEXT,
                model          TEXT
            )
            """
        )


def add_entry(**fields) -> int:
    fields["created_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    cols = ", ".join(fields)
    marks = ", ".join("?" for _ in fields)
    with _conn() as c:
        cur = c.execute(f"INSERT INTO history ({cols}) VALUES ({marks})", tuple(fields.values()))
        return cur.lastrowid


def list_entries(search: str = "", limit: int = 100) -> list[dict]:
    sql = "SELECT id, created_at, question, question_type, difficulty, specialization FROM history"
    params: list = []
    if search:
        sql += " WHERE question LIKE ? OR answer LIKE ?"
        params += [f"%{search}%", f"%{search}%"]
    sql += " ORDER BY id DESC LIMIT ?"
    params.append(limit)
    with _conn() as c:
        return [dict(r) for r in c.execute(sql, params)]


def get_entry(entry_id: int) -> dict | None:
    with _conn() as c:
        row = c.execute("SELECT * FROM history WHERE id = ?", (entry_id,)).fetchone()
        return dict(row) if row else None


def delete_entry(entry_id: int) -> None:
    with _conn() as c:
        c.execute("DELETE FROM history WHERE id = ?", (entry_id,))


def clear_all() -> None:
    with _conn() as c:
        c.execute("DELETE FROM history")
