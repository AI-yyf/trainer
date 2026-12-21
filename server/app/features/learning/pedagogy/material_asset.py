"""Teaching-asset assembly.

Turns a validated material payload — or a deterministic, content-bearing
fallback — into persisted `TeachingKnowledgeAsset` rows.
"""

from __future__ import annotations

import logging
from typing import Any, cast

from ....core.models import (
    TeachingAssetKind,
    TeachingKnowledgeAsset,
)
from ....platform.text import localized_text as _localized_text
from .material_prompt import (
    _CONTENT_FIELD_BY_KIND,
    _EN_FALLBACK_LABELS,
    _ZH_FALLBACK_LABELS,
)

logger = logging.getLogger(__name__)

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


