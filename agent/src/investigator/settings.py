"""Configuration from the environment, in one place so reports can record it."""

import hashlib
import os
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal, cast, get_args

SOURCE = Path(__file__).parents[1]

ThinkingLevel = Literal["minimal", "low", "medium", "high"]


@dataclass(frozen=True)
class Limits:
    tool_calls: int = 15
    model_calls: int = 16
    seconds: int = 300
    tokens: int = 400_000


@dataclass(frozen=True)
class Settings:
    model_id: str
    thinking_level: ThinkingLevel
    limits: Limits
    calls_per_minute: int
    calls_per_day: int

    @classmethod
    def from_env(cls, env: Mapping[str, str] = os.environ) -> "Settings":
        def number(name: str, default: int) -> int:
            return int(env.get(name) or default)

        # The model's own default is minimal, which is too little to weigh several hypotheses.
        thinking = env.get("THINKING_LEVEL") or "high"
        if thinking not in get_args(ThinkingLevel):
            raise ValueError(f"THINKING_LEVEL must be one of {', '.join(get_args(ThinkingLevel))}")
        return cls(
            thinking_level=cast(ThinkingLevel, thinking),
            model_id=env.get("MODEL_ID") or "gemini-3.5-flash-lite",
            limits=Limits(
                tool_calls=number("MAX_TOOL_CALLS", Limits.tool_calls),
                model_calls=number("MAX_MODEL_CALLS", Limits.model_calls),
                seconds=number("MAX_SECONDS", Limits.seconds),
                tokens=number("MAX_TOKENS", Limits.tokens),
            ),
            calls_per_minute=number("MODEL_CALLS_PER_MINUTE", 15),
            calls_per_day=number("MODEL_CALLS_PER_DAY", 500),
        )

    def describe(self) -> dict[str, Any]:
        """What can change an answer. Quotas only change how long it takes, so they are left out."""
        return {
            "modelId": self.model_id,
            "settings": {"thinking_level": self.thinking_level, **asdict(self.limits)},
            "promptVersion": prompt_version(),
        }


def prompt_version() -> str:
    """Covers the prompts and the tool descriptions, because the model reads both."""
    files = [*(SOURCE / "investigator/prompts").iterdir(), *(SOURCE / "tools").glob("*.py")]
    digest = hashlib.sha256()
    for file in sorted(files):
        digest.update(file.name.encode() + b"\0" + file.read_bytes() + b"\0")
    return digest.hexdigest()[:12]
