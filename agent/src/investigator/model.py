"""Calls Gemini within its free quota."""

import asyncio
import re
import time
from collections.abc import Awaitable, Callable, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any, Protocol
from zoneinfo import ZoneInfo

from google.genai.errors import APIError
from langchain_core.messages import AIMessage, BaseMessage
from langchain_google_genai import ChatGoogleGenerativeAI

from investigator.limits import Stopwatch
from investigator.settings import Settings

# Google resets daily quotas at midnight Pacific time.
QUOTA_DAY = ZoneInfo("America/Los_Angeles")
MAX_ATTEMPTS = 6
CALL_TIMEOUT_SECONDS = 90


class QuotaExhausted(Exception):
    """No answer is possible for now. The run stays pending and is not a failure."""


class ConfigurationError(Exception):
    """Every run would fail in the same way, so none should be scored."""


class Model(Protocol):
    async def __call__(
        self, messages: Sequence[BaseMessage], *, only_tool: str | None = None
    ) -> AIMessage: ...


class CallLog:
    """Call times in a file, because the quota is shared by one process per investigation."""

    def __init__(
        self,
        path: Path,
        per_minute: int,
        per_day: int,
        now: Callable[[], float] = time.time,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        self._path = path
        self._per_minute = per_minute
        self._per_day = per_day
        self._now = now
        self.sleep = sleep

    async def wait_for_turn(self) -> None:
        while True:
            now = self._now()
            calls = self._today(now)
            if len(calls) >= self._per_day:
                raise QuotaExhausted(f"{self._per_day} model calls already made today")
            recent = [call for call in calls if call > now - 60]
            if len(recent) < self._per_minute:
                break
            await self.sleep(recent[-self._per_minute] + 60 - now + 0.05)
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._path.write_text("".join(f"{call}\n" for call in [*calls, now]))

    def _today(self, now: float) -> list[float]:
        if not self._path.exists():
            return []
        today = datetime.fromtimestamp(now, QUOTA_DAY).date()
        calls = [float(line) for line in self._path.read_text().split()]
        # Yesterday's last minute still counts towards the limit per minute.
        return [
            call
            for call in calls
            if datetime.fromtimestamp(call, QUOTA_DAY).date() == today or call > now - 60
        ]


async def call_within_quota(
    request: Callable[[], Awaitable[AIMessage]], calls: CallLog, stopwatch: Stopwatch
) -> AIMessage:
    delay = 5.0
    for _ in range(MAX_ATTEMPTS):
        with stopwatch.paused():
            await calls.wait_for_turn()
        try:
            return await asyncio.wait_for(request(), CALL_TIMEOUT_SECONDS)
        except Exception as error:
            wait = _retry_delay(error, delay)
        with stopwatch.paused():
            await calls.sleep(wait)
        delay = min(delay * 2, 60)
    raise QuotaExhausted(f"The model was unavailable {MAX_ATTEMPTS} times in a row")


def _retry_delay(error: Exception, default: float) -> float:
    """Seconds to wait before trying again. Raises when trying again cannot help."""
    if isinstance(error, TimeoutError):
        return default
    api_error = _api_error(error)
    if api_error is None:
        raise error
    text = str(api_error)
    if api_error.code == 429:
        if "PerDay" in text:
            raise QuotaExhausted("Gemini's daily quota is used up") from error
        match = re.search(r"['\"]retryDelay['\"]: ['\"]([\d.]+)s", text)
        return float(match[1]) + 1 if match else default
    if api_error.code >= 500:
        return default
    if api_error.code in (401, 403, 404) or "API key" in text:
        raise ConfigurationError(f"Gemini refused the request: {api_error.message}") from error
    raise error


def _api_error(error: BaseException | None) -> APIError | None:
    while error is not None:
        if isinstance(error, APIError):
            return error
        error = error.__cause__
    return None


class Gemini:
    def __init__(
        self,
        settings: Settings,
        api_key: str,
        tools: list[dict[str, Any]],
        calls: CallLog,
        stopwatch: Stopwatch,
    ) -> None:
        # One attempt: retries must go through the call log to respect the quota.
        self._chat = ChatGoogleGenerativeAI(
            model=settings.model_id,
            google_api_key=api_key,
            max_retries=1,
            thinking_level=settings.thinking_level,
        )
        self._tools = tools
        self._calls = calls
        self._stopwatch = stopwatch

    async def __call__(
        self, messages: Sequence[BaseMessage], *, only_tool: str | None = None
    ) -> AIMessage:
        bound = self._chat.bind_tools(self._tools, tool_choice=only_tool or "any")
        return await call_within_quota(
            lambda: bound.ainvoke(list(messages)), self._calls, self._stopwatch
        )
