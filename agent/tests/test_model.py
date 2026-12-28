"""Quota handling with a fake API and a fake clock."""

import asyncio
from pathlib import Path

import pytest
from google.genai.errors import APIError
from langchain_core.messages import AIMessage

from investigator.limits import Stopwatch
from investigator.model import (
    MAX_ATTEMPTS,
    CallLog,
    ConfigurationError,
    QuotaExhausted,
    call_within_quota,
)

ANSWER = AIMessage("ok")


class FakeTime:
    def __init__(self) -> None:
        self.now = 1_800_000_000.0

    def __call__(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.now += seconds


def api_error(code: int, quota_id: str = "", retry: str = "") -> APIError:
    details = [{"quotaId": quota_id}, {"retryDelay": retry}]
    return APIError(code, {"error": {"code": code, "message": "no", "details": details}})


class Api:
    """Raises the given errors in order, then answers."""

    def __init__(self, time: FakeTime, *errors: Exception) -> None:
        self._time = time
        self._errors = list(errors)
        self.calls: list[float] = []

    async def __call__(self) -> AIMessage:
        self.calls.append(self._time.now)
        if self._errors:
            raise self._errors.pop(0)
        return ANSWER


def log(path: Path, time: FakeTime, per_minute: int = 15, per_day: int = 500) -> CallLog:
    return CallLog(path / "calls.log", per_minute, per_day, now=time, sleep=time.sleep)


def call(api: Api, calls: CallLog, time: FakeTime, stopwatch: Stopwatch | None = None) -> AIMessage:
    return asyncio.run(call_within_quota(api, calls, stopwatch or Stopwatch(time)))


def test_never_exceeds_calls_per_minute_across_processes(tmp_path: Path) -> None:
    time = FakeTime()
    api = Api(time)
    for _ in range(20):
        # A new log each time, as when every investigation is its own process.
        call(api, log(tmp_path, time, per_minute=5), time)
        time.now += 1
    for start in api.calls:
        assert len([c for c in api.calls if start <= c < start + 60]) <= 5


def test_waiting_for_the_quota_is_not_investigation_time(tmp_path: Path) -> None:
    time = FakeTime()
    api = Api(time, api_error(429, "GenerateRequestsPerMinutePerProjectPerModel", "30s"))
    stopwatch = Stopwatch(time)
    before = time.now
    assert call(api, log(tmp_path, time), time, stopwatch) is ANSWER
    assert time.now - before >= 30
    assert stopwatch.seconds() == pytest.approx(0)


def test_daily_limit_stops_before_calling(tmp_path: Path) -> None:
    time = FakeTime()
    api = Api(time)
    for _ in range(3):
        call(api, log(tmp_path, time, per_day=3), time)
    with pytest.raises(QuotaExhausted):
        call(api, log(tmp_path, time, per_day=3), time)
    assert len(api.calls) == 3
    time.now += 24 * 3600
    assert call(api, log(tmp_path, time, per_day=3), time) is ANSWER


def test_daily_quota_error_is_not_retried(tmp_path: Path) -> None:
    time = FakeTime()
    api = Api(time, api_error(429, "GenerateRequestsPerDayPerProjectPerModel-FreeTier"))
    with pytest.raises(QuotaExhausted):
        call(api, log(tmp_path, time), time)
    assert len(api.calls) == 1


def test_outage_is_retried_then_left_pending(tmp_path: Path) -> None:
    time = FakeTime()
    api = Api(time, *[api_error(503)] * MAX_ATTEMPTS)
    with pytest.raises(QuotaExhausted):
        call(api, log(tmp_path, time), time)
    assert len(api.calls) == MAX_ATTEMPTS


def test_rejected_key_is_a_configuration_error(tmp_path: Path) -> None:
    time = FakeTime()
    with pytest.raises(ConfigurationError):
        call(Api(time, api_error(403)), log(tmp_path, time), time)


def test_other_errors_are_not_hidden(tmp_path: Path) -> None:
    time = FakeTime()
    with pytest.raises(ZeroDivisionError):
        call(Api(time, ZeroDivisionError()), log(tmp_path, time), time)
