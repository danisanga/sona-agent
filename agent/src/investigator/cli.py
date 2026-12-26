"""`investigate`: one incident in, one investigation file out."""

import argparse
import asyncio
import json
import os
import sys
import tempfile
import urllib.error
import urllib.request
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from mcp.client import Client
from mcp.client.stdio import StdioServerParameters
from mcp.types import TextContent

from investigator.contract import Incident, Investigation, Query, Usage
from investigator.graph import CONCLUDE_TOOL, CallTool, investigate
from investigator.limits import Budget, Stopwatch
from investigator.model import CallLog, ConfigurationError, Gemini, Model, QuotaExhausted
from investigator.settings import Settings
from investigator.telemetry import exported_traces

# From sysexits.h. The evaluator treats any other failure as the agent's own.
EXIT_TRY_LATER = 75
EXIT_CONFIGURATION = 78

MakeModel = Callable[[list[dict[str, Any]], Stopwatch], Model]


@asynccontextmanager
async def tool_server(
    url: str, api_key: str, incident_id: str, record: Path
) -> AsyncIterator[tuple[list[dict[str, Any]], CallTool]]:
    server = StdioServerParameters(
        command=sys.executable,
        args=["-m", "tools.server"],
        env={
            "ELASTICSEARCH_URL": url,
            "ELASTICSEARCH_API_KEY": api_key,
            "INCIDENT_ID": incident_id,
            "QUERY_RECORD": str(record),
        },
    )
    async with Client(server) as client:
        tools = [
            {
                "name": tool.name,
                "description": tool.description or "",
                "parameters": tool.input_schema,
            }
            for tool in (await client.list_tools()).tools
        ]
        known = {tool["name"] for tool in tools}

        async def call_tool(name: str, arguments: dict[str, Any]) -> str:
            if name not in known:
                return f"Error: there is no tool named {name}."
            result = await client.call_tool(name, arguments)
            text = "\n".join(c.text for c in result.content if isinstance(c, TextContent))
            return f"Error: {text}" if result.is_error else text

        yield tools, call_tool


async def run(session: Path, url: str, settings: Settings, make_model: MakeModel) -> Investigation:
    """`session` holds what `load` prepared for the agent: the incident and an API key."""
    incident = Incident.model_validate_json((session / "incident.json").read_text())
    api_key = (session / "api-key").read_text().strip()
    with tempfile.TemporaryDirectory() as directory:
        record = Path(directory) / "queries.jsonl"
        async with tool_server(url, api_key, incident.incident_id, record) as (tools, call_tool):
            stopwatch = Stopwatch()
            budget = Budget(settings.limits, stopwatch)
            model = make_model([*tools, CONCLUDE_TOOL], stopwatch)
            conclusion = await investigate(incident, model, call_tool, budget, settings.model_id)
        queries = [Query.model_validate_json(line) for line in record.read_text().splitlines()]
    return Investigation(
        schema_version="1",
        incident_id=incident.incident_id,
        **dict(conclusion),
        queries=queries,
        usage=Usage(
            input_tokens=budget.input_tokens,
            output_tokens=budget.output_tokens,
            duration_ms=round(stopwatch.seconds() * 1000),
        ),
    )


def _load_env_file() -> None:
    path = Path(".env")
    if path.exists():
        for line in path.read_text().splitlines():
            name, separator, value = line.partition("=")
            if separator and not name.startswith("#"):
                os.environ.setdefault(name.strip(), value.strip())


def _check_elasticsearch(url: str) -> None:
    try:
        urllib.request.urlopen(url, timeout=5).close()
    except urllib.error.HTTPError:
        pass  # Asking for credentials still proves it is running.
    except OSError as error:
        raise ConfigurationError(f"Elasticsearch does not answer at {url}: {error}") from error


def _investigate_with_gemini(incident_id: str, out: Path, settings: Settings) -> None:
    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        raise ConfigurationError("GEMINI_API_KEY is not set in .env")
    session = Path("out/incidents") / incident_id
    if not session.is_dir():
        raise ConfigurationError(f"Run `load --incident {incident_id}` first")
    url = os.environ.get("ELASTICSEARCH_URL") or "http://localhost:9200"
    _check_elasticsearch(url)
    calls = CallLog(Path("out/model-calls.log"), settings.calls_per_minute, settings.calls_per_day)

    def make_model(tools: list[dict[str, Any]], stopwatch: Stopwatch) -> Model:
        return Gemini(settings, api_key, tools, calls, stopwatch)

    with exported_traces():
        result = asyncio.run(run(session, url, settings, make_model))
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(result.model_dump_json(by_alias=True, indent=2) + "\n")
    print(f"{result.verdict}: {', '.join(result.root_causes) or 'no cause named'} -> {out}")


def main() -> None:
    parser = argparse.ArgumentParser(prog="investigate", description=__doc__)
    parser.add_argument("--incident", help="id of an incident prepared by `load`")
    parser.add_argument("--out", type=Path)
    parser.add_argument(
        "--describe", action="store_true", help="print the model, settings and prompt version"
    )
    arguments = parser.parse_args()
    _load_env_file()
    settings = Settings.from_env()
    if arguments.describe:
        print(json.dumps(settings.describe()))
        return
    if not (arguments.incident and arguments.out):
        parser.error("--incident and --out are required")
    try:
        _investigate_with_gemini(arguments.incident, arguments.out, settings)
    except BaseException as error:
        quota = _find(error, QuotaExhausted)
        configuration = _find(error, ConfigurationError)
        if quota:
            print(f"Try again later: {quota}", file=sys.stderr)
            sys.exit(EXIT_TRY_LATER)
        if configuration:
            print(f"Configuration: {configuration}", file=sys.stderr)
            sys.exit(EXIT_CONFIGURATION)
        raise


def _find[E: BaseException](error: BaseException, kind: type[E]) -> E | None:
    """The tool server runs in a task group, which wraps errors in groups."""
    if isinstance(error, kind):
        return error
    if isinstance(error, BaseExceptionGroup):
        return next((found for e in error.exceptions if (found := _find(e, kind))), None)
    return None
