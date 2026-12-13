"""Shared helpers for memory snapshot assembly: language localization, plan-next-after rewriting and the read-only snapshot view."""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from pydantic import BaseModel

from ....core.models import (
    MemorySnapshot,
)
from .models import _contains_chinese


def _prefers_chinese_text(context: str = "") -> bool:
    normalized_context = context.strip().lower()
    return normalized_context.startswith("zh") or _contains_chinese(context)


_GENERIC_NEXT_AFTER_CURRENT_EN = "Review the result and decide whether to widen scope."
_GENERIC_NEXT_AFTER_CURRENT_ZH = "复核结果，再决定是否扩大范围。"


def _localized_plan_next_after(plan, language_context: str):
    """Localize the English generic plan fallback for a Chinese workspace."""
    if plan is None or not _prefers_chinese_text(language_context):
        return plan
    if str(getattr(plan, "next_after_current", "") or "").strip() != _GENERIC_NEXT_AFTER_CURRENT_EN:
        return plan
    return plan.model_copy(update={"next_after_current": _GENERIC_NEXT_AFTER_CURRENT_ZH})


def _localize_plan_runtime_next_after(payload: dict, language_context: str) -> None:
    if not isinstance(payload, dict) or not _prefers_chinese_text(language_context):
        return
    for key in ("latest_plan_runtime", "latestPlanRuntime"):
        runtime = payload.get(key)
        if not isinstance(runtime, dict):
            continue
        if str(runtime.get("next_after_current") or "").strip() == _GENERIC_NEXT_AFTER_CURRENT_EN:
            runtime["next_after_current"] = _GENERIC_NEXT_AFTER_CURRENT_ZH

def _reject_readonly_dict_mutation(self: Any, *_args: Any, **_kwargs: Any) -> Any:
    raise TypeError("readonly MemorySnapshot dict cannot be mutated in place")


def _reject_readonly_list_mutation(self: Any, *_args: Any, **_kwargs: Any) -> Any:
    raise TypeError("readonly MemorySnapshot list cannot be mutated in place")


class _ReadOnlyDict(dict[Any, Any]):
    """Read-only dict wrapper for cached snapshots: passes isinstance(..., dict) while forbidding mutation."""

    def copy(self) -> dict[Any, Any]:
        return dict(self)

    def __deepcopy__(self, memo: dict[int, Any]) -> dict[Any, Any]:
        return {key: deepcopy(val, memo) for key, val in self.items()}


for _method_name in ("__setitem__", "__delitem__", "clear", "pop", "popitem", "setdefault", "update", "__ior__"):
    setattr(_ReadOnlyDict, _method_name, _reject_readonly_dict_mutation)


class _ReadOnlyList(list[Any]):
    """Read-only list wrapper for cached snapshots: passes isinstance(..., list) while forbidding mutation."""

    def copy(self) -> list[Any]:
        return list(self)

    def __deepcopy__(self, memo: dict[int, Any]) -> list[Any]:
        return [deepcopy(val, memo) for val in self]


for _method_name in (
    "__setitem__",
    "__delitem__",
    "append",
    "clear",
    "extend",
    "insert",
    "pop",
    "remove",
    "reverse",
    "sort",
    "__iadd__",
    "__imul__",
):
    setattr(_ReadOnlyList, _method_name, _reject_readonly_list_mutation)


def _freeze_readonly_value(value: Any) -> Any:
    if isinstance(value, (_ReadOnlyDict, _ReadOnlyList)):
        return value
    if isinstance(value, dict):
        return _ReadOnlyDict({key: _freeze_readonly_value(val) for key, val in value.items()})
    if isinstance(value, list):
        return _ReadOnlyList([_freeze_readonly_value(val) for val in value])
    if isinstance(value, BaseModel):
        copied = value.model_copy(deep=False)
        for field_name in type(copied).model_fields:
            attr = getattr(copied, field_name)
            frozen = _freeze_readonly_value(attr)
            if frozen is not attr:
                object.__setattr__(copied, field_name, frozen)
        return copied
    return value


def _readonly_snapshot_view(entry: list[Any]) -> MemorySnapshot:
    if entry[6] is None:
        entry[6] = _freeze_readonly_value(entry[5])
    return entry[6].model_copy(deep=False)
