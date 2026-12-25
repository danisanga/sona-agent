"""MCP server with the three investigation tools. One process serves one incident."""

import json
import os
import re
from pathlib import Path

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ToolError

from tools.elastic import MAX_ROWS, Elastic, QueryError, Table


class QueryRecord:
    """Every successful query, written by the server so the model cannot change it."""

    def __init__(self, path: Path) -> None:
        self._path = path
        self._count = 0
        path.write_text("")

    def add(self, esql: str, table: Table) -> str:
        self._count += 1
        query_id = f"q{self._count}"
        entry = {"id": query_id, "esql": esql, "rowCount": len(table.rows)}
        with self._path.open("a") as file:
            file.write(json.dumps(entry) + "\n")
        return query_id


def create_server(elastic: Elastic, record: QueryRecord) -> MCPServer:
    server = MCPServer("not-confirmed-tools", log_level="WARNING")

    def run(esql: str) -> str:
        try:
            table = elastic.esql(esql)
        except QueryError as error:
            raise ToolError(str(error)) from error
        query_id = record.add(esql, table)
        note = f" (limit of {MAX_ROWS} reached)" if len(table.rows) == MAX_ROWS else ""
        return f"query id: {query_id}\nrows: {len(table.rows)}{note}\n{table.render()}"

    @server.tool()
    def list_signals() -> str:
        """List the indices, time range, services and fields available. Call this first."""
        try:
            parts = []
            for index, fields in elastic.fields().items():
                stats = elastic.esql(
                    f"FROM {index} | STATS docs = COUNT(*), from_time = MIN(@timestamp), "
                    "to_time = MAX(@timestamp), services = VALUES(service.name)"
                )
                listed = ", ".join(f"{name}:{kind}" for name, kind in fields.items())
                parts.append(f"{index}\n{stats.render()}\nfields: {listed}")
        except QueryError as error:
            raise ToolError(str(error)) from error
        return "\n\n".join(parts)

    @server.tool()
    def run_esql(query: str) -> str:
        """Run an ES|QL query on this incident's indices. Returns at most 50 rows.

        Aggregate with STATS instead of reading raw rows. Example:
        FROM incident-<id>-traces | STATS p95 = PERCENTILE(duration, 95) BY
        minute = BUCKET(@timestamp, 1 minute), service.name, name | SORT minute
        To count some rows: STATS errors = COUNT(*) WHERE http.response.status_code >= 500.
        There is no COUNT_WHERE or CASE WHEN. Test for missing values with IS NULL and
        IS NOT NULL, because comparing with null matches nothing.
        Span durations are in nanoseconds. Cite the returned query id as evidence.
        """
        return run(query)

    @server.tool()
    def get_trace(trace_id: str) -> str:
        """Return the spans of one trace in start order. Takes a 32-character hex trace id."""
        if not re.fullmatch(r"[0-9a-f]{32}", trace_id):
            raise ToolError("trace_id must be 32 lowercase hex characters, from the trace_id field")
        return run(
            f'FROM {elastic.prefix}traces | WHERE trace_id == "{trace_id}" | SORT @timestamp '
            "| KEEP @timestamp, service.name, name, kind, duration, status.code, "
            "span_id, parent_span_id"
        )

    return server


def main() -> None:
    elastic = Elastic(
        os.environ["ELASTICSEARCH_URL"],
        os.environ["ELASTICSEARCH_API_KEY"],
        os.environ["INCIDENT_ID"],
    )
    create_server(elastic, QueryRecord(Path(os.environ["QUERY_RECORD"]))).run("stdio")


if __name__ == "__main__":
    main()
