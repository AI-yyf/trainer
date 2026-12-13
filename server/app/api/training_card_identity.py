from __future__ import annotations

import ntpath
import re
from pathlib import Path, PurePosixPath
from typing import Any

from fastapi import HTTPException

from ..core.models import EvaluateCurrentFileRequest
from ..core.workspace_scope_runtime import PLAN_RUNTIME_KEY, select_plan_runtime_for_scope
from ..features.learning.training.attempt_store import content_hash

_LEFTOVER_NOT_LIVE_MISMATCH = (
    "Recovered training card is leftover-not-live or does not match live "
    "selected_card_id. Trainer will not skip, grade, reflect, return, or "
    "resurrect leftover as live."
)
_LEFTOVER_NOT_LIVE = (
    "Recovered training card is leftover-not-live. "
    "Trainer will not skip, grade, reflect, return, or resurrect leftover as live."
)


def leftover_runtime_overlay(runtime: Any, workspace_id: str) -> dict[str, object]:
    memory = runtime.memory_service.snapshot(workspace_id)
    workspace = memory.workspace if isinstance(memory.workspace, dict) else {}
    recovered = select_plan_runtime_for_scope(
        workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
        workspace_id,
    )
    return recovered if isinstance(recovered, dict) else {}


def training_card_is_live_for_verify(runtime: Any, workspace_id: str, card_id: str) -> bool:
    """Leftover-not-live cards may still evaluate; they must not FSRS or persist status."""

    requested = str(card_id or "").strip()
    if not requested:
        return False
    card = runtime.memory_service.get_card(workspace_id, requested)
    if card is None or card.review_state != "saved":
        return False
    card_status = str(getattr(card, "status", "") or "").strip().lower()
    if card_status in {"skipped", "archived", "implemented", "completed", "reviewed", "fed_back"}:
        return False
    live_id = runtime.memory_service.live_selected_training_card_id(workspace_id)
    if live_id:
        return requested == live_id
    if card.reviewed_at:
        return False
    leftover_runtime = leftover_runtime_overlay(runtime, workspace_id)
    return not leftover_runtime


def _normalize_card_target(value: object) -> str:
    """Strip model-authored Markdown wrappers without inventing a new path."""
    text = str(value).strip().strip("`'\"")
    text = text.replace("\\", "/")
    while text.startswith("./"):
        text = text[2:]
    return text.strip()


def _path_is_within_project(value: str, project: str) -> bool:
    if not project:
        return True
    try:
        Path(value).resolve().relative_to(Path(project).resolve())
        return True
    except (OSError, ValueError):
        return False


def prepare_training_file_evaluation(
    runtime: Any, workspace_id: str, request: EvaluateCurrentFileRequest,
) -> EvaluateCurrentFileRequest:
    """Use the live stored card contract and reject proof from a different file."""
    if str(request.evaluation_source or "").strip().lower() != "training":
        return request
    card_id = str(request.training_card_id or "").strip()
    if not training_card_is_live_for_verify(runtime, workspace_id, card_id):
        return request  # Historical evaluation remains readable, without status persistence.
    card = runtime.memory_service.get_card(workspace_id, card_id)
    if card is None:
        return request
    workspace = runtime.memory_service.snapshot(workspace_id).workspace
    project = str(workspace.get("canonical_project_path") or workspace.get("project_path") or "")

    def canonical(value: str) -> str:
        if ntpath.splitdrive(value)[0]:
            return ntpath.normcase(ntpath.normpath(value))
        if ntpath.splitdrive(project)[0] and not Path(value).is_absolute():
            return ntpath.normcase(ntpath.normpath(ntpath.join(project, value)))
        path = Path(value)
        if not path.is_absolute():
            if not project:
                return ""
            path = Path(project) / path
        return str(path.resolve())

    targets = [
        normalized
        for item in (card.files_to_touch or [])
        if (normalized := _normalize_card_target(item))
    ]
    requested_path = canonical(request.file_path)
    if targets and requested_path and not _path_is_within_project(requested_path, project):
        raise HTTPException(
            status_code=409,
            detail="This file is outside the current project; open the training card target and retry.",
        )
    matched = False
    if targets:
        target_paths = {canonical(item) for item in targets}
        matched = bool(requested_path) and requested_path in target_paths
        if not matched:
            # Cards often name only the leaf file (`queue_lock.py`) while the
            # project keeps it under src/. Match the leaf for that form, and
            # require the full relative suffix when the card names a directory.
            # Leaf comparison needs no project root — but it must stay a
            # RELATIVE request: with no project root an absolute path anywhere
            # on disk must not count as the card's target (the original 409).
            requested_posix = str(request.file_path or "").replace("\\", "/")
            requested_absolute = Path(str(request.file_path or "")).is_absolute()
            rescue_allowed = bool(project) or not requested_absolute
            if rescue_allowed:
                requested_name = PurePosixPath(requested_posix).name
                for target in targets:
                    normalized_target = target.replace("\\", "/")
                    if "/" not in normalized_target:
                        if requested_name == normalized_target:
                            matched = True
                            break
                    elif requested_posix == normalized_target or requested_posix.endswith(
                        "/" + normalized_target
                    ):
                        # Exact equality covers a bare workspace whose card
                        # names a nested relative path ("trainer/ppo_loss.py")
                        # that cannot be canonical() resolved without a root.
                        matched = True
                        break
        if not matched:
            raise HTTPException(
                status_code=409,
                detail="This file is not a target of the current training card. Open its target file and retry.",
            )
    updates: dict[str, object] = {}
    for field in ("acceptance_criteria", "learner_deliverables", "expected_symbols"):
        values = list(getattr(card, field, []) or [])
        if values:
            updates[field] = values
    if matched:
        # The verified file was just proven to be one of the card's declared
        # targets (anything else raised 409 above). The evaluator credits a
        # completion criterion ("use `foo.py` to complete ...") only when the
        # verified file is among the expected file references, and model-authored
        # cards often name the target in a criterion while omitting it from
        # expected_symbols — such a card could never pass against its own
        # target file. Hand the evaluator that already-established fact; the
        # card's own symbols still win over anything the client sent.
        stored_symbols: object = updates.get(
            "expected_symbols", getattr(card, "expected_symbols", []) or []
        )
        base_symbols = (
            list(stored_symbols) if isinstance(stored_symbols, list)
            else [str(item) for item in (getattr(card, "expected_symbols", []) or [])]
        )
        symbols = [str(item) for item in base_symbols]
        present = {item.strip().lower() for item in symbols}
        for item in targets:
            leaf = item.replace("\\", "/").rsplit("/", 1)[-1]
            for candidate in (item, leaf):
                if candidate and candidate.lower() not in present:
                    symbols.append(candidate)
                    present.add(candidate.lower())
        updates["expected_symbols"] = symbols
    return request.model_copy(update=updates) if updates else request


def require_live_selected_card_for_status(runtime: Any, workspace_id: str, card_id: str) -> None:
    """Leftover-not-live dump must not skip/grade/reflect/return as live. Title is not identity.

    Live matching selected_card_id still persists (including request_id replay).
    Recovered overlay without a live selected_card_id fail-closes 409.
    No leftover overlay keeps stored-card-id persist for unbound sessions.
    """
    requested = str(card_id or "").strip()
    card = runtime.memory_service.get_card(workspace_id, requested)
    if getattr(card, "review_state", "saved") != "saved":
        raise HTTPException(status_code=409, detail="Save this card to the library before practicing.")
    live_id = runtime.memory_service.live_selected_training_card_id(workspace_id)
    if live_id:
        if requested == live_id:
            return
        raise HTTPException(status_code=409, detail=_LEFTOVER_NOT_LIVE_MISMATCH)
    if getattr(card, "reviewed_at", "") and getattr(card, "status", "") == "candidate":
        raise HTTPException(status_code=409, detail="Open this card for practice first.")
    workspace = runtime.memory_service.snapshot(workspace_id).workspace
    completed_handoff = workspace.get("latest_training_handoff")
    if (
        isinstance(completed_handoff, dict)
        and str(completed_handoff.get("card_id") or completed_handoff.get("candidate_id") or "").strip()
        == requested
        and str(completed_handoff.get("learning_phase") or "").strip().lower() == "return"
        and str(completed_handoff.get("status") or "").strip().lower() == "completed"
    ):
        return
    leftover_runtime = leftover_runtime_overlay(runtime, workspace_id)
    if leftover_runtime:
        raise HTTPException(status_code=409, detail=_LEFTOVER_NOT_LIVE)


def completed_return_feedback(runtime: Any, workspace_id: str, request: Any) -> bool:
    """Recognize feedback on an already returned, unchanged verified artifact."""
    memory = runtime.memory_service.snapshot(workspace_id)
    workspace = memory.workspace if isinstance(memory.workspace, dict) else {}
    handoff = workspace.get("latest_training_handoff")
    current_file = getattr(request, "current_file", None)
    store = runtime.attempt_store
    if not isinstance(handoff, dict) or current_file is None or store is None:
        return False
    title = str(handoff.get("card_title") or "").strip()
    card_id = str(handoff.get("card_id") or "").strip()
    message = str(getattr(request, "message", "") or "")
    if not title or not card_id or title not in message:
        return False
    if not any(term in message.lower() for term in ("评估", "复盘", "反馈", "review", "feedback", "reflection")):
        return False
    execution_request = re.sub(
        r"(?:已经|已|无需|不必|不要|不用)(?:再)?(?:重跑|重新验证|重新执行)",
        "",
        message.lower(),
    )
    execution_request = re.sub(
        r"\b(?:already|do not|don't|no need to)\s+(?:re-run|rerun|verify again)\b",
        "",
        execution_request,
    )
    if any(term in execution_request for term in ("重跑", "重新验证", "重新执行", "re-run", "rerun", "verify again")):
        return False
    if not (
        handoff.get("status") == "completed"
        and handoff.get("learning_phase") == "return"
        and handoff.get("verification_state") == "verified"
        and handoff.get("returned_at")
        and handoff.get("reflection")
    ):
        return False

    def canonical(value: str) -> str:
        return (
            ntpath.normcase(ntpath.normpath(value))
            if ntpath.splitdrive(value)[0]
            else str(Path(value).resolve())
        )

    artifact_hash = content_hash(str(current_file.content or ""))
    file_path = canonical(str(current_file.path or ""))
    for attempt in reversed(store.list_attempts(workspace_id=workspace_id, card_id=card_id)):
        if attempt.get("status") != "returned" or attempt.get("file_hash") != artifact_hash:
            continue
        if canonical(str(attempt.get("file_path") or "")) != file_path:
            continue
        return any(
            item.get("is_current") is True
            and item.get("trust_level") == "controlled_check"
            and item.get("result") == "passed"
            and item.get("artifact_hash") == artifact_hash
            for item in store.list_evidence(attempt["attempt_id"])
        )
    return False
