"""The projected `TEACHING.md` must reach the per-turn tail, capped and gated.

`core/identity.py` projects structured teaching insights and reusable personal
assets into `<LibraryRoot>/Identity/TEACHING.md`, and no prompt path read it. The
dynamic tail carries it now; the session-invariant prefix must stay free of it,
because the projection changes as insights accumulate and would invalidate the
prompt KV cache.

Closed-book recall turns must not see it: the projection can carry explanation
recipes and pitfalls for the very topic being recalled.
"""

from __future__ import annotations

from pathlib import Path
from typing import Any

from app.core.models import UserProfile
from app.llm.prompt_domains.messages_and_turn_signals import build_static_coaching_prefix
from app.llm.prompt_domains.scenario_and_context_blocks import build_turn_dynamic_tail

_INSIGHT = "Ask for the failure state before naming the rule."
_LABEL = "Accumulated teaching insights"
_TRUNCATION_MARKER = "… (truncated middle of 2000-char budget)"


class _StubIdentity:
    def __init__(self, identity_dir: Path) -> None:
        self._identity_dir = identity_dir

    def resolve_identity_dir(
        self,
        workspace_id: str | None = None,
        *,
        owner_id: str | None = None,
    ) -> Path:
        return self._identity_dir


class _StubMemory:
    def __init__(self, identity_dir: Path) -> None:
        self.identity_service = _StubIdentity(identity_dir)


class _StubRuntime:
    def __init__(self, identity_dir: Path) -> None:
        self.memory_service = _StubMemory(identity_dir)


def _write_projection(identity_dir: Path, insights: list[str]) -> None:
    identity_dir.mkdir(parents=True, exist_ok=True)
    lines = [
        "<!-- AUTO-GENERATED READ-ONLY PROJECTION FROM SQLITE SSOT. -->",
        "",
        "# Transferable Teaching Insights (`TEACHING.md`)",
        "",
        "## Pedagogical Insights",
        "",
    ]
    lines.extend(
        f"- {item} (`personal` · `model_inferred` · conf=0.50)" for item in insights
    )
    (identity_dir / "TEACHING.md").write_text("\n".join(lines) + "\n", encoding="utf-8")


def _tail(runtime: object | None, **overrides: Any) -> str:
    coach_context: dict[str, Any] = {"workspace_id": "ws-teaching"}
    if runtime is not None:
        coach_context["__runtime__"] = runtime
    coach_context.update(overrides)
    return build_turn_dynamic_tail(
        profile=UserProfile(),
        message="讲讲 Raft 领导者选举",
        coach_context=coach_context,
        _coaching_context={},
    )


def test_projected_insights_reach_the_tail(tmp_path: Path) -> None:
    identity_dir = tmp_path / "Identity"
    _write_projection(identity_dir, [_INSIGHT])

    tail = _tail(_StubRuntime(identity_dir))

    assert _LABEL in tail
    assert _INSIGHT in tail


def test_insights_are_clipped_to_the_cap(tmp_path: Path) -> None:
    identity_dir = tmp_path / "Identity"
    _write_projection(
        identity_dir,
        [f"Insight {index}: {'x' * 120}" for index in range(40)],
    )

    tail = _tail(_StubRuntime(identity_dir))

    # Measure only the projected content, not the rest of the block's label line.
    body = tail.split(_LABEL, 1)[1].split("):\n", 1)[1]
    assert _TRUNCATION_MARKER in body
    clipped = body.split(_TRUNCATION_MARKER, 1)[0]
    assert len(clipped.rstrip()) <= 2_000


def test_closed_book_turn_gets_no_insights(tmp_path: Path) -> None:
    identity_dir = tmp_path / "Identity"
    _write_projection(identity_dir, [_INSIGHT])

    tail = _tail(_StubRuntime(identity_dir), closed_book_assessment=True)

    assert _LABEL not in tail
    assert _INSIGHT not in tail


def test_missing_projection_renders_nothing(tmp_path: Path) -> None:
    tail = _tail(_StubRuntime(tmp_path / "Identity"))

    assert _LABEL not in tail


def test_projection_without_recorded_items_renders_nothing(tmp_path: Path) -> None:
    identity_dir = tmp_path / "Identity"
    identity_dir.mkdir(parents=True, exist_ok=True)
    (identity_dir / "TEACHING.md").write_text(
        "# Transferable Teaching Insights (`TEACHING.md`)\n\n"
        "_No cross-project teaching insights recorded yet._\n",
        encoding="utf-8",
    )

    tail = _tail(_StubRuntime(identity_dir))

    assert _LABEL not in tail


def test_prefix_stays_free_of_teaching_insights(tmp_path: Path) -> None:
    identity_dir = tmp_path / "Identity"
    _write_projection(identity_dir, [_INSIGHT])

    prefix = build_static_coaching_prefix(
        UserProfile(),
        "zh-CN",
        "guided",
        library_root=tmp_path,
    )

    assert _INSIGHT not in prefix
