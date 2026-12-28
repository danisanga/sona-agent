"""A small incident in the local Elasticsearch from docker-compose.yml."""

import base64
import json
import os
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest

URL = os.environ.get("ELASTICSEARCH_URL", "http://localhost:9200")
TRACE_ID = "0af7651916cd43dd8448eb211c80319c"


def _password() -> str:
    env = Path(__file__).parents[2] / ".env"
    values = dict(line.split("=", 1) for line in env.read_text().splitlines() if "=" in line)
    return values["ELASTIC_PASSWORD"]


def admin(method: str, path: str, body: str | None = None) -> Any:
    credentials = base64.b64encode(f"elastic:{_password()}".encode()).decode()
    request = urllib.request.Request(
        URL + path,
        method=method,
        data=body.encode() if body else None,
        headers={"Authorization": f"Basic {credentials}", "Content-Type": "application/x-ndjson"}
        if path.startswith("/_bulk")
        else {"Authorization": f"Basic {credentials}", "Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


@dataclass(frozen=True)
class LoadedIncident:
    url: str
    api_key: str
    incident_id: str


@pytest.fixture(scope="session")
def incident() -> Iterator[LoadedIncident]:
    own, other = "incident-7e57a-traces", "incident-7e57b-traces"
    lines = []
    for index in (own, other):
        admin("DELETE", f"/{index}?ignore_unavailable=true")
        admin(
            "PUT",
            f"/{index}",
            json.dumps({"mappings": {"properties": {"trace_id": {"type": "keyword"}}}}),
        )
        for number in range(60):
            span = {
                "@timestamp": f"2026-12-24T10:00:{number:02}Z",
                "trace_id": TRACE_ID if number < 3 else f"{number:032x}",
                "span_id": f"{number:016x}",
                "parent_span_id": "",
                "name": "POST /orders",
                "kind": "Server",
                "duration": 1_000_000 * number,
                "status": {"code": "Ok"},
                "service": {"name": "orders"},
            }
            lines += [json.dumps({"index": {"_index": index}}), json.dumps(span)]
    admin("POST", "/_bulk?refresh=true", "\n".join(lines) + "\n")
    key = admin(
        "POST",
        "/_security/api_key",
        json.dumps(
            {
                "name": "test-incident",
                "expiration": "1h",
                "role_descriptors": {
                    "reader": {
                        "indices": [
                            {
                                "names": ["incident-7e57a-*"],
                                "privileges": ["read", "view_index_metadata"],
                            }
                        ]
                    }
                },
            }
        ),
    )
    yield LoadedIncident(URL, key["encoded"], "inc-7e57a")
    admin("DELETE", f"/{own},{other}")
    admin("DELETE", "/_security/api_key", json.dumps({"ids": [key["id"]]}))
