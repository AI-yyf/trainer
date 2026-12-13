"""Memory service structured lane: locking, persistence, workspace defaults and snapshots."""

from __future__ import annotations

import logging
import sqlite3
import threading
from contextlib import contextmanager
from copy import deepcopy
from typing import Any, Callable

from ....core.models import (
    CoachDefaults,
)
from ....core.workspace_plan_chrome import CURRENT_TASK_KEY
from ....core.workspace_runtime_records import normalize_latest_current_task
from ....core.workspace_scope_runtime import PLAN_RUNTIME_KEY, select_plan_runtime_for_scope
from ....core.workspace_snapshot_overlay import live_training_persist_chrome
from ....features.learning.training.handoff import TrainingHandoffGenerator
from ....platform.db_version import sqlite_state_token
from .memory_service_identity import MemoryServiceIdentity
from .structured_memory_service import StructuredMemoryService as StructuredMemoryService

logger = logging.getLogger(__name__)


class MemoryServiceStructured(MemoryServiceIdentity):

    def _iter_structured_workspaces(self) -> list[tuple[str, StructuredMemoryService]]:
        loaded = dict(self._structured_by_workspace)
        for workspace_id, payload in self.repository.list_structured_memory():
            if workspace_id not in loaded:
                loaded[workspace_id] = StructuredMemoryService.from_state(payload)
        return list(loaded.items())

    def _canonical_workspace_id(self, workspace_id: str) -> str:
        return self.repository.resolve_context_id(workspace_id) or workspace_id

    def _structured_lock(self, workspace_id: str) -> threading.RLock:
        key = self._canonical_workspace_id(workspace_id)
        with self._structured_locks_guard:
            lock = self._structured_locks.get(key)
            if lock is None:
                lock = threading.RLock()
                self._structured_locks[key] = lock
            return lock

    @staticmethod
    def _reload_structured_in_place(
        structured: StructuredMemoryService,
        state: dict[str, Any],
    ) -> None:
        reloaded = StructuredMemoryService.from_state(state)
        structured.__dict__.clear()
        structured.__dict__.update(reloaded.__dict__)

    def _refresh_structured_if_stale(
        self,
        workspace_id: str,
        existing: StructuredMemoryService,
        token: tuple[int, int, int],
    ) -> None:
        self._structured_db_tokens[workspace_id] = token
        get_rev = getattr(self.repository, "get_structured_memory_revision", None)
        if not callable(get_rev):
            return
        db_rev = get_rev(workspace_id)
        if db_rev is not None and not isinstance(db_rev, int):
            return
        effective_rev = db_rev if isinstance(db_rev, int) else 0
        if effective_rev == self._structured_revisions.get(workspace_id, 0):
            return
        entry = self.repository.load_structured_memory_entry(workspace_id)
        if entry is None:
            payload, revision = {}, 0
        else:
            payload, revision = entry
        self._reload_structured_in_place(existing, payload)
        self._structured_revisions[workspace_id] = revision
        self._structured_baselines[workspace_id] = deepcopy(payload)
        self._invalidate_snapshot_cache()

    def _structured_for(self, workspace_id: str) -> StructuredMemoryService:
        workspace_id = self._canonical_workspace_id(workspace_id)
        with self._structured_lock(workspace_id):
            existing = self._structured_by_workspace.get(workspace_id)
            if existing is not None:
                if self._deferred_write_depth.get(workspace_id, 0) == 0:
                    token = sqlite_state_token(self.repository)
                    if self._structured_db_tokens.get(workspace_id) != token:
                        self._refresh_structured_if_stale(workspace_id, existing, token)
                return existing
            if self._default_structured is not None and not self._structured_by_workspace:
                structured = self._default_structured
                self._default_structured = None
                self._structured_baselines[workspace_id] = deepcopy(structured.export_state())
            else:
                entry = self.repository.load_structured_memory_entry(workspace_id)
                payload, revision = entry if entry is not None else (None, 0)
                structured = StructuredMemoryService.from_state(payload)
                self._structured_revisions[workspace_id] = revision
                self._structured_baselines[workspace_id] = deepcopy(
                    payload if payload is not None else structured.export_state()
                )
            self._structured_db_tokens[workspace_id] = sqlite_state_token(self.repository)
            self._structured_by_workspace[workspace_id] = structured
            return structured

    @contextmanager
    def structured_write_batch(self, workspace_id: str):
        key = self._canonical_workspace_id(workspace_id)
        with self._structured_lock(key):
            structured = self._structured_for(key)
            pre_state = deepcopy(structured.export_state())
            prev_dirty = key in self._deferred_write_dirty
            prev_callbacks = list(self._deferred_tx_callbacks.get(key, []))
            self._deferred_write_depth[key] = self._deferred_write_depth.get(key, 0) + 1
            try:
                yield
            except BaseException:
                next_depth = max(0, self._deferred_write_depth.get(key, 1) - 1)
                if next_depth == 0:
                    self._deferred_write_depth.pop(key, None)
                else:
                    self._deferred_write_depth[key] = next_depth
                self._reload_structured_in_place(structured, pre_state)
                if prev_dirty:
                    self._deferred_write_dirty.add(key)
                else:
                    self._deferred_write_dirty.discard(key)
                if prev_callbacks:
                    self._deferred_tx_callbacks[key] = prev_callbacks
                else:
                    self._deferred_tx_callbacks.pop(key, None)
                self._invalidate_snapshot_cache()
                raise
            else:
                next_depth = max(0, self._deferred_write_depth.get(key, 1) - 1)
                if next_depth == 0:
                    self._deferred_write_depth.pop(key, None)
                    if key in self._deferred_write_dirty:
                        self._deferred_write_dirty.remove(key)
                        try:
                            self._persist_structured(key)
                        except BaseException:
                            self._reload_structured_in_place(structured, pre_state)
                            self._deferred_write_dirty.discard(key)
                            self._deferred_tx_callbacks.pop(key, None)
                            self._invalidate_snapshot_cache()
                            raise
                    else:
                        self._deferred_tx_callbacks.pop(key, None)
                else:
                    self._deferred_write_depth[key] = next_depth

    def _persist_structured(
        self,
        workspace_id: str,
        *,
        in_tx: Callable[[sqlite3.Connection | None], None] | None = None,
        skip_if_unchanged: bool = False,
    ) -> None:
        workspace_id = self._canonical_workspace_id(workspace_id)
        with self._structured_lock(workspace_id):
            if self._deferred_write_depth.get(workspace_id, 0) > 0:
                self._persist_generation += 1
                self._deferred_write_dirty.add(workspace_id)
                if in_tx is not None:
                    self._deferred_tx_callbacks.setdefault(workspace_id, []).append(in_tx)
                return
            callbacks = self._deferred_tx_callbacks.pop(workspace_id, [])
            if in_tx is not None:
                callbacks = [*callbacks, in_tx]
            structured = self._structured_for(workspace_id)
            state = structured.export_state()
            if (
                skip_if_unchanged
                and not callbacks
                and self._structured_revisions.get(workspace_id, 0) > 0
                and workspace_id in self._structured_baselines
                and self._structured_baselines[workspace_id] == state
            ):
                return
            self._persist_generation += 1
            expected_revision = self._structured_revisions.get(workspace_id)
            persistent_ledger = self._event_ledger is not None and self._event_ledger.has_persistent_store

            def _run_callbacks(connection: sqlite3.Connection | None) -> None:
                for callback in callbacks:
                    callback(connection)

            revision, stored = self.repository.save_structured_memory(
                workspace_id,
                state,
                expected_revision=expected_revision,
                base_payload=self._structured_baselines.get(workspace_id),
                on_commit_in_tx=_run_callbacks if callbacks and persistent_ledger else None,
            )
            if callbacks and not persistent_ledger:
                _run_callbacks(None)
            if expected_revision is not None and revision != expected_revision + 1:
                logger.warning(
                    "Structured memory for %s advanced from revision %s to %s while another sidecar was writing; merged our changes into it.",
                    workspace_id,
                    expected_revision,
                    revision,
                )
            self._structured_revisions[workspace_id] = revision
            self._structured_baselines[workspace_id] = deepcopy(stored)
            self._structured_db_tokens[workspace_id] = sqlite_state_token(self.repository)
            if stored != state:
                self._reload_structured_in_place(structured, stored)
                self._invalidate_snapshot_cache()

    @staticmethod
    def _coach_defaults_from_workspace(workspace: dict[str, Any]) -> dict[str, Any]:
        defaults = workspace.get("coach_defaults")
        return defaults if isinstance(defaults, dict) else {}

    def _coach_defaults_workspace_patch(
        self,
        structured: StructuredMemoryService,
        coach_defaults: CoachDefaults,
    ) -> dict[str, Any]:
        dumped = coach_defaults.model_dump(exclude_unset=True)
        existing = self._coach_defaults_from_workspace(structured.snapshot().workspace)
        existing_toggles = existing.get("workspace_memory_toggles")
        incoming_toggles = dumped.get("workspace_memory_toggles")
        if isinstance(existing_toggles, dict) and isinstance(incoming_toggles, dict):
            dumped["workspace_memory_toggles"] = {**existing_toggles, **incoming_toggles}
        patch: dict[str, Any] = {"coach_defaults": {**existing, **dumped}}
        for key in (
            "memory_scope",
            "working_set_mode",
            "review_cadence",
            "review_reminder_mode",
            "workspace_memory_toggles",
        ):
            if key in dumped:
                patch[key] = dumped[key]
        return patch

    @staticmethod
    def _workspace_memory_toggles(workspace: dict[str, Any]) -> dict[str, bool]:
        toggles = workspace.get("workspace_memory_toggles")
        if not isinstance(toggles, dict):
            return {"decisions": True, "patterns": True, "resources": True}
        return {
            "decisions": bool(toggles.get("decisions", True)),
            "patterns": bool(toggles.get("patterns", True)),
            "resources": bool(toggles.get("resources", True)),
        }

    @staticmethod
    def _memory_scope(workspace: dict[str, Any]) -> str:
        return str(workspace.get("memory_scope") or "").strip() or "personal"

    def _resolve_workspace_for_write(self, workspace_id: str | None) -> str:
        if workspace_id:
            return workspace_id
        if self._structured_by_workspace:
            return next(reversed(self._structured_by_workspace))
        if self._default_structured is not None:
            workspace_id = "workspace-default"
            self._structured_by_workspace[workspace_id] = self._default_structured
            self._default_structured = None
            return workspace_id
        return "workspace-default"

    def latest_session_id_for_workspace(self, workspace_id: str) -> str | None:
        structured = self._structured_for(workspace_id)
        snapshot = structured.snapshot()
        candidate_ids: list[str] = []
        if snapshot.session and snapshot.session.session_id:
            candidate_ids.append(snapshot.session.session_id)
        candidate_ids.extend(
            session_id
            for session_id, _session in sorted(
                structured._sessions.items(),
                key=lambda item: item[1].updated_at,
                reverse=True,
            )
            if session_id not in candidate_ids
        )
        restored = self.repository.load_latest_session_by_ids(workspace_id, candidate_ids)
        if restored and isinstance(restored.get("session_id"), str):
            return str(restored["session_id"])
        latest = self.repository.load_latest_session_for_workspace(workspace_id)
        if latest and isinstance(latest.get("session_id"), str):
            return str(latest["session_id"])
        return None

    def _leftover_persist_context(self, workspace_id: str) -> tuple[Any, dict[str, Any], str]:
        plan = self.repository.get_latest_plan(workspace_id) if self.repository is not None else None
        structured = self._structured_for(workspace_id)
        workspace = structured._workspace if isinstance(getattr(structured, "_workspace", None), dict) else {}
        recovered = select_plan_runtime_for_scope(
            workspace.get(PLAN_RUNTIME_KEY) or workspace.get("latestPlanRuntime"),
            workspace_id,
        )
        runtime = recovered if isinstance(recovered, dict) else {}
        task = normalize_latest_current_task(
            workspace.get(CURRENT_TASK_KEY) or workspace.get("current_task") or workspace.get("currentTask"),
            workspace_id,
        ) or {}
        return plan, runtime, str(task.get("title") or "").strip()

    def _training_handoff_generator(self, workspace_id: str) -> TrainingHandoffGenerator:
        leftover_plan, leftover_runtime, leftover_task_title = self._leftover_persist_context(workspace_id)
        return TrainingHandoffGenerator(
            leftover_plan=leftover_plan,
            leftover_runtime=leftover_runtime,
            leftover_task_title=leftover_task_title,
        )

    def _live_training_persist_chrome(
        self,
        workspace_id: str,
        *,
        card_title: str,
        summary: str = "",
    ) -> dict[str, str]:
        plan, runtime, task_title = self._leftover_persist_context(workspace_id)
        return live_training_persist_chrome(
            plan=plan,
            runtime=runtime,
            existing=runtime,
            task_title=task_title,
            card_title=card_title,
            summary=summary,
        )

    @property
    def structured(self) -> StructuredMemoryService:
        return self._structured_for(self._resolve_workspace_for_write(None))
