"""CardGenerationService part 3/5: _generate_from_plan_requirement, _make_fallback_card, _generate_from_conversation_gap, _generate_from_resource_knowledge."""

from __future__ import annotations

from pathlib import Path
from typing import cast

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
    TrainingCardTrustState,
)
from ....platform.text import localized_text as _localized_text
from .card_generator_card_fields import (
    _make_guided_scenario_pack_card,
    _plan_acceptance_criteria,
    _plan_file_symbols,
    _resource_reliability_note,
    derive_acceptance_criteria,
)
from .card_generator_try_llm_generation import CardGenerationServiceTryLlmGeneration
from .card_templates import (
    _derive_resource_trust_state,
    _match_guided_scenario_pack,
    _subject_lane,
)


class CardGenerationServiceGenerateFromPlan(CardGenerationServiceTryLlmGeneration):

    def _generate_from_plan_requirement(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = context.card_type or "flash"
        if allow_llm and self._has_usable_llm_provider() and (llm_card := self._try_llm_generation(context, "plan_requirement", card_type)) is not None:
            if context.plan_stage_id:
                llm_card.plan_links = [context.plan_stage_id]
            return llm_card
        if guided_pack := _match_guided_scenario_pack(context, source="plan_requirement"):
            card = _make_guided_scenario_pack_card(
                guided_pack, context, card_type, context.response_language or "en-US",
            )
            if context.plan_stage_id:
                card.plan_links = [context.plan_stage_id]
            return card

        lang = context.response_language
        def _loc(en: str, zh: str) -> str:
            return _localized_text(en, zh, lang)

        if card_type == "practice":
            skill = context.target_skill or context.focus_area or "plan skill"
            skills_ext = Path(str(context.current_file_path or "")).suffix.lower()
            is_code = (
                _subject_lane(context) == "code"
                or bool(_plan_file_symbols(context))
                or skills_ext in {".py", ".ts", ".tsx", ".js", ".jsx", ".go", ".rs", ".c", ".cc", ".cpp", ".java"}
            )
            plan_deliverable = (
                _loc("One small patch or learner-authored artifact tied to the current plan stage.", "一个与当前计划阶段直接相关的小补丁或学习产物。")
                if is_code
                else _loc("One small learner-authored artifact tied to the current plan stage.", "一个与当前计划阶段直接相关的小型学习产出。")
            )
            plan_rubric = [
                _loc("The action stayed tightly bounded.", "行动边界保持得很紧。"),
                _loc("The result can be verified without extra guesswork.", "结果可以在没有额外猜测的情况下验证。"),
            ]
            symbols = _plan_file_symbols(context)
            card = TrainingCardCandidateSnapshot(
                card_type="practice",
                title=_loc(f"Practice: {skill}", f"练习：{skill}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                scenario=_loc(
                    context.context_hint or "This plan stage needs one small, verifiable move.",
                    context.context_hint or "当前 plan stage 需要一个小而可验证的推进动作。",
                ),
                problem_statement=(
                    _loc(f"Turn {skill} into one narrow implementation slice you can review in one pass.", f"把 {skill} 收窄成一个可以一遍评审完的小实现切片。")
                    if is_code
                    else _loc(f"Turn {skill} into one narrow learning move you can review in one pass.", f"把 {skill} 收成一个范围很窄、可以快速复盘的学习动作。")
                ),
                suggested_workspace_action=(
                    _loc("Make one narrow change that proves the current plan step is real.", "做一个很窄的改动，证明当前计划这一步是真的落地了。")
                    if is_code
                    else _loc("Take one narrow action or produce one short artifact that proves the current plan step is real.", "做一个很窄的动作，或产出一个很短的结果，证明当前计划这一步是真的落地了。")
                ),
                deliverable=plan_deliverable,
                learner_deliverables=[
                    _loc("One focused patch on the current plan thread.", "当前计划主线上的一个聚焦补丁。")
                    if is_code
                    else _loc("One focused artifact on the current plan thread.", "当前计划主线上的一个聚焦产出。"),
                    _loc("One short note explaining why this move is the right next step.", "一段简短说明，解释为什么这一步是当前最合适的下一步。"),
                ],
                validation_method=_loc("Run the smallest relevant check and explain why the result now holds.", "运行最小相关检查，并说明为什么这次结果已经成立。"),
                verification_steps=[
                    _loc(f"Check the exact behavior around {skill}.", f"先检查 {skill} 附近的具体行为。"),
                    _loc("Confirm the move still fits in one short review pass.", "确认这一步仍然可以在一次很短的检查里看完。"),
                ],
                self_check=[
                    _loc("Did you keep the slice tight enough to review quickly?", "你有没有把切片保持得足够紧，能被快速评审？"),
                    _loc("Can you point to one concrete proof that the move works?", "你能不能指出一个具体证据，来证明这一步有效？"),
                ],
                grading_rubric=plan_rubric,
                acceptance_criteria=(
                    _plan_acceptance_criteria(context, symbols)
                    or derive_acceptance_criteria(plan_deliverable, plan_rubric, context.target_skill or context.focus_area or "", language=lang)
                    if is_code
                    else list(plan_rubric)
                ),
                expected_symbols=symbols,
                files_to_touch=[Path(str(context.current_file_path)).name] if str(context.current_file_path or "").strip() else [],
                common_mistakes=[
                    _loc("Turning the plan step into a refactor instead of a narrow proof.", "把这一步做成重构，而不是一个范围很窄的证明动作。")
                    if is_code
                    else _loc("Turning one small plan step into a broad rewrite instead of a narrow proof.", "把一个很小的计划步骤做成大改写，而不是一个范围很窄的证明动作。"),
                    _loc("Only explaining the plan without landing a visible artifact.", "只讲计划，不落成一个可见的结果。"),
                ],
                stuck_recovery=_loc("Return to the smallest boundary you can state, then prove only that boundary first.", "回到你能说清楚的最小边界，先只证明这个边界。"),
                reflection_prompt=_loc("What did this step prove, and what did you deliberately leave out?", "这一步证明了什么，又刻意没有包含什么？"),
                success_signal=_loc("One narrow plan step landed with a concrete check.", "一个很窄的计划步骤已经落地，并带着具体验证结果。"),
                return_with=(
                    _loc("Return with the patch, the check result, and one sentence of reflection.", "带着补丁、验证结果和一句复盘说明回来。")
                    if is_code
                    else _loc("Return with the artifact, the check result, and one sentence of reflection.", "带着产出、验证结果和一句复盘说明回来。")
                ),
                next_after_completion=_loc("Update evidence, then decide whether the next move should stay in practice or switch to flash review.", "更新 evidence，然后决定下一步继续 practice 还是切回 flash 复习。"),
                difficulty="medium",
            )
        else:
            card = TrainingCardCandidateSnapshot(
                card_type="flash",
                title=_loc(
                    f"Flash: {context.target_skill or context.focus_area or 'plan skill'}",
                    f"闪记：{context.target_skill or context.focus_area or '计划技能'}",
                ),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                knowledge_type="engineering_concept",
                question=_loc(f"What is the core idea behind {context.target_skill or 'this skill'}?", f"{context.target_skill or '这个技能'} 的核心概念是什么？"),
                context=_loc(context.context_hint or "This skill is required by your current plan stage.", context.context_hint or "这是你当前 plan stage 需要的技能。"),
                answer_mode="text",
                expected_answer=_loc("A concise explanation of the concept.", "对这个概念的简洁说明。"),
                hint_ladder=[
                    _loc("Think about what problem this technique solves.", "想一想这个技术解决了什么问题。"),
                    _loc("Consider the data flow or control flow involved.", "再想它涉及怎样的数据流或控制流。"),
                ],
                difficulty="medium",
            )
        if context.plan_stage_id:
            card.plan_links = [context.plan_stage_id]
        return card

    def _make_fallback_card(self, source_key: str, context: CardGenerationContext) -> TrainingCardCandidateSnapshot:
        """Create a truthful fallback card when the source is unknown or underspecified."""
        topic = context.focus_area or context.target_skill or "current work"
        lang = context.response_language
        def _loc(en: str, zh: str) -> str:
            return _localized_text(en, zh, lang)

        if context.card_type == "flash":
            return TrainingCardCandidateSnapshot(
                card_type="flash",
                title=_loc(f"Flash: {topic}", f"闪记：{topic}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                knowledge_type="engineering_concept",
                question=_loc(f"What is the smallest truthful explanation of {topic}?", f"{topic} 的最小真实解释是什么？"),
                context=_loc(context.context_hint or f"Fallback card generated from {source_key}.", context.context_hint or f"来自 {source_key} 的回退卡片。"),
                answer_mode="text",
                expected_answer=_loc(f"A concise explanation of {topic} and the boundary it sits within.", f"对 {topic} 的简洁说明，以及它所处的边界。"),
                hint_ladder=[
                    _loc("Name the core idea first.", "先说核心概念。"),
                    _loc("Add one concrete example or boundary condition.", "再举一个具体例子或边界条件。"),
                ],
                common_mistakes=[_loc("Jumping straight to implementation details without defining the concept.", "还没定义概念就直接讲实现细节。")],
                feedback={
                    "correct": _loc("Good. You kept the explanation grounded.", "很好，你把解释控制在了真实边界内。"),
                    "incorrect": _loc("Return to the smallest truthful explanation and name the boundary.", "回到最小真实解释，并说清楚边界。"),
                },
                difficulty=context.difficulty,
            )
        return self._build_practice_from_defaults(
            context,
            title=_loc(f"Practice: {topic}", f"练习：{topic}"),
            scenario=_loc(context.context_hint or f"Fallback card generated from {source_key}.", context.context_hint or f"来自 {source_key} 的回退卡片。"),
            language=lang,
            difficulty=context.difficulty,
        )

    def _generate_from_conversation_gap(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = context.card_type or "practice"
        if allow_llm and self._has_usable_llm_provider() and (
            llm_card := self._try_llm_generation(context, "conversation_gap", card_type)
        ) is not None:
            return llm_card
        if guided_pack := _match_guided_scenario_pack(context, source="conversation_gap"):
            return _make_guided_scenario_pack_card(
                guided_pack, context, card_type, context.response_language or "en-US",
            )
        if card_type == "flash":
            return self._make_fallback_card("conversation_gap", context)
        lang = context.response_language
        return self._build_practice_from_defaults(
            context,
            title=_localized_text(
                f"Practice: {context.focus_area or context.target_skill or 'unspecified area'}",
                f"练习：{context.focus_area or context.target_skill or '未指定领域'}",
                lang,
            ),
            scenario=_localized_text(
                context.context_hint or "Address a knowledge gap identified during coaching.",
                context.context_hint or "围绕教练发现的知识缺口做一次聚焦练习。",
                lang,
            ),
            language=lang,
        )

    def _generate_from_resource_knowledge(
        self, context: CardGenerationContext, *, allow_llm: bool = True,
    ) -> TrainingCardCandidateSnapshot:
        card_type = context.card_type or "flash"
        usable_provider = allow_llm and self._has_usable_llm_provider()
        if guided_pack := _match_guided_scenario_pack(
            context, source="resource_knowledge", allow_resource_content=usable_provider,
        ):
            return _make_guided_scenario_pack_card(
                guided_pack, context, card_type, context.response_language or "en-US",
            )
        trust_state = _derive_resource_trust_state(context)
        reliability_note = _resource_reliability_note(context, context.response_language)
        if usable_provider and (llm_card := self._try_llm_generation(context, "resource_knowledge", card_type)) is not None:
            llm_card.trust_state = cast(TrainingCardTrustState, trust_state)
            if reliability_note:
                llm_card.why_now = f"{llm_card.why_now} {reliability_note}".strip() if llm_card.why_now else reliability_note
            return llm_card

        if card_type == "flash":
            lang = context.response_language
            def _loc(en: str, zh: str) -> str:
                return _localized_text(en, zh, lang)

            untrusted = trust_state in {"untrusted", "stale"}
            question = (
                _loc(f"Why can't the coach safely turn {context.focus_area or 'this topic'} into a grounded flash card yet?", f"为什么 coach 现在还不能把 {context.focus_area or '这个主题'} 安全地做成 grounded flash card？")
                if context.resource_missing
                else _loc(f"What key concept from the resource relates to {context.focus_area or 'this topic'}?", f"资料里与 {context.focus_area or '这个主题'} 相关的关键概念是什么？")
            )
            card = TrainingCardCandidateSnapshot(
                card_type="flash",
                title=_loc(f"Flash: {context.focus_area or context.target_skill or 'resource concept'}", f"闪记：{context.focus_area or context.target_skill or '资料概念'}"),
                focus_area=context.focus_area or context.target_skill,
                target_skill=context.target_skill,
                knowledge_type="engineering_concept",
                question=question,
                context=_loc(context.context_hint or "Extracted from an indexed learning resource.", context.context_hint or "从已索引的学习资料中提取。"),
                answer_mode="text",
                expected_answer=(
                    _loc("State the trust or content problem first, then name what evidence is still missing.", "先说明资料可信度或内容问题，再说还缺什么证据。")
                    if untrusted
                    else _loc("The core concept explained in the resource.", "资料里解释的核心概念。")
                ),
                hint_ladder=(
                    [_loc("Check whether the resource was actually indexed successfully.", "先确认资料是不是已经成功索引。"), _loc("Name the missing proof before trying to memorize content from it.", "先说清楚缺的证据，再去记内容。")]
                    if untrusted
                    else [_loc("Review the resource section on this topic.", "先看资料里这个主题对应的部分。"), _loc("Identify the key definition or pattern.", "找出关键定义或模式。")]
                ),
                common_mistakes=[_loc("Confusing the concept with a related but different idea.", "把这个概念和相近但不同的概念混在一起。")],
                feedback=(
                    {"correct": _loc("Good catch. You noticed the coach still lacks a trustworthy source to teach from.", "发现得好。你注意到 coach 现在还没有足够可信的资料可教。"), "incorrect": _loc("Do not memorize from this yet. Resolve the resource trust or content gap first.", "现在先别记这个。先把资料可信度或内容缺口处理掉。")}
                    if untrusted
                    else {"correct": _loc("Well done! You've grasped the resource content.", "做得好，你已经抓住资料内容了。"), "incorrect": _loc("Review the resource again and focus on the key definition.", "再回去看一遍资料，重点放在关键定义上。")}
                ),
                difficulty="medium",
            )
        else:
            card = self._make_fallback_card("resource_knowledge", context)
        card.trust_state = cast(TrainingCardTrustState, trust_state)
        if reliability_note:
            card.why_now = f"{card.why_now} {reliability_note}".strip() if card.why_now else reliability_note
        return card
