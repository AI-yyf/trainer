"""Background resource organizer and teaching-digest helpers for TrainerRuntime."""

from __future__ import annotations

import asyncio
import hashlib
import logging
import threading
from typing import Any, TypedDict

from ..core.models import (
    ResourceIndexRequest,
    ResourceRecord,
    TeachingAssetKind,
    TeachingKnowledgeAsset,
    TurnRequest,
)

logger = logging.getLogger("trainer.runtime")

BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS = 20.0
BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS = 15.0
BACKGROUND_ORGANIZER_BATCH = 5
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


def postprocess_indexed_resource(
    runtime: Any,
    workspace_id: str,
    indexed: ResourceRecord,
    *,
    refresh_sessions: bool = True,
) -> tuple[ResourceRecord, dict[str, Any]]:
    """Run the canonical post-index resource closure."""
    resolved_workspace_id = runtime.repository.resolve_context_id(workspace_id) or workspace_id
    summary: dict[str, Any] = {
        "sandbox_synced": False,
        "teaching_assets_created": 0,
        "workspace_understanding_refreshed": False,
        "research_references_recorded": 0,
        "sessions_refreshed": 0,
    }

    if runtime.sandbox_service is not None:
        set_resolver = getattr(
            runtime.sandbox_service, "set_workspace_sandbox_root_resolver", None
        )
        if callable(set_resolver):
            set_resolver(runtime.resolve_workspace_sandbox_root)
        before_path = str(indexed.sandbox_path or "")
        indexed = runtime.sandbox_service.sync_resource(resolved_workspace_id, indexed)
        runtime.repository.save_resource(resolved_workspace_id, indexed)
        summary["sandbox_synced"] = bool(
            indexed.sandbox_path
            and (str(indexed.sandbox_path) != before_path or not before_path)
        )
        if indexed.canonical_markdown_path and indexed.kind == "markdown":
            runtime.resource_service._discard_managed_inline_source(
                resolved_workspace_id, indexed
            )

    assets = runtime.memory_service.record_teaching_assets_from_resource(
        resolved_workspace_id,
        indexed,
    )
    summary["teaching_assets_created"] = len(assets or [])

    all_resource_ids = [
        item.id
        for item in runtime.repository.list_resources(resolved_workspace_id)
        if item.index_status == "indexed"
    ]
    if all_resource_ids:
        workspace_context = runtime.resource_service.build_workspace_understanding_context(
            resolved_workspace_id,
            all_resource_ids,
        )
        if workspace_context:
            workspace_understanding = runtime.pedagogy_service.build_workspace_understanding(
                request=TurnRequest(
                    workspace_id=resolved_workspace_id,
                    message="Refresh workspace understanding from indexed resources.",
                    resource_ids=all_resource_ids,
                    intent="coach",
                ),
                memory_snapshot=runtime.memory_service.snapshot(resolved_workspace_id),
                resource_context=workspace_context,
            )
            if workspace_understanding is not None:
                runtime.memory_service.save_workspace_understanding(
                    resolved_workspace_id,
                    workspace_understanding,
                )
                summary["workspace_understanding_refreshed"] = True

    if indexed.knowledge_fragments and runtime.resource_service.is_curatable_resource(indexed):
        focus_area = indexed.name.strip() or indexed.kind
        for fragment in indexed.knowledge_fragments[:2]:
            if not isinstance(fragment, dict):
                continue
            runtime.research_service.record_background_reference(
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
        summary["sessions_refreshed"] = runtime.refresh_workspace_sessions(resolved_workspace_id)
    _invalidate_stale_resource_artifacts(runtime, resolved_workspace_id, indexed)
    return indexed, summary


def _invalidate_stale_resource_artifacts(
    runtime: Any,
    workspace_id: str,
    indexed: ResourceRecord,
) -> None:
    """Version change -> stale citations and project skills."""
    version_store = runtime.resource_version_store
    if version_store is None:
        return
    content_hash = version_store.current_content_hash(workspace_id, indexed.id)
    if not content_hash:
        return
    attempt_store = getattr(runtime, "attempt_store", None)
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
    from ..features.providers.skills.runtime import runtime_skill_registry

    registry = runtime_skill_registry(runtime)
    if registry is not None:
        registry.mark_project_skill_stale_for_content(
            workspace_id=workspace_id,
            resource_id=indexed.id,
            current_content_hash=content_hash,
        )


async def run_background_resource_organizer(runtime: Any) -> None:
    """One bounded startup sweep, then the organizer goes quiet."""
    logger.info(
        "[resources] background organizer armed (startup sweep in %.0fs)",
        BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS,
    )
    await asyncio.sleep(BACKGROUND_ORGANIZER_STARTUP_DELAY_SECONDS)
    try:
        organized = await runtime.organize_pending_resources_once()
        if organized:
            logger.info("[resources] startup organizer indexed %d pending resource(s)", organized)
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 - a failed sweep must not kill shutdown
        logger.exception("[resources] startup organizer sweep failed")


_RUNTIME_LOCK_INIT = threading.Lock()


def _resource_index_lock(runtime: Any) -> Any:
    """Serialize index+postprocess so background sweeps never race explicit /resource/index."""
    lock = getattr(runtime, "_resource_index_lock", None)
    if lock is not None:
        return lock
    with _RUNTIME_LOCK_INIT:
        lock = getattr(runtime, "_resource_index_lock", None)
        if lock is None:
            lock = threading.RLock()
            runtime._resource_index_lock = lock
        return lock


def index_and_postprocess_resource(
    runtime: Any,
    workspace_id: str,
    request: ResourceIndexRequest,
    *,
    only_if_pending: bool = False,
) -> ResourceRecord | None:
    """Run resource indexing and canonical postprocessing atomically under the runtime index lock."""
    with _resource_index_lock(runtime):
        if only_if_pending:
            current = runtime.repository.get_resource(workspace_id, request.resource_id)
            if current is None or current.index_status != "pending" or current.parse_status == "failed":
                return None
        indexed_rec = runtime.resource_service.index(workspace_id, request)
        indexed_rec, _ = runtime.postprocess_indexed_resource(workspace_id, indexed_rec)
        return indexed_rec


async def organize_pending_resources_once(runtime: Any, workspace_id: str | None = None) -> int:
    explicit_workspace_id = (workspace_id or "").strip()
    resolved_workspace_id = (
        runtime.resolve_workspace_id(workspace_id=explicit_workspace_id)
        if explicit_workspace_id
        else runtime.resolve_workspace_id()
    )
    if not resolved_workspace_id:
        return 0
    candidates = [
        record
        for record in runtime.repository.list_resources(resolved_workspace_id)
        if record.index_status == "pending" and record.parse_status != "failed"
    ]
    organized = 0
    for record in candidates[:BACKGROUND_ORGANIZER_BATCH]:
        try:
            indexed = await asyncio.to_thread(
                index_and_postprocess_resource,
                runtime,
                resolved_workspace_id,
                ResourceIndexRequest(resource_id=record.id, enable_network=False),
                only_if_pending=True,
            )
            if indexed is not None:
                organized += 1
        except Exception:  # noqa: BLE001 - one bad resource must not stop the sweep
            logger.exception("[resources] background index failed for %s", record.id)
    return organized


def bind_organizer_loop(runtime: Any, loop: asyncio.AbstractEventLoop) -> None:
    """Remember the serving loop so worker threads can request sweeps."""
    runtime._organizer_loop = loop


def request_resource_digestion(
    runtime: Any, workspace_id: str, resource_ids: list[str]
) -> None:
    """Thread-safe, deduplicated teaching-digestion request."""
    loop = runtime._organizer_loop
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
        loop.call_soon_threadsafe(_schedule_resource_digestion, runtime, workspace_id, wanted)
    except RuntimeError:
        return


def _schedule_resource_digestion(
    runtime: Any, workspace_id: str, resource_ids: list[str]
) -> None:
    queued = [rid for rid in resource_ids if rid not in runtime._digest_queued]
    runtime._digest_queued.update(queued)

    async def drain() -> None:
        await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
        for resource_id in queued:
            try:
                await runtime.digest_resource_for_teaching(workspace_id, resource_id)
            except asyncio.CancelledError:
                raise
            except Exception:  # noqa: BLE001 - digestion is best-effort
                logger.exception("[resources] teaching digestion failed for %s", resource_id)
            finally:
                runtime._digest_queued.discard(resource_id)

    bg_tasks = getattr(runtime, "_background_digest_tasks", None)
    if not isinstance(bg_tasks, set):
        bg_tasks = set()
        runtime._background_digest_tasks = bg_tasks
    task = asyncio.create_task(drain())
    bg_tasks.add(task)
    task.add_done_callback(bg_tasks.discard)


def _learner_digest_context(runtime: Any, workspace_id: str) -> str:
    """Return the learner-state section for the digestion prompt, or ``""``.

    The cache key deliberately stays resource-only. Asset ids are derived from the
    cache key and ``record_teaching_asset`` upserts on ``asset_id``, so a state-aware
    key would mint a second row per resource and every ``list_teaching_assets``
    consumer (stage materials, snapshot, catalog) would then show the same resource
    twice. Trade-off: a digest is calibrated to the weaknesses the learner had when
    it was generated and is not re-digested when they change.
    """
    weaknesses = sorted(
        {
            str(item).strip()
            for item in (runtime.memory_service.weaknesses(workspace_id) or [])
            if str(item).strip()
        }
    )[:5]
    if not weaknesses:
        return ""
    return "学习者当前薄弱点（据此校准预备题难度与侧重点，不要直接罗列）：\n" + "\n".join(
        f"- {item}" for item in weaknesses
    )


async def digest_resource_for_teaching(
    runtime: Any,
    workspace_id: str,
    resource_id: str,
) -> dict[str, object] | None:
    """Digest ONE resource into teaching materials — 总结、预备题目、直观案例."""
    record = next(
        (
            item
            for item in runtime.repository.list_resources(workspace_id)
            if item.id == resource_id
        ),
        None,
    )
    if record is None or record.index_status != "indexed":
        return None
    content_hash = ""
    version_store = runtime.resource_version_store
    if version_store is not None:
        content_hash = version_store.current_content_hash(workspace_id, resource_id) or ""
    content_language = (record.content_language or "").strip()
    lang_suffix = f"::{content_language}" if content_language else ""
    learner_section = _learner_digest_context(runtime, workspace_id)
    cache_key = f"resource-digest::{resource_id}::{content_hash or 'v0'}{lang_suffix}"
    current_version = [
        asset
        for asset in runtime.repository.list_teaching_assets(workspace_id=workspace_id)
        if asset.source_key == cache_key
    ]
    if current_version:
        return {"cached": True, "assets": current_version}

    chunks = runtime.resource_service.registry.list_chunks(resource_id)
    material = "\n\n".join(
        chunk.text for chunk in sorted(chunks, key=lambda item: item.order) if chunk.text
    )[:RESOURCE_DIGEST_MAX_CHARS]
    if not material.strip():
        material = (record.summary or "").strip()
    if not material:
        return None

    service = runtime.workspace_provider_service(workspace_id) or runtime.provider_service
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
                "content": (
                    f"材料标题：{record.name}\n\n材料内容：\n{material}"
                    + (f"\n\n{learner_section}" if learner_section else "")
                ),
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
        saved.append(runtime.memory_service.record_teaching_asset(workspace_id, asset))
    return {"cached": False, "assets": saved}


def request_organizer_sweep(runtime: Any, workspace_id: str | None = None) -> None:
    """Thread-safe, debounced, single-flight sweep request.

    ``workspace_id`` names the workspace whose pending resources the pass must
    index. Without it the pass falls back to the runtime's resolved workspace
    (the latest session's), which is only correct for single-workspace use.
    """
    loop = runtime._organizer_loop
    if loop is None or loop.is_closed():
        return
    try:
        loop.call_soon_threadsafe(_schedule_organizer_sweep, runtime, workspace_id)
    except RuntimeError:
        return


def _schedule_organizer_sweep(runtime: Any, workspace_id: str | None = None) -> None:
    runtime._organizer_sweep_workspaces.add((workspace_id or "").strip())
    if runtime._organizer_sweep_task is not None and not runtime._organizer_sweep_task.done():
        runtime._organizer_sweep_pending = True
        return

    async def sweep() -> None:
        await asyncio.sleep(BACKGROUND_ORGANIZER_DEBOUNCE_SECONDS)
        while True:
            runtime._organizer_sweep_pending = False
            # Drain the requested workspaces so an arrival for another workspace
            # during a running pass is not silently dropped by the single-flight
            # chain. "" means "resolve the runtime workspace at pass time".
            targets = sorted(runtime._organizer_sweep_workspaces) or [""]
            runtime._organizer_sweep_workspaces.clear()
            for target in targets:
                try:
                    organized = await runtime.organize_pending_resources_once(target or None)
                    if organized:
                        logger.info(
                            "[resources] event organizer indexed %d pending resource(s)",
                            organized,
                        )
                except asyncio.CancelledError:
                    raise
                except Exception:  # noqa: BLE001 - one bad pass must not strand the flag
                    logger.exception("[resources] event organizer sweep failed")
            if not runtime._organizer_sweep_pending:
                return

    runtime._organizer_sweep_task = asyncio.create_task(sweep())
