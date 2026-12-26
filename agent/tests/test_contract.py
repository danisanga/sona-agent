import json
from pathlib import Path

import pytest
from jsonschema import Draft202012Validator
from pydantic import ValidationError

from investigator.contract import ContractModel, Incident, Investigation

CONTRACTS = Path(__file__).parents[2] / "contracts"
MODELS: dict[str, type[ContractModel]] = {"incident": Incident, "investigation": Investigation}


def examples(kind: str, validity: str) -> list[Path]:
    found = sorted((CONTRACTS / "examples" / kind / validity).glob("*.json"))
    assert found, f"no {validity} examples for {kind}"
    return found


def cases(validity: str, kinds: list[str]) -> list[object]:
    return [
        pytest.param(kind, path, id=f"{kind}/{path.stem}")
        for kind in kinds
        for path in examples(kind, validity)
    ]


def schema_accepts(kind: str, path: Path) -> bool:
    schema = json.loads((CONTRACTS / f"{kind}.schema.json").read_text())
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema).is_valid(json.loads(path.read_text()))


# The label has a schema but no Python model, because the agent must never read one.
@pytest.mark.parametrize(("kind", "path"), cases("valid", [*MODELS, "label"]))
def test_schema_accepts_valid_examples(kind: str, path: Path) -> None:
    assert schema_accepts(kind, path)


@pytest.mark.parametrize(("kind", "path"), cases("invalid", [*MODELS, "label"]))
def test_schema_rejects_invalid_examples(kind: str, path: Path) -> None:
    assert not schema_accepts(kind, path)


@pytest.mark.parametrize(("kind", "path"), cases("valid", [*MODELS]))
def test_model_round_trips_valid_examples(kind: str, path: Path) -> None:
    parsed = MODELS[kind].model_validate_json(path.read_text())
    assert json.loads(parsed.model_dump_json(by_alias=True)) == json.loads(path.read_text())


@pytest.mark.parametrize(("kind", "path"), cases("invalid", [*MODELS]))
def test_model_rejects_invalid_examples(kind: str, path: Path) -> None:
    with pytest.raises(ValidationError):
        MODELS[kind].model_validate_json(path.read_text())
