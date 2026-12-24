"""The investigation loop: query, update hypotheses, conclude."""

import json
from collections.abc import Awaitable, Callable
from operator import add
from pathlib import Path
from typing import Annotated, Any, Literal, TypedDict

from langchain_core.messages import (
    AIMessage,
    AnyMessage,
    HumanMessage,
    SystemMessage,
    ToolCall,
    ToolMessage,
)
from langgraph.graph import END, START, StateGraph
from opentelemetry.trace import SpanKind
from pydantic import ValidationError

from investigator.contract import Cause, Conclusion, HypothesisStatus, Incident, Verdict
from investigator.limits import Budget
from investigator.model import Model
from investigator.telemetry import tracer

PROMPTS = Path(__file__).parent / "prompts"
CONCLUDE = "conclude"

CallTool = Callable[[str, dict[str, Any]], Awaitable[str]]


class InvestigationFailed(Exception):
    """The model gave no valid conclusion. Never replaced by an invented verdict."""


_CAUSE = {"type": "string", "enum": [cause.value for cause in Cause]}
CONCLUDE_TOOL: dict[str, Any] = {
    "name": CONCLUDE,
    "description": "Finish the investigation with a verdict. Call it exactly once, at the end.",
    "parameters": {
        "type": "object",
        "required": ["verdict", "rootCauses", "hypotheses", "missingEvidence"],
        "properties": {
            "verdict": {"type": "string", "enum": [verdict.value for verdict in Verdict]},
            "rootCauses": {
                "type": "array",
                "items": _CAUSE,
                "description": "Every confirmed cause. Empty unless the verdict is confirmed.",
            },
            "hypotheses": {
                "type": "array",
                "items": {
                    "type": "object",
                    "required": ["cause", "status", "evidence"],
                    "properties": {
                        "cause": _CAUSE,
                        "status": {
                            "type": "string",
                            "enum": [status.value for status in HypothesisStatus],
                        },
                        "evidence": {
                            "type": "array",
                            "items": {"type": "string"},
                            "description": "Query ids, such as q3.",
                        },
                    },
                },
            },
            "missingEvidence": {
                "type": "string",
                "description": "Evidence that would settle the open hypotheses. May be empty.",
            },
        },
    },
}


class State(TypedDict):
    messages: Annotated[list[AnyMessage], add]
    conclusion: Conclusion | None


async def investigate(
    incident: Incident, model: Model, call_tool: CallTool, budget: Budget, model_id: str
) -> Conclusion:
    async def think(state: State) -> dict[str, Any]:
        if budget.exhausted():
            raise InvestigationFailed("The model did not give a valid conclusion within its limits")
        concluding = budget.must_conclude()
        messages = state["messages"]
        added: list[AnyMessage] = []
        if concluding:
            budget.concluding_calls += 1
            added.append(HumanMessage((PROMPTS / "must_conclude.md").read_text()))
        budget.model_calls += 1
        with tracer().start_as_current_span(f"chat {model_id}", kind=SpanKind.CLIENT) as span:
            answer = await model([*messages, *added], only_tool=CONCLUDE if concluding else None)
            usage = answer.usage_metadata
            tokens = (usage["input_tokens"], usage["output_tokens"]) if usage else (0, 0)
            span.set_attributes(
                {
                    "gen_ai.operation.name": "chat",
                    "gen_ai.provider.name": "gcp.gemini",
                    "gen_ai.request.model": model_id,
                    "gen_ai.usage.input_tokens": tokens[0],
                    "gen_ai.usage.output_tokens": tokens[1],
                }
            )
        budget.input_tokens += tokens[0]
        budget.output_tokens += tokens[1]
        return {"messages": [*added, answer]}

    async def query(state: State) -> dict[str, Any]:
        return {"messages": [await _run_tool(call) for call in _tool_calls(state)]}

    async def _run_tool(call: ToolCall) -> ToolMessage:
        if not budget.can_call_tool():
            return _reply(call, "Not run: the investigation limit is reached.")
        budget.tool_calls += 1
        with tracer().start_as_current_span(f"execute_tool {call['name']}") as span:
            span.set_attributes(
                {"gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": call["name"]}
            )
            return _reply(call, await call_tool(call["name"], call["args"]))

    async def conclude(state: State) -> dict[str, Any]:
        calls = _tool_calls(state)
        call = next(call for call in calls if call["name"] == CONCLUDE)
        try:
            # Through JSON, because strict models accept enum names only from JSON.
            return {"conclusion": Conclusion.model_validate_json(json.dumps(call["args"]))}
        except ValidationError as error:
            problems = "; ".join(
                f"{'.'.join(map(str, item['loc']))}: {item['msg']}" for item in error.errors()
            )
            return {
                "messages": [
                    _reply(c, f"Invalid conclusion: {problems}" if c is call else "Not run.")
                    for c in calls
                ]
            }

    async def remind(state: State) -> dict[str, Any]:
        return {"messages": [HumanMessage("Continue by calling a tool, or call `conclude`.")]}

    def next_step(state: State) -> Literal["query", "conclude", "remind"]:
        names = {call["name"] for call in _tool_calls(state)}
        if CONCLUDE in names:
            return "conclude"
        return "query" if names else "remind"

    graph = StateGraph(State)
    graph.add_node("think", think)
    graph.add_node("query", query)
    graph.add_node("conclude", conclude)
    graph.add_node("remind", remind)
    graph.add_edge(START, "think")
    graph.add_conditional_edges("think", next_step)
    graph.add_edge("query", "think")
    graph.add_edge("remind", "think")
    graph.add_conditional_edges(
        "conclude", lambda state: END if state["conclusion"] else "think", ["think", END]
    )

    start: State = {
        "messages": [
            SystemMessage((PROMPTS / "system.md").read_text()),
            HumanMessage(
                f"Alert: {incident.alert}\n"
                f"Time window: {incident.window.start} to {incident.window.end}\n"
                f"Incident id: {incident.incident_id}"
            ),
        ],
        "conclusion": None,
    }
    with tracer().start_as_current_span("invoke_agent investigator") as span:
        span.set_attributes(
            {
                "gen_ai.operation.name": "invoke_agent",
                "gen_ai.agent.name": "investigator",
                "gen_ai.request.model": model_id,
                "gen_ai.conversation.id": incident.incident_id,
            }
        )
        # The budget ends the loop; this only has to be out of its way.
        result = await graph.compile().ainvoke(start, {"recursion_limit": 200})
        conclusion = result["conclusion"]
        assert isinstance(conclusion, Conclusion)
        span.set_attributes(
            {
                "gen_ai.usage.input_tokens": budget.input_tokens,
                "gen_ai.usage.output_tokens": budget.output_tokens,
            }
        )
        return conclusion


def _tool_calls(state: State) -> list[ToolCall]:
    message = state["messages"][-1]
    return message.tool_calls if isinstance(message, AIMessage) else []


def _reply(call: ToolCall, text: str) -> ToolMessage:
    return ToolMessage(text, tool_call_id=call["id"] or "", name=call["name"])
