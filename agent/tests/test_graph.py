"""The investigation loop with a scripted model, without API calls."""

import asyncio
import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest
from conftest import LoadedIncident
from langchain_core.messages import AIMessage, BaseMessage
from opentelemetry import trace
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from investigator.cli import run
from investigator.contract import Cause, Conclusion, HypothesisStatus, Incident, TimeWindow, Verdict
from investigator.graph import CONCLUDE, CONCLUDE_TOOL, InvestigationFailed, investigate
from investigator.limits import Budget, Stopwatch
from investigator.settings import Limits, Settings

INCIDENT = Incident(
    schema_version="1",
    incident_id="inc-7e57a",
    alert="orders is slow",
    window=TimeWindow(start="2026-12-24T10:00:00Z", end="2026-12-24T10:15:00Z"),
)
CONFIRMED = {
    "verdict": "confirmed",
    "rootCauses": ["postgres.slow_query"],
    "hypotheses": [{"cause": "postgres.slow_query", "status": "supported", "evidence": ["q1"]}],
    "missingEvidence": "",
}
CONTRADICTORY = {**CONFIRMED, "verdict": "not_confirmed"}
QUERY = {"query": "FROM incident-7e57a-traces | STATS COUNT(*)"}


def says(*calls: tuple[str, dict[str, Any]], tokens: int = 10) -> AIMessage:
    return AIMessage(
        "",
        tool_calls=[
            {"name": name, "args": args, "id": f"call-{i}"} for i, (name, args) in enumerate(calls)
        ],
        usage_metadata={"input_tokens": tokens, "output_tokens": 1, "total_tokens": tokens + 1},
    )


class ScriptedModel:
    """Gives the scripted answers in order, repeating the last one."""

    def __init__(self, *answers: AIMessage, concludes: dict[str, Any] = CONFIRMED) -> None:
        self._answers = list(answers)
        self._concludes = concludes
        self.seen: list[Sequence[BaseMessage]] = []
        self.forced = 0

    async def __call__(
        self, messages: Sequence[BaseMessage], *, only_tool: str | None = None
    ) -> AIMessage:
        self.seen.append(messages)
        if only_tool:
            self.forced += 1
            return says((only_tool, self._concludes))
        return self._answers.pop(0) if len(self._answers) > 1 else self._answers[0]


class Clock:
    def __init__(self) -> None:
        self.now = 0.0

    def __call__(self) -> float:
        return self.now


def start(
    model: ScriptedModel, limits: Limits | None = None, clock: Clock | None = None
) -> tuple[Conclusion, Budget, list[str]]:
    budget = Budget(limits or Limits(), Stopwatch(clock or Clock()))
    called: list[str] = []

    async def call_tool(name: str, arguments: dict[str, Any]) -> str:
        called.append(name)
        if clock:
            clock.now += 100
        return "query id: q1"

    return asyncio.run(investigate(INCIDENT, model, call_tool, budget, "fake")), budget, called


def test_queries_then_concludes() -> None:
    model = ScriptedModel(says(("run_esql", QUERY)), says((CONCLUDE, CONFIRMED)))
    conclusion, budget, called = start(model)
    assert conclusion.verdict is Verdict.CONFIRMED
    assert conclusion.root_causes == [Cause.SLOW_QUERY]
    assert called == ["run_esql"]
    assert (budget.input_tokens, budget.output_tokens) == (30, 3)
    assert model.seen[1][-1].content == "query id: q1"


def test_invalid_conclusion_is_sent_back_for_correction() -> None:
    model = ScriptedModel(says((CONCLUDE, CONTRADICTORY)), says((CONCLUDE, CONFIRMED)))
    conclusion, _, _ = start(model)
    assert conclusion.verdict is Verdict.CONFIRMED
    assert "rootCauses must be non-empty exactly when" in str(model.seen[1][-1].content)


def test_a_confirmed_cause_is_reviewed_once_and_can_be_withdrawn() -> None:
    withdrawn = {**CONFIRMED, "verdict": "not_confirmed", "rootCauses": []}
    model = ScriptedModel(
        says((CONCLUDE, CONFIRMED)), says(("run_esql", QUERY)), says((CONCLUDE, withdrawn))
    )
    conclusion, _, called = start(model)
    assert "skeptical colleague" in str(model.seen[1][-1].content)
    assert called == ["run_esql"]
    assert conclusion.verdict is Verdict.NOT_CONFIRMED


def test_other_verdicts_are_not_reviewed() -> None:
    model = ScriptedModel(
        says((CONCLUDE, {**CONFIRMED, "verdict": "no_incident", "rootCauses": []}))
    )
    start(model)
    assert len(model.seen) == 1


def test_the_draft_stands_when_the_review_gives_nothing_valid() -> None:
    model = ScriptedModel(says((CONCLUDE, CONFIRMED)), says((CONCLUDE, CONTRADICTORY)))
    model._concludes = CONTRADICTORY
    conclusion, budget, _ = start(model)
    assert conclusion.verdict is Verdict.CONFIRMED
    assert budget.model_calls <= Limits().model_calls


def test_text_without_a_tool_call_gets_a_reminder() -> None:
    model = ScriptedModel(AIMessage("Let me think."), says((CONCLUDE, CONFIRMED)))
    conclusion, _, _ = start(model)
    assert conclusion.verdict is Verdict.CONFIRMED


@pytest.mark.parametrize(
    ("limits", "tool_calls", "model_calls"),
    [
        pytest.param(Limits(tool_calls=3), 3, 5, id="tool calls"),
        pytest.param(Limits(model_calls=5), 2, 4, id="model calls"),
        pytest.param(Limits(tokens=22), 2, 4, id="tokens"),
        pytest.param(Limits(seconds=150), 2, 4, id="time"),
    ],
)
def test_reaching_a_limit_still_gives_a_conclusion(
    limits: Limits, tool_calls: int, model_calls: int
) -> None:
    model = ScriptedModel(says(("run_esql", QUERY)))
    conclusion, budget, called = start(model, limits, Clock())
    assert conclusion.verdict is Verdict.CONFIRMED
    assert model.forced == 2
    assert (len(called), budget.model_calls) == (tool_calls, model_calls)


def test_parallel_calls_cannot_exceed_the_tool_limit() -> None:
    model = ScriptedModel(says(*[("run_esql", QUERY)] * 5))
    _, _, called = start(model, Limits(tool_calls=3))
    assert len(called) == 3


def test_no_verdict_is_invented_when_the_model_never_concludes() -> None:
    model = ScriptedModel(says(("run_esql", QUERY)), concludes=CONTRADICTORY)
    with pytest.raises(InvestigationFailed):
        start(model, Limits(tool_calls=1))
    assert model.forced == 3


def test_model_calls_never_exceed_the_limit() -> None:
    model = ScriptedModel(AIMessage("Hmm."), concludes=CONTRADICTORY)
    with pytest.raises(InvestigationFailed):
        start(model)
    assert len(model.seen) == Limits().model_calls


def test_paused_time_does_not_count() -> None:
    clock = Clock()
    stopwatch = Stopwatch(clock)
    clock.now = 10
    with stopwatch.paused():
        clock.now = 500
    clock.now = 505
    assert stopwatch.seconds() == 15


def test_run_records_queries_from_the_server_not_the_model(
    incident: LoadedIncident, tmp_path: Path
) -> None:
    window = {"start": "2026-12-24T10:00:00Z", "end": "2026-12-24T10:01:00Z"}
    (tmp_path / "api-key").write_text(incident.api_key)
    (tmp_path / "incident.json").write_text(
        json.dumps(
            {
                "schemaVersion": "1",
                "incidentId": incident.incident_id,
                "alert": "orders is slow",
                "window": window,
            }
        )
    )
    model = ScriptedModel(
        says(("list_signals", {})),
        says(("run_esql", {"query": "FROM elsewhere"}), ("run_esql", QUERY)),
        says((CONCLUDE, CONFIRMED)),
    )
    result = asyncio.run(
        run(tmp_path, incident.url, Settings.from_env({}), lambda tools, stopwatch: model)
    )
    assert [(q.id, q.esql, q.row_count) for q in result.queries] == [("q1", QUERY["query"], 1)]
    assert result.usage.input_tokens == 40
    replies = [str(message.content) for message in model.seen[2][-2:]]
    assert replies[0].startswith("Error: ")
    assert "Only incident-7e57a-* indices are available" in replies[0]


def test_one_investigation_is_one_trace() -> None:
    exporter = InMemorySpanExporter()
    provider = TracerProvider()
    provider.add_span_processor(SimpleSpanProcessor(exporter))
    trace.set_tracer_provider(provider)
    start(ScriptedModel(says(("run_esql", QUERY)), says((CONCLUDE, CONFIRMED))))

    spans = {span.name: span for span in exporter.get_finished_spans()}
    assert set(spans) == {"invoke_agent investigator", "chat fake", "execute_tool run_esql"}
    assert len({span.context.trace_id for span in spans.values() if span.context}) == 1
    chat = spans["chat fake"].attributes or {}
    assert chat["gen_ai.usage.input_tokens"] == 10
    assert (spans["execute_tool run_esql"].attributes or {})["gen_ai.tool.name"] == "run_esql"


def test_conclude_tool_offers_exactly_what_the_contract_accepts() -> None:
    fields = CONCLUDE_TOOL["parameters"]["properties"]
    hypothesis = fields["hypotheses"]["items"]["properties"]
    assert fields["verdict"]["enum"] == list(Verdict)
    assert fields["rootCauses"]["items"]["enum"] == list(Cause)
    assert hypothesis["cause"]["enum"] == list(Cause)
    assert set(hypothesis["status"]["enum"]) == set(HypothesisStatus)
