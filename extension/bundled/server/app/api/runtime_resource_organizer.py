"""Background resource organizer and teaching-digest mixin for TrainerRuntime."""

from __future__ import annotations

import asyncio
import hashlib
import logging
from typing import TYPE_CHECKING, Any, TypedDict

from ..core.models import (
    ResourceIndexRequest,
    ResourceRecord,
    TeachingAssetKind,
    TeachingKnowledgeAsset,
    TurnRequest,
)

if TYPE_CHECKING:
    pass

logger = logging.getLogger("trainer.runtime")

#: Background library organizer: one startup sweep, then purely event-driven.
#: Arrival bursts coalesce into one debounced, single-flight pass. No recurring
#: timer exists — an idle Trainer schedules nothing at all.
BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS = 20.0
BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS = 15.0
BACKGROUND_ORGANIZER_BATCH = 5

#: Teaching digestion: material window per LLM call (keeps the single digest
#: call cheap) and the strict-JSON output parser used by the prompt contract.
RESOURCE_DIGEST_MAX_CHARS = 6000


class _TeachingDigest(TypedDict):
    """Strict shape of the digest JSON contract (see system prompt)."""

    summary: str
    practice_questions: list[str]
    intuitive_examples: list[str]
    common_pitfalls: list[str]


def _parse_teaching_digest(raw: str) -> _TeachingDigest | None:
    import json as _json

    text = (raw or "").strip()
    if text.startswith("```"):
        text = text.strip("`")
        if text.lstrip().startswith("json"):
            text = text.lstrip()[4:]
    start = text.find("{")
    end = text.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        parsed = _json.loads(text[start : end + 1])
    except ValueError:
        return None
    if not isinstance(parsed, dict):
        return None

    def as_text(value: object) -> str:
        return str(value or "").strip()

    def as_list(value: object) -> list[str]:
        if isinstance(value, list):
            return [as_text(item) for item in value if as_text(item)]
        return []

    return {
        "summary": as_text(parsed.get("summary")),
        "practice_questions": as_list(parsed.get("practice_questions")),
        "intuitive_examples": as_list(parsed.get("intuitive_examples")),
        "common_pitfalls": as_list(parsed.get("common_pitfalls")),
    }



class RuntimeResourceOrganizerMixin:
    """Cohesive background resource organization and teaching digestion methods."""

    if TYPE_CHECKING:
        repository: Any
        resource_service: Any
        memory_service: Any
        pedagogy_service: Any
        sandbox_service: Any
        _organizer_loop: Any
        _organizer_lock: Any
        _organizer_pending_workspaces: set[str]
        _organizer_scheduled: bool
        _organizer_debounce_handle: Any
        _organizer_active_task: Any
        _organizer_shutdown: bool
        _digestion_pending_resources: dict[str, set[str]]
        _digestion_in_flight: set[tuple[str, str]]
        _digestion_debounce_handle: Any
        _digestion_active_task: Any
        research_service: Any
        resource_version_store: Any
        provider_service: Any
        _digest_queued: set[str]
        def resolve_workspace_id(self, session_id: str | None = None, workspace_id: str | None = None) -> str: ...
        def workspace_provider_service(self, workspace_id: str | None) -> Any: ...
        def resolve_workspace_sandbox_root(self, workspace_id: str) -> Any: ...
        def refresh_workspace_sessions(self, workspace_id: str) -> Any: ...

    def postprocess_indexed_resource(
        self,
        workspace_id: str,
        indexed: ResourceRecord,
        *,
        refresh_sessions: bool = True,
    ) -> tuple[ResourceRecord, dict[str, Any]]:
        """Run the canonical post-index resource closure.

        Resource ingestion is intentionally shared by the HTTP route and the
        Agent URL-import tool. Keeping this closure here prevents one path from
        silently skipping sandbox sync, teaching assets, workspace
        understanding, research references, or live session refresh.
        """

        resolved_workspace_id = self.repository.resolve_context_id(workspace_id) or workspace_id
        summary: dict[str, Any] = {
            "sandbox_synced": False,
            "teaching_assets_created": 0,
            "workspace_understanding_refreshed": False,
            "research_references_recorded": 0,
            "sessions_refreshed": 0,
        }

        if self.sandbox_service is not None:
            set_resolver = getattr(
                self.sandbox_service, "set_workspace_sandbox_root_resolver", None
            )
            if callable(set_resolver):
                set_resolver(self.resolve_workspace_sandbox_root)
            before_path = str(indexed.sandbox_path or "")
            indexed = self.sandbox_service.sync_resource(resolved_workspace_id, indexed)
            self.repository.save_resource(resolved_workspace_id, indexed)
            summary["sandbox_synced"] = bool(
                indexed.sandbox_path
                and (str(indexed.sandbox_path) != before_path or not before_path)
            )
            if indexed.canonical_markdown_path and indexed.kind == "markdown":
                # md-only cleanup happens after the sandbox copy exists; the
                # sandbox keeps the project-readable artifact while the
                # library itself retains only Markdown. The service checks
                # that the canonical document is readable before it drops the
                # upload.
                self.resource_service._discard_managed_inline_source(
                    resolved_workspace_id, indexed
                )

        assets = self.memory_service.record_teaching_assets_from_resource(
            resolved_workspace_id,
            indexed,
        )
        summary["teaching_assets_created"] = len(assets or [])

        all_resource_ids = [
            item.id
            for item in self.repository.list_resources(resolved_workspace_id)
            if item.index_status == "indexed"
        ]
        if all_resource_ids:
            workspace_context = self.resource_service.build_workspace_understanding_context(
                resolved_workspace_id,
                all_resource_ids,
            )
            if workspace_context:
                workspace_understanding = self.pedagogy_service.build_workspace_understanding(
                    request=TurnRequest(
                        workspace_id=resolved_workspace_id,
                        message="Refresh workspace understanding from indexed resources.",
                        resource_ids=all_resource_ids,
                        intent="coach",
                    ),
                    memory_snapshot=self.memory_service.snapshot(resolved_workspace_id),
                    resource_context=workspace_context,
                )
                if workspace_understanding is not None:
                    self.memory_service.save_workspace_understanding(
                        resolved_workspace_id,
                        workspace_understanding,
                    )
                    summary["workspace_understanding_refreshed"] = True

        if indexed.knowledge_fragments and self.resource_service.is_curatable_resource(indexed):
            focus_area = indexed.name.strip() or indexed.kind
            for fragment in indexed.knowledge_fragments[:2]:
                if not isinstance(fragment, dict):
                    continue
                self.research_service.record_background_reference(
                    workspace_id=resolved_workspace_id,
                    focus_area=focus_area,
                    source=str(fragment.get("source", indexed.canonical_source or indexed.source)),
                    content=str(fragment.get("snippet", indexed.summary or indexed.name)),
                    trust_score=float(
                        fragment.get("trust_score", indexed.trust_score) or indexed.trust_score
                    ),
                    tags=[
                        "resource-index",
                        indexed.kind,
                        *[str(flag) for flag in indexed.quality_flags[:2]],
                    ],
                )
                summary["research_references_recorded"] += 1

        if refresh_sessions:
            summary["sessions_refreshed"] = self.refresh_workspace_sessions(resolved_workspace_id)
        self._invalidate_stale_resource_artifacts(resolved_workspace_id, indexed)
        return indexed, summary

    def _invalidate_stale_resource_artifacts(
        self,
        workspace_id: str,
        indexed: ResourceRecord,
    ) -> None:
        """Version change → stale citations and project skills.

        Shared by the HTTP index route and the agent/background organizer, so
        one path cannot keep old citations "current" after a resource changes.
        """
        version_store = self.resource_version_store
        if version_store is None:
            return
        content_hash = version_store.current_content_hash(workspace_id, indexed.id)
        if not content_hash:
            return
        attempt_store = getattr(self, "attempt_store", None)
        if attempt_store is not None:
            attempt_store.mark_evidence_resource_version_stale(
                workspace_id=workspace_id,
                resource_id=indexed.id,
                current_content_hash=content_hash,
            )
            if not indexed.quality_flags:
                attempt_store.clear_evidence_source_deleted(
                    workspace_id=workspace_id,
                    content_hash=content_hash,
                    resource_id=indexed.id,
                )
                attempt_store.clear_evidence_resource_version_stale(
                    workspace_id=workspace_id,
                    resource_id=indexed.id,
                    current_content_hash=content_hash,
                )
        from ..skills.runtime import runtime_skill_registry

        registry = runtime_skill_registry(self)
        if registry is not None:
            registry.mark_project_skill_stale_for_content(
                workspace_id=workspace_id,
                resource_id=indexed.id,
                current_content_hash=content_hash,
            )

    async def run_background_resource_organizer(self) -> None:
        """One bounded startup sweep, then the organizer goes quiet.

        Uploads and browser-capture downloads only *register* a resource
        (``index_status="pending"``); without a sweep it stays invisible to
        retrieval until the learner presses 索引 on each one. The sweep is
        event-driven, never periodic: this startup pass clears any backlog,
        and every later arrival calls :meth:`request_organizer_sweep` — one
        debounced, single-flight pass per burst of new resources. Purely
        local parsing: no LLM calls, no network, so it burns no tokens while
        idle.
        """
        logger.info("[resources] background organizer armed (startup sweep in %.0fs)",
                    BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS)
        await asyncio.sleep(BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS)
        try:
            organized = await self.organize_pending_resources_once()
            if organized:
                logger.info(
                    "[resources] startup organizer indexed %d pending resource(s)",
                    organized,
                )
        except asyncio.CancelledError:
            raise
        except Exception:  # noqa: BLE001 - a failed sweep must not kill shutdown
            logger.exception("[resources] startup organizer sweep failed")

    async def organize_pending_resources_once(self) -> int:
        workspace_id = self.resolve_workspace_id()
        if not workspace_id:
            return 0
        candidates = [
            record
            for record in self.repository.list_resources(workspace_id)
            if record.index_status == "pending" and record.parse_status != "failed"
        ]
        organized = 0
        for record in candidates[:BACKGROUND_ORGANIZER_BATCH]:
            try:
                indexed = await asyncio.to_thread(
                    self.resource_service.index,
                    workspace_id,
                    ResourceIndexRequest(resource_id=record.id, enable_network=False),
                )
                self.postprocess_indexed_resource(workspace_id, indexed)
                organized += 1
            except Exception:  # noqa: BLE001 - one bad resource must not stop the sweep
                logger.exception(
                    "[resources] background index failed for %s",
                    record.id,
                )
        return organized

    def bind_organizer_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        """Remember the serving loop so worker threads can request sweeps."""
        self._organizer_loop = loop

    def request_resource_digestion(self, workspace_id: str, resource_ids: list[str]) -> None:
        """Thread-safe, deduplicated teaching-digestion request.

        Called from the coaching-turn path after a turn actually *used* those
        resources. One in-flight digestion at a time, and each resource is
        digested once per content version (cache key below) — a library is
        never blanket-processed, so token spend stays proportional to what the
        learner is actually studying.
        """
        loop = self._organizer_loop
        if loop is None or loop.is_closed():
            return
        wanted = [
            resource_id.strip()
            for resource_id in resource_ids
            if resource_id and resource_id.strip()
        ]
        if not wanted:
            return
        try:
            loop.call_soon_threadsafe(self._schedule_resource_digestion, workspace_id, wanted)
        except RuntimeError:
            return

    def _schedule_resource_digestion(self, workspace_id: str, resource_ids: list[str]) -> None:
        queued = [rid for rid in resource_ids if rid not in self._digest_queued]
        self._digest_queued.update(queued)

        async def drain() -> None:
            # A quiet period after the requesting turn: the coach's own reply
            # is never delayed or interleaved with digestion traffic.
            await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
            for resource_id in queued:
                try:
                    await self.digest_resource_for_teaching(workspace_id, resource_id)
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - digestion is best-effort
                    logger.exception(
                        "[resources] teaching digestion failed for %s",
                        resource_id,
                    )
                finally:
                    self._digest_queued.discard(resource_id)

        bg_tasks = getattr(self, "_background_digest_tasks", None)
        if not isinstance(bg_tasks, set):
            bg_tasks = set()
            self._background_digest_tasks = bg_tasks
        task = asyncio.create_task(drain())
        bg_tasks.add(task)
        task.add_done_callback(bg_tasks.discard)

    async def digest_resource_for_teaching(
        self,
        workspace_id: str,
        resource_id: str,
    ) -> dict[str, object] | None:
        """Digest ONE resource into teaching materials — 总结、预备题目、直观案例.

        This is the *expensive* kind of organizing (one LLM call), so it runs
        only on demand: after a coaching turn used the resource, or via
        ``POST /resource/digest``. Results persist as teaching assets with a
        content-hash cache key, so the same version is never paid for twice.
        """
        record = next(
            (
                item
                for item in self.repository.list_resources(workspace_id)
                if item.id == resource_id
            ),
            None,
        )
        if record is None or record.index_status != "indexed":
            return None
        content_hash = ""
        version_store = self.resource_version_store
        if version_store is not None:
            content_hash = version_store.current_content_hash(workspace_id, resource_id) or ""
        content_language = (record.content_language or "").strip()
        lang_suffix = f"::{content_language}" if content_language else ""
        cache_prefix = f"resource-digest::{resource_id}::"
        cache_key = f"{cache_prefix}{content_hash or 'v0'}{lang_suffix}"
        current_version = [
            asset
            for asset in self.repository.list_teaching_assets(workspace_id=workspace_id)
            if asset.source_key == cache_key
        ]
        if current_version:
            return {"cached": True, "assets": current_version}

        chunks = self.resource_service.registry.list_chunks(resource_id)
        material = "\n\n".join(
            chunk.text for chunk in sorted(chunks, key=lambda item: item.order) if chunk.text
        )[:RESOURCE_DIGEST_MAX_CHARS]
        if not material.strip():
            material = (record.summary or "").strip()
        if not material:
            return None

        service = self.workspace_provider_service(workspace_id) or self.provider_service
        if service is None or not service.has_usable_credential():
            return None
        raw = await service.chat_completion(
            [
                {
                    "role": "system",
                    "content": (
                        "你是教练的教学准备助手。基于给定材料，输出严格的 JSON（不要代码围栏、"
                        "不要多余文字），字段："
                        '{"summary": string, "practice_questions": string[3], '
                        '"intuitive_examples": string[2], "common_pitfalls": string[2]}。'
                        "summary 用三句话讲清材料的核心机制；practice_questions 是学习者读完应能"
                        "回答的预备题；intuitive_examples 用贴近生活的类比解释；common_pitfalls "
                        "列出易误解点。全部使用简体中文。"
                    ),
                },
                {
                    "role": "user",
                    "content": f"材料标题：{record.name}\n\n材料内容：\n{material}",
                },
            ],
            temperature=0.2,
            max_tokens=900,
        )
        digest = _parse_teaching_digest(raw)
        if digest is None:
            logger.warning(
                "[resources] teaching digestion returned unparseable output for %s",
                resource_id,
            )
            return None

        saved: list[TeachingKnowledgeAsset] = []
        focus_area = record.name.strip() or record.kind
        retrieved_hints = [focus_area, record.kind, *record.tags[:2]]
        bundles: list[tuple[TeachingAssetKind, str, str]] = [
            ("concept_card", "核心总结", digest.get("summary", "")),
            ("exercise_set", "预备题目", "\n".join(digest.get("practice_questions", []))),
            ("code_examples", "直观案例", "\n".join(digest.get("intuitive_examples", []))),
            ("common_pitfall", "常见误区", "\n".join(digest.get("common_pitfalls", []))),
        ]
        for kind, label, body in bundles:
            body = str(body or "").strip()
            if not body:
                continue
            asset = TeachingKnowledgeAsset(
                # Deterministic id: re-digesting the same content version
                # upserts the same rows instead of accumulating duplicates.
                id=f"asset-{hashlib.sha1(cache_key.encode()).hexdigest()[:12]}-{kind}",
                kind=kind,
                scope="project",
                workspace_id=workspace_id,
                title=f"{focus_area} · {label}",
                summary=body[:400],
                concept_card=body if kind == "concept_card" else "",
                exercise_seed=body if kind == "exercise_set" else "",
                example=body if kind == "code_examples" else "",
                common_pitfall=body if kind == "common_pitfall" else "",
                origin="resource",
                source_key=cache_key,
                source_ids=[resource_id],
                source_fragments=[record.canonical_source or record.source],
                evidence_snippets=[body[:400]],
                retrieval_hints=retrieved_hints,
                source_summary=(record.summary or "")[:400],
                source_freshness=record.freshness,
                source_retrieved_at=record.fetched_at,
                tags=[record.kind, *record.tags[:2]],
                focus_area=focus_area,
                scenario="resource_digest",
                trust_score=record.trust_score,
            )
            saved.append(self.memory_service.record_teaching_asset(workspace_id, asset))
        return {"cached": False, "assets": saved}

    def request_organizer_sweep(self) -> None:
        """Thread-safe, debounced, single-flight sweep request.

        Called from sync routes (upload / capture) running in FastAPI's
        worker pool whenever a new pending resource exists. Bursts coalesce:
        one pass runs after the quiet period, and an arrival during a running
        pass carries over exactly once. No timers, no idle wakeups.
        """
        loop = self._organizer_loop
        if loop is None or loop.is_closed():
            return
        try:
            loop.call_soon_threadsafe(self._schedule_organizer_sweep)
        except RuntimeError:
            # Loop already torn down during shutdown.
            return

    def _schedule_organizer_sweep(self) -> None:
        if self._organizer_sweep_task is not None and not self._organizer_sweep_task.done():
            self._organizer_sweep_pending = True
            return

        async def sweep() -> None:
            await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
            while True:
                self._organizer_sweep_pending = False
                try:
                    organized = await self.organize_pending_resources_once()
                    if organized:
                        logger.info(
                            "[resources] event organizer indexed %d pending resource(s)",
                            organized,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - one bad pass must not strand the flag
                    logger.exception("[resources] event organizer sweep failed")
                if not self._organizer_sweep_pending:
                    return

        self._organizer_sweep_task = asyncio.create_task(sweep())

