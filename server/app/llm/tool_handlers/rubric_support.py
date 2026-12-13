"""Host-trusted rubric construction and judge-provider resolution.

Split out of ``verification_and_excerpt`` because both the verifier-pack review
and the ``run_rubric_review`` tool need the same two rules: a rubric may only be
built from host-supplied card data, and the judge provider may only come from the
workspace's own configured service.
"""

from __future__ import annotations

from typing import Any

from ...features.verify.verifiers import RubricItem, RubricSpec
from .registry_core import ToolContext


def _host_rubric_spec(current_file: dict[str, Any]) -> RubricSpec | None:
    """Build a card's rubric from host-supplied data, never from model args.

    Items missing a statement or an anchor are dropped rather than repaired:
    ``RubricItem`` refuses anchor-free criteria, and a repair here would let an
    anchor-free rubric reach the reviewer through the back door.
    """
    raw_items = current_file.get("rubric_items")
    if not isinstance(raw_items, list):
        return None
    items: list[RubricItem] = []
    for raw in raw_items:
        if not isinstance(raw, dict):
            continue
        raw_criteria = raw.get("criteria")
        try:
            items.append(
                RubricItem(
                    statement=str(raw.get("statement") or ""),
                    anchor=str(raw.get("anchor") or ""),
                    criteria=(
                        tuple(str(entry) for entry in raw_criteria)
                        if isinstance(raw_criteria, (list, tuple))
                        else ()
                    ),
                )
            )
        except ValueError:
            continue
    if not items:
        return None
    anchor_text = current_file.get("anchor_text")
    return RubricSpec(
        items=tuple(items),
        anchor_text=str(anchor_text) if isinstance(anchor_text, str) else "",
    )


def _workspace_judge_provider(context: ToolContext | None) -> Any | None:
    if context is None or context.runtime is None:
        return None
    resolver = getattr(context.runtime, "workspace_provider_service", None)
    if callable(resolver):
        svc = resolver(context.workspace_id)
        has_cred = getattr(svc, "has_usable_credential", None)
        if svc is not None and (not callable(has_cred) or has_cred()):
            return svc
    return None
