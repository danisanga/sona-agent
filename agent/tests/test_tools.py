import asyncio
import json
from pathlib import Path

import pytest
from conftest import TRACE_ID, LoadedIncident
from mcp.client import Client

from tools.elastic import MAX_ROWS, Elastic, QueryError, check_indices
from tools.server import QueryRecord, create_server

PREFIX = "incident-7f3a-"


@pytest.mark.parametrize(
    "query",
    [
        "FROM incident-7f3a-traces",
        "from incident-7f3a-* METADATA _index | LIMIT 1",
        'FROM "incident-7f3a-logs", incident-7f3a-traces | WHERE name == "FROM other | JOIN x"',
        "FROM incident-7f3a-traces // FROM elsewhere\n| STATS COUNT(*)",
    ],
)
def test_allows_queries_on_own_incident(query: str) -> None:
    check_indices(query, PREFIX)


@pytest.mark.parametrize(
    "query",
    [
        "FROM incident-7f3b-traces",
        "FROM incident-*",
        "FROM *",
        "FROM incident-7f3a-traces, incident-7f3b-traces",
        'FROM "incident-7f3b-traces"',
        "FROM incident-7f3a-*,-incident-7f3a-logs,.kibana",
        "FROM other:incident-7f3a-traces",
        "FROM incident-7f3a-traces, (FROM incident-7f3b-traces)",
        "FROM incident-7f3a-traces | LOOKUP JOIN incident-7f3b-x ON trace_id",
        "FROM incident-7f3a-traces | ENRICH labels",
        "FROM /* incident-7f3a-traces */ incident-7f3b-traces",
        "SHOW INFO",
        "ROW a = 1",
        "",
    ],
)
def test_rejects_queries_outside_the_incident(query: str) -> None:
    with pytest.raises(QueryError):
        check_indices(query, PREFIX)


def test_api_key_alone_blocks_other_incidents(incident: LoadedIncident) -> None:
    """Bypasses the text check, to prove Elasticsearch enforces the boundary itself."""
    elastic = Elastic(incident.url, incident.api_key, "inc-7e57b")
    with pytest.raises(QueryError, match="Unknown index|unauthorized"):
        elastic.esql("FROM incident-7e57b-traces")


def call(incident: LoadedIncident, record: Path, tool: str, **arguments: str) -> tuple[bool, str]:
    server = create_server(
        Elastic(incident.url, incident.api_key, incident.incident_id), QueryRecord(record)
    )

    async def run() -> tuple[bool, str]:
        async with Client(server) as client:
            result = await client.call_tool(tool, arguments)
            return bool(result.is_error), "".join(getattr(c, "text", "") for c in result.content)

    return asyncio.run(run())


def test_limits_rows_and_records_the_query(incident: LoadedIncident, tmp_path: Path) -> None:
    record = tmp_path / "queries.jsonl"
    query = "FROM incident-7e57a-traces // no limit"
    failed, text = call(incident, record, "run_esql", query=query)
    assert not failed
    assert text.startswith(f"query id: q1\nrows: {MAX_ROWS} (limit of {MAX_ROWS} reached)")
    assert json.loads(record.read_text()) == {"id": "q1", "esql": query, "rowCount": MAX_ROWS}


def test_errors_are_short_and_not_recorded(incident: LoadedIncident, tmp_path: Path) -> None:
    record = tmp_path / "queries.jsonl"
    query = "FROM incident-7e57a-traces | KEEP nonsense"
    failed, text = call(incident, record, "run_esql", query=query)
    assert failed
    assert "nonsense" in text
    assert len(text) < 400
    assert record.read_text() == ""


def test_get_trace_returns_only_that_trace(incident: LoadedIncident, tmp_path: Path) -> None:
    failed, text = call(incident, tmp_path / "q", "get_trace", trace_id=TRACE_ID)
    assert not failed
    assert "rows: 3\n" in text


def test_get_trace_rejects_anything_but_a_trace_id(
    incident: LoadedIncident, tmp_path: Path
) -> None:
    failed, _ = call(incident, tmp_path / "q", "get_trace", trace_id='" OR true OR "')
    assert failed


def test_list_signals_describes_the_data(incident: LoadedIncident, tmp_path: Path) -> None:
    failed, text = call(incident, tmp_path / "q", "list_signals")
    assert not failed, text
    assert "incident-7e57a-traces" in text
    assert "7e57b" not in text
    assert "duration:long" in text
    assert "orders" in text
