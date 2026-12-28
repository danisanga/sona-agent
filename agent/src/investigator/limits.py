"""Hard limits of one investigation."""

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager

from investigator.settings import Limits

# Kept back so the model can conclude, review its conclusion, and correct an invalid one.
CONCLUDING_CALLS = 3


class Stopwatch:
    """Measures investigation time, leaving out time spent waiting for the API's rate limit."""

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._start = clock()
        self._paused = 0.0

    @contextmanager
    def paused(self) -> Iterator[None]:
        start = self._clock()
        try:
            yield
        finally:
            self._paused += self._clock() - start

    def seconds(self) -> float:
        return self._clock() - self._start - self._paused


class Budget:
    def __init__(self, limits: Limits, stopwatch: Stopwatch) -> None:
        self._limits = limits
        self.stopwatch = stopwatch
        self.tool_calls = 0
        self.model_calls = 0
        self.input_tokens = 0
        self.output_tokens = 0
        self.concluding_calls = 0

    def must_conclude(self) -> bool:
        return (
            self.model_calls >= self._limits.model_calls - CONCLUDING_CALLS
            or self.tool_calls >= self._limits.tool_calls
            or self.stopwatch.seconds() >= self._limits.seconds
            or self.input_tokens + self.output_tokens >= self._limits.tokens
        )

    def can_call_tool(self) -> bool:
        return (
            self.tool_calls < self._limits.tool_calls
            and self.stopwatch.seconds() < self._limits.seconds
        )

    def exhausted(self) -> bool:
        return (
            self.model_calls >= self._limits.model_calls
            or self.concluding_calls >= CONCLUDING_CALLS
        )
