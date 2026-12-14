"""Capture idempotency, the pending coach-draft queue and workspace events.

The queue is strictly workspace-scoped: every draft carries the workspace its
selection was captured for, and the host can only read or acknowledge drafts of
the workspace it polls for, so a capture can never surface in another project.
"""

from __future__ import annotations

import asyncio
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import uuid4

from .draft_text import build_coach_draft_text
from .models import (
    _DRAFT_QUESTION_LIMIT,
    _DRAFT_SELECTION_LIMIT,
    _DRAFT_TITLE_LIMIT,
    _MAX_ACKED_DRAFT_IDS,
    _MAX_PENDING_DRAFTS,
    _MAX_REMEMBERED_CAPTURES,
    _MAX_SUBSCRIBER_QUEUE,
    _SOURCE_KINDS,
    BrowserPairingError,
    _draft_dedupe_key,
    _PendingDraft,
    _utc_now_iso,
)
from .security_state import SecurityStateMixin


class DraftsMixin(SecurityStateMixin):
    def capture_replay(self, client_capture_id: str) -> dict[str, object] | None:
        key = str(client_capture_id or "").strip()
        if not key:
            return None
        with self._lock:
            self._sync_security_state_locked()
            entry = self._captures.get(key)
            return dict(entry) if entry is not None else None

    def remember_capture(self, client_capture_id: str, payload: dict[str, object]) -> None:
        key = str(client_capture_id or "").strip()
        if not key:
            return
        with self._lock:
            self._sync_security_state_locked()
            self._captures[key] = {**payload, "client_capture_id": key}
            while len(self._captures) > _MAX_REMEMBERED_CAPTURES:
                oldest = next(iter(self._captures))
                if oldest == key:
                    break
                self._captures.pop(oldest, None)
            self._write_state_locked()

    # -------------------------------------------------------- coach drafts

    def enqueue_draft(
        self,
        *,
        workspace_id: str,
        selection: str,
        url: str = "",
        title: str = "",
        client_id: str = "",
        language: str | None = None,
        question: str = "",
        source_kind: str = "",
    ) -> dict[str, object]:
        normalized_workspace = str(workspace_id or "").strip()
        if not normalized_workspace:
            raise BrowserPairingError(
                "invalid_workspace",
                "A coach draft requires the workspace its selection was captured for.",
                status_code=422,
            )
        excerpt = str(selection or "").strip()
        source_url = str(url or "").strip()
        if not source_url.lower().startswith(("https://", "http://")):
            source_url = ""
        source_title = " ".join(str(title or "").split())[:_DRAFT_TITLE_LIMIT]
        learner_question = " ".join(str(question or "").split())[:_DRAFT_QUESTION_LIMIT]
        normalized_source_kind = str(source_kind or "").strip().lower()
        if normalized_source_kind not in _SOURCE_KINDS:
            normalized_source_kind = "web"
        if not excerpt and not source_url:
            raise BrowserPairingError(
                "empty_selection",
                "A coach draft requires a non-empty selection.",
                status_code=422,
            )
        if len(excerpt) > _DRAFT_SELECTION_LIMIT:
            excerpt = excerpt[: _DRAFT_SELECTION_LIMIT - 1].rstrip() + "…"
        normalized_client_id = str(client_id or "").strip()
        with self._lock:
            self._sync_security_state_locked()
            if normalized_client_id:
                for draft in self._pending_drafts:
                    if (
                        draft.workspace_id == normalized_workspace
                        and draft.client_id == normalized_client_id
                    ):
                        return {"ok": True, "draft_id": draft.id, "duplicate": True}
                if (
                    _draft_dedupe_key(normalized_workspace, normalized_client_id)
                    in self._acked_draft_client_ids
                ):
                    return {"ok": True, "draft_id": "", "duplicate": True}
            if len(self._pending_drafts) >= _MAX_PENDING_DRAFTS:
                # The queue only drains through receipts from a visible
                # workbench. When it is full, refuse the new capture loudly
                # instead of silently evicting a queued (still undelivered)
                # one — a dropped capture the user cannot see is worse than a
                # visible "try again".
                raise BrowserPairingError(
                    "draft_queue_full",
                    "Trainer is already holding the maximum number of captured drafts. Open the Coach view to receive them, then capture again.",
                    status_code=429,
                )
            text = build_coach_draft_text(
                selection=excerpt,
                url=source_url,
                title=source_title,
                language=language,
                question=learner_question,
                source_kind=normalized_source_kind,
            )
            draft = _PendingDraft(
                id=f"draft-{uuid4().hex[:12]}",
                workspace_id=normalized_workspace,
                text=text,
                client_id=normalized_client_id,
                created_at=_utc_now_iso(),
                url=source_url,
                title=source_title,
                selection=excerpt,
                question=learner_question,
                source_kind=normalized_source_kind,
            )
            self._pending_drafts.append(draft)
            self._write_state_locked()
            draft_id = draft.id
        self._publish_event(normalized_workspace, "draft_queued", draft_id=draft_id)
        return {"ok": True, "draft_id": draft_id, "duplicate": False}

    def pending_drafts(self, workspace_id: str) -> list[dict[str, str]]:
        normalized_workspace = str(workspace_id or "").strip()
        if not normalized_workspace:
            # Never hand a caller that did not state its workspace every
            # project's captures: an unscoped read is refused, not guessed.
            return []
        with self._lock:
            self._sync_security_state_locked()
            return [
                draft.as_payload()
                for draft in self._pending_drafts
                if draft.workspace_id == normalized_workspace
            ]

    def ack_drafts(self, workspace_id: str, ids: list[str]) -> int:
        normalized_workspace = str(workspace_id or "").strip()
        wanted = {str(item).strip() for item in ids if str(item).strip()}
        if not normalized_workspace or not wanted:
            return 0
        with self._lock:
            self._sync_security_state_locked()
            remaining: list[_PendingDraft] = []
            removed = 0
            for draft in self._pending_drafts:
                if draft.workspace_id == normalized_workspace and draft.id in wanted:
                    removed += 1
                    self._remember_bounded_ids_locked(
                        self._consumed_draft_ids,
                        [draft.id],
                        limit=_MAX_ACKED_DRAFT_IDS,
                    )
                    if draft.client_id:
                        self._remember_bounded_ids_locked(
                            self._acked_draft_client_ids,
                            [_draft_dedupe_key(draft.workspace_id, draft.client_id)],
                            limit=_MAX_ACKED_DRAFT_IDS,
                        )
                else:
                    remaining.append(draft)
            self._pending_drafts = remaining
            if removed:
                self._write_state_locked()
        if removed:
            self._publish_event(normalized_workspace, "draft_acked", removed=removed)
        return removed

    # ---------------------------------------------------- workspace event push

    @staticmethod
    def _enqueue_subscriber_event(
        queue: asyncio.Queue[dict[str, object]],
        event: dict[str, object],
    ) -> None:
        if queue.full():
            try:
                queue.get_nowait()
            except asyncio.QueueEmpty:
                pass
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    @contextmanager
    def subscribe_events(
        self,
        loop: asyncio.AbstractEventLoop | None = None,
    ) -> Iterator[asyncio.Queue[dict[str, object]]]:
        resolved_loop = loop or asyncio.get_running_loop()
        queue: asyncio.Queue[dict[str, object]] = asyncio.Queue(maxsize=_MAX_SUBSCRIBER_QUEUE)
        entry = (resolved_loop, queue)
        with self._lock:
            self._subscribers.add(entry)
        try:
            yield queue
        finally:
            with self._lock:
                self._subscribers.discard(entry)

    def _publish_event(
        self,
        workspace_id: str,
        kind: str,
        **extra: object,
    ) -> dict[str, object]:
        with self._lock:
            self._event_seq += 1
            event: dict[str, object] = {
                "seq": self._event_seq,
                "workspace_id": str(workspace_id or "").strip(),
                "kind": kind,
                "at": _utc_now_iso(),
                **extra,
            }
            subscribers = list(self._subscribers)
        for loop, queue in subscribers:
            try:
                loop.call_soon_threadsafe(self._enqueue_subscriber_event, queue, event)
            except RuntimeError:
                # Loop already closed during shutdown; subscription cleanup handles removal.
                continue
        return event

    def notify_library_changed(self, workspace_id: str, *, resource_id: str = "") -> None:
        normalized = str(workspace_id or "").strip()
        if not normalized:
            return
        self._publish_event(normalized, "library_changed", resource_id=str(resource_id or "").strip())

    def notify_coach_turn(self, workspace_id: str, *, session_id: str = "") -> None:
        normalized = str(workspace_id or "").strip()
        if not normalized:
            return
        self._publish_event(normalized, "coach_turn", session_id=str(session_id or "").strip())

    def notify_learning_state_changed(
        self,
        workspace_id: str,
        *,
        action: str = "",
        session_id: str = "",
    ) -> None:
        normalized = str(workspace_id or "").strip()
        if not normalized:
            return
        self._publish_event(
            normalized,
            "learning_state_changed",
            action=str(action or "").strip(),
            session_id=str(session_id or "").strip(),
        )

    def notify_staged_extension_updated(
        self,
        *,
        staged_extension_version: str = "",
        staged_extension_hash: str = "",
    ) -> dict[str, object]:
        """Broadcast a staged browser-extension update to all connected SSE clients."""
        return self._publish_event(
            "*",
            "staged_extension_updated",
            staged_extension_version=str(staged_extension_version or "").strip(),
            staged_extension_hash=str(staged_extension_hash or "").strip(),
        )
