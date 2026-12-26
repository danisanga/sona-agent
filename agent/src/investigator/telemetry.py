"""Traces of the agent itself, following the OpenTelemetry GenAI conventions.

Stored outside the incident's indices, so the agent cannot read them.
"""

import os
from collections.abc import Iterator
from contextlib import contextmanager

from opentelemetry import trace
from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
from opentelemetry.sdk.resources import Resource
from opentelemetry.sdk.trace import TracerProvider
from opentelemetry.sdk.trace.export import BatchSpanProcessor

SERVICE_NAME = "not-confirmed-agent"


@contextmanager
def exported_traces() -> Iterator[None]:
    """Does nothing unless a collector is configured, so an investigation never needs one."""
    if not os.environ.get("OTEL_EXPORTER_OTLP_ENDPOINT"):
        yield
        return
    provider = TracerProvider(resource=Resource.create({"service.name": SERVICE_NAME}))
    provider.add_span_processor(BatchSpanProcessor(OTLPSpanExporter(timeout=5)))
    trace.set_tracer_provider(provider)
    try:
        yield
    finally:
        provider.shutdown()


def tracer() -> trace.Tracer:
    return trace.get_tracer("investigator")
