from __future__ import annotations

from sqlalchemy import text

from alembic import op


def split_sql_script(script: str) -> list[str]:
    """Split PostgreSQL DDL at top-level semicolons, respecting quotes/comments."""
    statements: list[str] = []
    start = 0
    index = 0
    state = "normal"
    dollar_tag: str | None = None
    while index < len(script):
        char = script[index]
        next_char = script[index + 1] if index + 1 < len(script) else ""
        if state == "normal":
            if char == "'":
                state = "single"
            elif char == '"':
                state = "double"
            elif char == "-" and next_char == "-":
                state = "line_comment"
                index += 1
            elif char == "/" and next_char == "*":
                state = "block_comment"
                index += 1
            elif char == "$":
                end = script.find("$", index + 1)
                if end >= 0:
                    candidate = script[index : end + 1]
                    if candidate == "$$" or candidate[1:-1].replace("_", "a").isalnum():
                        dollar_tag = candidate
                        state = "dollar"
                        index = end
            elif char == ";":
                statement = script[start:index].strip()
                if statement:
                    statements.append(statement)
                start = index + 1
        elif state == "single":
            if char == "'":
                if next_char == "'":
                    index += 1
                else:
                    state = "normal"
            elif char == "\\":
                index += 1
        elif state == "double":
            if char == '"':
                if next_char == '"':
                    index += 1
                else:
                    state = "normal"
        elif state == "dollar":
            if dollar_tag and script.startswith(dollar_tag, index):
                index += len(dollar_tag) - 1
                state = "normal"
                dollar_tag = None
        elif state == "line_comment":
            if char == "\n":
                state = "normal"
        elif state == "block_comment":
            if char == "*" and next_char == "/":
                state = "normal"
                index += 1
        index += 1
    tail = script[start:].strip()
    if tail:
        statements.append(tail)
    if state in {"single", "double", "dollar", "block_comment"}:
        raise ValueError(f"Unterminated SQL lexical state: {state}")
    return statements


def execute_sql_script(script: str) -> None:
    """Execute a SQL script statement-by-statement for asyncpg compatibility."""
    connection = op.get_bind()
    for statement in split_sql_script(script):
        connection.execute(text(statement))
