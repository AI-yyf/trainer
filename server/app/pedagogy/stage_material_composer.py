"""Stage material composition for learning-plan stages.

Composes a bounded set of teaching materials (study guide, cheat sheet,
exercise set, code examples) for one learning-plan stage. Generation asks the
LLM once for a single JSON payload covering all four material kinds; on
failure it retries once with a higher temperature, then falls back to a
deterministic, content-bearing skeleton assembled from the stage definition.
The composer never raises: callers always receive a usable list of assets.

Also exposes :func:`compose_principle_explainer_asset`, a deterministic
helper that turns a principle + context into one persisted ``TeachingKnowledgeAsset``.
"""

from __future__ import annotations

import logging
from collections.abc import Iterable
from typing import Any, cast

from ..core.models import (
    LearningPlan,
    StageMaterialItem,
    TeachingAssetKind,
    TeachingKnowledgeAsset,
)
from ..training.card_generator import _parse_llm_json

logger = logging.getLogger(__name__)

_MAX_MATERIALS = 6
_MATERIAL_MAX_TOKENS = 4096
_DEFAULT_MATERIAL_LANGUAGE = "zh-CN"

# kind -> TeachingKnowledgeAsset text field that carries the full content.
_CONTENT_FIELD_BY_KIND: dict[str, str] = {
    "study_guide": "concept_card",
    "cheat_sheet": "exercise_seed",
    "exercise_set": "exercise_seed",
    "code_examples": "example",
}

_STAGE_MATERIAL_SYSTEM_PROMPT = (
    "You are a learning designer composing materials for one stage of a learning plan. "
    "Ground every material in the stage goal, outcomes, and exercises, the learner profile "
    "summary, and the provided indexed resource titles and teaching asset hints. Never cite "
    "a resource that was not provided.\n"
    "\n"
    "Respond with ONLY one JSON object, no prose and no code fences, shaped exactly like:\n"
    '{"materials": [{"kind": "<kind>", "title": "...", "summary": "...", "content": "...", '
    '"sources": ["..."]}]}\n'
    "Rules:\n"
    "- kind must be one of: study_guide, cheat_sheet, exercise_set, code_examples.\n"
    "- Include exactly one material for each of the four kinds.\n"
    "- content carries the full material text in markdown; summary is a one-sentence description.\n"
    "- sources lists the provided resource titles, teaching assets, or plan artifacts each "
    "material draws on."
)

_ZH_FALLBACK_LABELS: dict[str, str] = {
    "study_guide": "学习指南",
    "cheat_sheet": "速查表",
    "exercise_set": "练习集",
    "code_examples": "示例代码",
}

_EN_FALLBACK_LABELS: dict[str, str] = {
    "study_guide": "Study guide",
    "cheat_sheet": "Cheat sheet",
    "exercise_set": "Exercise set",
    "code_examples": "Code examples",
}


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))


def _localized_text(english: str, chinese: str, language: str | None) -> str:
    return chinese if _prefers_chinese(language) else english


def _build_materials_user_prompt(
    *,
    plan_title: str,
    stage_title: str,
    stage_goal: str,
    stage_outcomes: list[str],
    stage_exercises: list[str],
    focus_area: str,
    profile_summary: str,
    indexed_resource_titles: list[str],
    teaching_asset_hints: list[str],
    language: str,
    research_hints: list[str] | None = None,
) -> str:
    lines = [
        f"Plan: {plan_title.strip() or '(untitled plan)'}",
        f"Stage: {stage_title.strip() or '(untitled stage)'}",
        f"Stage goal: {stage_goal.strip() or '(not provided)'}",
    ]
    if focus_area.strip():
        lines.append(f"Focus area: {focus_area.strip()}")
    lines.append("Stage outcomes:")
    lines.extend(f"- {outcome.strip()}" for outcome in stage_outcomes if outcome.strip())
    lines.append("Stage exercises:")
    lines.extend(f"- {exercise.strip()}" for exercise in stage_exercises if exercise.strip())
    lines.append(f"Learner profile summary: {profile_summary.strip() or '(not provided)'}")
    lines.append("Indexed resource titles available for grounding:")
    lines.extend(f"- {title.strip()}" for title in indexed_resource_titles if title.strip())
    lines.append("Existing teaching asset hints:")
    lines.extend(f"- {hint.strip()}" for hint in teaching_asset_hints if hint.strip())
    prep_hints = [hint for hint in (research_hints or []) if hint.strip()]
    if prep_hints:
        lines.append("Background preparation collected for this stage (use as grounding, prefer over inventing sources):")
        lines.extend(f"- {hint.strip()}" for hint in prep_hints)
    lines.append(f"Language: write every title, summary, content, and source note in {language}.")
    return "\n".join(lines)


def _extract_valid_materials(data: dict[str, Any] | None) -> list[dict[str, Any]]:
    """Validate raw LLM materials: known kind, non-empty title and content, capped."""
    if not isinstance(data, dict):
        return []
    raw_materials = data.get("materials")
    if not isinstance(raw_materials, list):
        return []
    valid: list[dict[str, Any]] = []
    for item in raw_materials:
        if not isinstance(item, dict):
            continue
        kind = str(item.get("kind") or "").strip()
        title = str(item.get("title") or "").strip()
        content = str(item.get("content") or "").strip()
        if kind not in _CONTENT_FIELD_BY_KIND or not title or not content:
            continue
        valid.append(item)
        if len(valid) >= _MAX_MATERIALS:
            break
    return valid


def _asset_from_material(
    material: dict[str, Any],
    *,
    workspace_id: str,
    stage_id: str,
    focus_area: str,
) -> TeachingKnowledgeAsset:
    """Convert one validated LLM material into a TeachingKnowledgeAsset."""
    kind = cast(TeachingAssetKind, str(material.get("kind") or "").strip())
    title = str(material.get("title") or "").strip()
    content = str(material.get("content") or "").strip()
    summary = str(material.get("summary") or "").strip() or content
    sources = [
        source.strip()
        for source in material.get("sources") or []
        if isinstance(source, str) and source.strip()
    ]
    payload: dict[str, Any] = {
        "kind": kind,
        "scope": "project",
        "workspace_id": workspace_id,
        "title": title,
        "summary": summary,
        "plan_stage_id": stage_id,
        "focus_area": focus_area,
        "origin": "manual",
        "source_ids": [f"plan_stage:{stage_id}"] if stage_id else [],
        "evidence_snippets": sources,
        "tags": ["stage-material"],
    }
    payload[_CONTENT_FIELD_BY_KIND[kind]] = content
    return TeachingKnowledgeAsset(**payload)


def _fallback_asset(
    kind: str,
    *,
    workspace_id: str,
    stage_id: str,
    stage_title: str,
    stage_goal: str,
    outcomes: list[str],
    exercises: list[str],
    focus_area: str,
    language: str | None,
) -> TeachingKnowledgeAsset:
    """Deterministic, content-bearing skeleton for one material kind."""
    outcome_bullets = "\n".join(f"- {outcome}" for outcome in outcomes)
    exercise_lines = "\n".join(
        f"{index}. {exercise.strip()}" for index, exercise in enumerate(exercises, start=1)
    ) or _localized_text(
        "No explicit exercises were attached; run one small verifiable practice per outcome above.",
        "本阶段没有显式练习；针对上面每一条结果各做一次可验证的小练习。",
        language,
    )
    topic = focus_area.strip() or stage_goal.strip() or stage_title.strip()
    title = _localized_text(
        f"{_EN_FALLBACK_LABELS[kind]}: {stage_title}",
        f"{_ZH_FALLBACK_LABELS[kind]}：{stage_title}",
        language,
    )
    summary = _localized_text(
        f"Skeleton {_EN_FALLBACK_LABELS[kind].lower()} for stage '{stage_title}', built from the "
        "stage goal and outcomes.",
        f"阶段「{stage_title}」的{_ZH_FALLBACK_LABELS[kind]}骨架，基于阶段目标与结果生成。",
        language,
    )

    if kind == "study_guide":
        content = _localized_text(
            f"This study guide covers the stage '{stage_title}'.\n\n"
            f"Stage goal: {stage_goal.strip() or '(not provided)'}\n\n"
            f"After this stage you should be able to:\n{outcome_bullets}\n\n"
            "How to use it: read the linked resources first, then self-check against each "
            "outcome; return to the Coach conversation with a concrete question when stuck.",
            f"本学习指南覆盖阶段「{stage_title}」。\n\n"
            f"阶段目标：{stage_goal.strip() or '（未提供）'}\n\n"
            f"完成本阶段后你应当能够：\n{outcome_bullets}\n\n"
            "使用方式：先通读关联资料，再逐条结果自查；遇到卡点回到 Coach 对话，带着具体问题继续。",
            language,
        )
    elif kind == "cheat_sheet":
        content = _localized_text(
            f"Cheat sheet for '{stage_title}'.\n\nKey points:\n{outcome_bullets}\n\n"
            "How to use it: when stuck mid-practice, check this sheet first, then return to the "
            "full study guide for context.",
            f"「{stage_title}」速查表。\n\n要点：\n{outcome_bullets}\n\n"
            "用法：练习卡住时先回看本表，再回到完整学习指南核对上下文。",
            language,
        )
    elif kind == "exercise_set":
        content = _localized_text(
            f"Exercise set for '{stage_title}'. Work through in order:\n{exercise_lines}\n\n"
            "After each item, record the evidence that proves your answer is correct.",
            f"「{stage_title}」练习集。按顺序完成：\n{exercise_lines}\n\n"
            "每题完成后记录：你用了什么证据证明自己答对了。",
            language,
        )
    else:  # code_examples
        content = _localized_text(
            f"Code example scaffold for '{stage_title}'.\n\n"
            f"Build one minimal example around '{topic}':\n"
            "1. Pick the smallest relevant file or function in the project.\n"
            "2. Run the smallest possible check after the change.\n"
            "3. Record the output and name which stage outcome it proves.",
            f"「{stage_title}」示例代码骨架。\n\n"
            f"围绕「{topic}」写一个最小示例：\n"
            "1. 选择项目中最小相关的文件或函数。\n"
            "2. 实现或修改后运行最小检查。\n"
            "3. 记录输出，并说明它证明了哪一条阶段结果。",
            language,
        )

    return TeachingKnowledgeAsset(
        kind=cast(TeachingAssetKind, kind),
        scope="project",
        workspace_id=workspace_id,
        title=title,
        summary=summary,
        plan_stage_id=stage_id,
        focus_area=focus_area,
        origin="manual",
        source_ids=[f"plan_stage:{stage_id}"] if stage_id else [],
        tags=["stage-material", "stage-material-fallback"],
        **cast(dict[str, Any], {_CONTENT_FIELD_BY_KIND[kind]: content}),
    )


class StageMaterialComposer:
    """Compose the four stage material kinds for one learning-plan stage.

    Mirrors the card generator philosophy: LLM content first, one transparent
    retry, deterministic content-bearing templates only as fallback, and never
    an exception surfaced to the caller.
    """

    def __init__(self, provider_service: Any | None = None, event_ledger: Any | None = None) -> None:
        self._provider = provider_service
        self._event_ledger = event_ledger

    async def compose_stage_materials(
        self,
        *,
        workspace_id: str,
        plan_title: str,
        stage_id: str,
        stage_title: str,
        stage_goal: str,
        stage_outcomes: list[str],
        stage_exercises: list[str],
        focus_area: str = "",
        profile_summary: str = "",
        indexed_resource_titles: list[str] | None = None,
        teaching_asset_hints: list[str] | None = None,
        research_hints: list[str] | None = None,
        response_language: str | None = None,
    ) -> list[TeachingKnowledgeAsset]:
        language = (response_language or _DEFAULT_MATERIAL_LANGUAGE).strip()
        resource_titles = [title for title in (indexed_resource_titles or []) if title.strip()]
        asset_hints = [hint for hint in (teaching_asset_hints or []) if hint.strip()]
        prep_hints = [hint for hint in (research_hints or []) if hint.strip()]
        outcomes = [outcome for outcome in stage_outcomes if outcome.strip()]
        exercises = [exercise for exercise in stage_exercises if exercise.strip()]

        materials: list[dict[str, Any]] = []
        generation_source = "deterministic_fallback"
        if self._provider is not None:
            messages = [
                {"role": "system", "content": _STAGE_MATERIAL_SYSTEM_PROMPT},
                {
                    "role": "user",
                    "content": _build_materials_user_prompt(
                        plan_title=plan_title,
                        stage_title=stage_title,
                        stage_goal=stage_goal,
                        stage_outcomes=outcomes,
                        stage_exercises=exercises,
                        focus_area=focus_area,
                        profile_summary=profile_summary,
                        indexed_resource_titles=resource_titles,
                        teaching_asset_hints=asset_hints,
                        research_hints=prep_hints,
                        language=language,
                    ),
                },
            ]
            for attempt, temperature in ((1, 0.7), (2, 0.9)):
                try:
                    raw = await self._provider.chat_completion(
                        messages,
                        temperature=temperature,
                        max_tokens=_MATERIAL_MAX_TOKENS,
                    )
                    materials = _extract_valid_materials(_parse_llm_json(raw))
                except Exception:
                    logger.warning(
                        "Stage material LLM attempt %s failed for stage=%s",
                        attempt,
                        stage_id,
                        exc_info=True,
                    )
                    materials = []
                if materials:
                    generation_source = "llm" if attempt == 1 else "llm_retry"
                    break

        if materials:
            assets = [
                _asset_from_material(
                    material,
                    workspace_id=workspace_id,
                    stage_id=stage_id,
                    focus_area=focus_area,
                )
                for material in materials
            ]
        else:
            fallback_outcomes = outcomes or (
                [stage_goal.strip() or stage_title.strip()] if (stage_goal or stage_title).strip() else []
            )
            assets = [
                _fallback_asset(
                    kind,
                    workspace_id=workspace_id,
                    stage_id=stage_id,
                    stage_title=stage_title,
                    stage_goal=stage_goal,
                    outcomes=fallback_outcomes,
                    exercises=exercises,
                    focus_area=focus_area,
                    language=language,
                )
                for kind in _CONTENT_FIELD_BY_KIND
            ]

        self._record_generation_event(
            assets=assets,
            workspace_id=workspace_id,
            stage_id=stage_id,
            stage_title=stage_title,
            plan_title=plan_title,
            generation_source=generation_source,
        )
        return assets

    def _record_generation_event(
        self,
        *,
        assets: list[TeachingKnowledgeAsset],
        workspace_id: str,
        stage_id: str,
        stage_title: str,
        plan_title: str,
        generation_source: str,
    ) -> None:
        if self._event_ledger is None:
            return
        try:
            self._event_ledger.record_event(
                "stage_material_generated",
                actor="system",
                scope="pedagogy",
                project_id=workspace_id,
                source_chain=["stage_material_composer", generation_source],
                payload_ref={
                    "plan_title": plan_title,
                    "stage_id": stage_id,
                    "stage_title": stage_title,
                    "generation_source": generation_source,
                    "material_count": len(assets),
                },
                before_state_ref={},
                after_state_ref={"asset_ids": [asset.id for asset in assets]},
                reversibility="reversible",
                audit_note=(
                    f"Composed {len(assets)} stage materials ({generation_source}) "
                    f"for stage '{stage_title}'"
                ),
            )
        except Exception:
            logger.warning("Failed to record stage_material_generated event", exc_info=True)


def compose_principle_explainer_asset(
    *,
    workspace_id: str,
    principle: str,
    context: str = "",
    focus_area: str = "",
    response_language: str | None = None,
) -> TeachingKnowledgeAsset:
    """Turn a principle + optional context into one deterministic concept asset.

    Never raises; on unexpected failure returns a minimal asset carrying the
    context text as the concept card.
    """
    normalized_principle = principle.strip()
    normalized_focus = focus_area.strip()
    normalized_context = context.strip()
    try:
        topic = normalized_principle or normalized_focus or "Current principle"
        chinese = bool(response_language and response_language.strip().lower().startswith("zh"))
        if chinese:
            why_this = f"把「{topic}」落成可观察边界，能避免靠猜测修改大块逻辑。"
            wrong_intuition = f"容易忽略「{topic}」的边界条件，一次改太多导致失败原因混在一起。"
            anchor = normalized_context or f"围绕「{topic}」先选定最小输入、输出和可验证断言。"
            transferable = f"遇到同类问题时，先验证「{topic}」的最小不变量，再扩展覆盖面。"
            follow_up = f"为「{topic}」补一个最小边界测试，并用当前文件或命令验证一次。"
        else:
            why_this = f"Grounding '{topic}' in an explicit observable boundary prevents guesswork."
            wrong_intuition = f"Assuming '{topic}' holds across edge cases without verifying the smallest failing path first."
            anchor = normalized_context or f"Anchor '{topic}' to one concrete input/output check in the current code."
            transferable = f"On future changes, lock down the core invariant behind '{topic}' before widening scope."
            follow_up = f"Add one focused check that exercises '{topic}' on a single edge case and run it."
        sections = [f"Principle: {topic}"]
        if normalized_context:
            sections.append(f"Context: {normalized_context}")
        sections.extend(
            [
                f"Why this approach: {why_this}",
                f"Common wrong intuition: {wrong_intuition}",
                f"Concrete anchor: {anchor}",
                f"Transferable lesson: {transferable}",
                f"Follow-up exercise: {follow_up}",
            ]
        )
        return TeachingKnowledgeAsset(
            kind="concept_card",
            scope="project",
            workspace_id=workspace_id,
            title=topic,
            summary=why_this,
            concept_card="\n\n".join(sections),
            why_it_matters=transferable,
            example=anchor,
            exercise_seed=follow_up,
            anti_pattern=wrong_intuition,
            focus_area=normalized_focus,
            scenario="concept_teaching",
            origin="manual",
            tags=["principle-explainer"],
        )
    except Exception:
        logger.warning("Principle explainer asset composition failed", exc_info=True)
        return TeachingKnowledgeAsset(
            kind="concept_card",
            scope="project",
            workspace_id=workspace_id,
            title=normalized_principle or normalized_focus or "Principle note",
            concept_card=context,
            focus_area=normalized_focus,
            scenario="concept_teaching",
            origin="manual",
            tags=["principle-explainer"],
        )


def stage_material_payload(asset: TeachingKnowledgeAsset) -> StageMaterialItem:
    # Construct via the wire aliases (camelCase); the model's populate_by_name
    # keeps the runtime payload snake_case, but Pyright's synthesized __init__
    # exposes the alias names only.
    return StageMaterialItem(
        id=asset.id,
        planStageId=asset.plan_stage_id,
        kind=asset.kind,
        title=asset.title,
        summary=asset.summary,
        content=asset.concept_card or asset.example or asset.exercise_seed or asset.summary,
        focusArea=asset.focus_area,
        createdAt=asset.created_at or "",
        generationSource="template" if "stage-material-fallback" in asset.tags else "model",
    )


def stage_material_state(
    plan: LearningPlan | None,
    assets: Iterable[TeachingKnowledgeAsset],
) -> dict[str, list[StageMaterialItem]]:
    """Restore only the latest material batch owned by the visible plan."""
    if plan is None:
        return {}
    owner = f"plan:{plan.id or plan.plan_id}"
    stages = {stage.id for stage in plan.stages}
    owned = [
        asset
        for asset in assets
        if owner in asset.tags and "stage-material" in asset.tags and asset.plan_stage_id in stages
    ]
    batches: dict[str, str] = {}
    for asset in owned:
        batch = next((tag for tag in asset.tags if tag.startswith("stage-batch:")), "")
        batches[asset.plan_stage_id] = max(batches.get(asset.plan_stage_id, ""), batch)
    result: dict[str, list[StageMaterialItem]] = {}
    for asset in owned:
        batch = next((tag for tag in asset.tags if tag.startswith("stage-batch:")), "")
        if batch == batches[asset.plan_stage_id]:
            result.setdefault(asset.plan_stage_id, []).append(stage_material_payload(asset))
    order = {
        kind: index
        for index, kind in enumerate(("study_guide", "cheat_sheet", "exercise_set", "code_examples"))
    }
    for items in result.values():
        items.sort(key=lambda item: order.get(item.kind, len(order)))
    return result


_MAX_RESEARCH_HINTS = 8
_MAX_RESEARCH_HINT_CHARS = 220


def collect_research_hints(
    *,
    research_service: Any,
    workspace_id: str,
    topic: str,
    focus_area: str = "",
    limit: int = 6,
) -> list[str]:
    """Distill background research references into bounded stage-material hints."""
    reader = getattr(research_service, "recent_background_references", None)
    if not callable(reader):
        return []
    references = cast(
        list[dict[str, Any]],
        reader(
            workspace_id=workspace_id,
            focus_area=focus_area.strip() or None,
            limit=max(1, min(int(limit), 10)),
        ),
    )
    if not references:
        return []

    subject = topic.strip() or focus_area.strip() or "stage preparation"
    hints: list[str] = []
    source_types = [
        str(ref.get("source_type") or "").strip().lower()
        for ref in references
        if isinstance(ref, dict)
    ]
    if any(t in {"doc", "docs", "documentation", "article"} for t in source_types):
        hints.append(f"Official docs lane: ground {subject} in canonical concepts and constraints.")
    if any(t in {"paper", "arxiv", "literature"} for t in source_types):
        hints.append(f"Paper lane: extract key design trade-offs relevant to {subject}.")
    if any(t in {"repo", "code", "github"} for t in source_types):
        hints.append(f"Repo lane: anchor {subject} in runnable code structure and checks.")
    for reference in references[:3]:
        if not isinstance(reference, dict):
            continue
        title = str(reference.get("title", "") or "").strip()
        why = str(reference.get("why_it_matters", "") or reference.get("summary", "") or "").strip()
        if title and why:
            hints.append(f"{title}: {why}")
        elif title:
            hints.append(title)

    distilled: list[str] = []
    seen: set[str] = set()
    for hint in hints:
        cleaned = " ".join(str(hint or "").split()).strip()
        if not cleaned:
            continue
        if len(cleaned) > _MAX_RESEARCH_HINT_CHARS:
            cleaned = cleaned[: _MAX_RESEARCH_HINT_CHARS - 1].rstrip() + "…"
        signature = cleaned.lower()
        if signature in seen:
            continue
        seen.add(signature)
        distilled.append(cleaned)
        if len(distilled) >= _MAX_RESEARCH_HINTS:
            break
    return distilled
