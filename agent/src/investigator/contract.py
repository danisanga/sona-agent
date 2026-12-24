"""The files exchanged with the evaluator. Mirrors `contracts/*.schema.json`.

There is deliberately no model for the label: the agent must never read one.
"""

from enum import StrEnum
from typing import Annotated, Literal, Self

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel


class Cause(StrEnum):
    CONNECTION_LEAK = "orders.connection_leak"
    SLOW_QUERY = "postgres.slow_query"
    PAYMENTS_LATENCY = "payments.latency"
    BAD_RELEASE = "orders.bad_release"
    PAYMENTS_UNAVAILABLE = "payments.unavailable"
    MEMORY_PRESSURE = "orders.memory_pressure"


class Verdict(StrEnum):
    CONFIRMED = "confirmed"
    NOT_CONFIRMED = "not_confirmed"
    NO_INCIDENT = "no_incident"


class HypothesisStatus(StrEnum):
    OPEN = "open"
    RULED_OUT = "ruled_out"
    SUPPORTED = "supported"


IncidentId = Annotated[str, Field(pattern=r"^inc-[0-9a-f]{4,}$")]
QueryId = Annotated[str, Field(pattern=r"^q[1-9][0-9]*$")]
NonEmptyText = Annotated[str, Field(min_length=1)]
Count = Annotated[int, Field(ge=0)]
UtcTimestamp = Annotated[
    str,
    Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$"),
]


class ContractModel(BaseModel):
    """Strict, so Python rejects the same files as the JSON Schema and Zod."""

    model_config = ConfigDict(
        alias_generator=to_camel,
        extra="forbid",
        frozen=True,
        strict=True,
        validate_by_alias=True,
        validate_by_name=True,
    )


class TimeWindow(ContractModel):
    start: UtcTimestamp
    end: UtcTimestamp


class Incident(ContractModel):
    schema_version: Literal["1"]
    incident_id: IncidentId
    alert: NonEmptyText
    window: TimeWindow


class Hypothesis(ContractModel):
    cause: Cause
    status: HypothesisStatus
    evidence: list[NonEmptyText]


class Query(ContractModel):
    id: QueryId
    esql: NonEmptyText
    row_count: Count


class Usage(ContractModel):
    input_tokens: Count
    output_tokens: Count
    duration_ms: Count


class Conclusion(ContractModel):
    """The part of an investigation that the model decides."""

    verdict: Verdict
    root_causes: list[Cause]
    hypotheses: list[Hypothesis]
    missing_evidence: str

    @model_validator(mode="after")
    def root_causes_match_verdict(self) -> Self:
        if (self.verdict is Verdict.CONFIRMED) != bool(self.root_causes):
            raise ValueError("rootCauses must be non-empty exactly when the verdict is confirmed")
        if len(set(self.root_causes)) != len(self.root_causes):
            raise ValueError("rootCauses must not repeat a cause")
        return self


class Investigation(Conclusion):
    """The conclusion, plus what code recorded about how it was reached."""

    schema_version: Literal["1"]
    incident_id: IncidentId
    queries: list[Query]
    usage: Usage
