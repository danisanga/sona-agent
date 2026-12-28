"""Read-only Elasticsearch access, bound to the indices of one incident."""

import json
import re
import urllib.error
import urllib.request
from dataclasses import dataclass
from typing import Any

MAX_ROWS = 50
MAX_CELL_CHARS = 300
MAX_TABLE_CHARS = 12_000
TIMEOUT_SECONDS = 10

_STRINGS_AND_COMMENTS = re.compile(
    r'"""(?P<triple>.*?)"""|"(?P<double>(?:\\.|[^"\\])*)"|//[^\n]*|/\*.*?\*/', re.DOTALL
)
_SOURCE = re.compile(r"\s*FROM\s+(?P<indices>[^|]+?)(?:\s+METADATA\s[^|]*)?\s*(?:\||$)", re.I)
_OTHER_SOURCES = re.compile(r"\b(?:FROM|TS|ENRICH|JOIN|ROW|SHOW|PROMQL)\s", re.I)


class QueryError(Exception):
    """A short message that tells the agent what to change."""


@dataclass(frozen=True)
class Table:
    columns: list[str]
    rows: list[list[Any]]

    def render(self) -> str:
        lines = [self.columns, *([_cell(value) for value in row] for row in self.rows)]
        text = "\n".join(" | ".join(line) for line in lines)
        if len(text) <= MAX_TABLE_CHARS:
            return text
        return text[:MAX_TABLE_CHARS] + "\n(cut off: use KEEP or STATS to return less)"


def _cell(value: object) -> str:
    text = value if isinstance(value, str) else json.dumps(value)
    text = " ".join(text.split())
    return text if len(text) <= MAX_CELL_CHARS else text[:MAX_CELL_CHARS] + "..."


def index_prefix(incident_id: str) -> str:
    """The trailing dash keeps `inc-7f3a` from matching the indices of `inc-7f3a1`."""
    return f"incident-{incident_id.removeprefix('inc-')}-"


def check_indices(esql: str, prefix: str) -> None:
    """Rejects queries outside the incident with a message the agent can act on.

    The API key enforces the same boundary inside Elasticsearch, so a query that
    slips past this check still cannot read another incident.
    """

    def blank(match: re.Match[str]) -> str:
        # Quoted index names must still be checked, so a leading string keeps its text.
        text = match["triple"] or match["double"] or ""
        return f" {text} " if re.fullmatch(r"[\w*.,:<>-]+", text) else " "

    bare = _STRINGS_AND_COMMENTS.sub(blank, esql)
    source = _SOURCE.match(bare)
    if source is None:
        raise QueryError(f"Start the query with FROM and one of the {prefix}* indices.")
    for name in source["indices"].split(","):
        if not re.fullmatch(re.escape(prefix) + r"[a-z*]+", name.strip()):
            raise QueryError(f"Only {prefix}* indices are available, not '{name.strip()}'.")
    without_strings = _STRINGS_AND_COMMENTS.sub(" ", esql)
    for command in without_strings.split("|")[1:]:
        if _OTHER_SOURCES.match(command.lstrip() + " ") or re.match(r"\s*\w+\s+JOIN\b", command):
            raise QueryError("ENRICH, JOIN and a second FROM are not available. Run two queries.")


class Elastic:
    def __init__(self, url: str, api_key: str, incident_id: str) -> None:
        self._url = url.rstrip("/")
        self._api_key = api_key
        self.prefix = index_prefix(incident_id)

    def esql(self, query: str) -> Table:
        check_indices(query, self.prefix)
        # The newline stops a trailing comment from hiding the row limit.
        body = self._post(
            "/_query?drop_null_columns=true", {"query": f"{query}\n| LIMIT {MAX_ROWS}"}
        )
        return Table([column["name"] for column in body["columns"]], body["values"])

    def fields(self) -> dict[str, dict[str, str]]:
        """Fields that hold data, per index, as name to type."""
        result: dict[str, dict[str, str]] = {}
        for index in self._indices():
            caps = self._post(
                f"/{index}/_field_caps?fields=*&filters=-metadata,-parent&include_empty_fields=false",
                {},
            )["fields"]
            # `attributes.x` can also be written `x`; list only the short name.
            short = {name for name in caps if not name.startswith(("attributes.", "resource."))}
            result[index] = {
                name: next(iter(caps[name]))
                for name in sorted(caps)
                if name in short or re.sub(r"^(resource\.)?attributes\.", "", name) not in short
            }
        return result

    def _indices(self) -> list[str]:
        table = self.esql(
            f"FROM {self.prefix}* METADATA _index | STATS docs = COUNT(*) BY _index | SORT _index"
        )
        position = table.columns.index("_index")
        return [row[position] for row in table.rows]

    def _post(self, path: str, body: dict[str, Any]) -> Any:
        request = urllib.request.Request(
            self._url + path,
            data=json.dumps(body).encode(),
            headers={
                "Authorization": f"ApiKey {self._api_key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            raise QueryError(_reason(error)) from error
        except TimeoutError as error:
            raise QueryError(
                f"The query took more than {TIMEOUT_SECONDS} s. Narrow the time range."
            ) from error


def _reason(error: urllib.error.HTTPError) -> str:
    try:
        reason = str(json.load(error)["error"]["reason"])
    except (ValueError, KeyError, TypeError):
        reason = f"Elasticsearch answered with HTTP {error.code}"
    return " ".join(reason.split())[:MAX_CELL_CHARS]
