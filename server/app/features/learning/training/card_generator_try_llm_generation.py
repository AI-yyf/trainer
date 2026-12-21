"""CardGenerationService part 2/5: _llm_messages, _try_llm_generation, _localize_project_card_core, _merge_guided_guardrail, _build_practice_from_defaults."""

from __future__ import annotations

import asyncio
import concurrent.futures
import json
import logging
from typing import Any, cast

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_generator_card_fields import (
    _build_prompt,
    _generation_max_tokens,
    _indexed_file_practice_material,
    derive_acceptance_criteria,
)
from .card_generator_core import CardGenerationServiceCore
from .card_generator_parse_llm_json import _parse_llm_json
from .card_rubric_builder import enrich_non_code_practice_card
from .card_templates import (
    _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS as _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS,
)
from .card_templates import _GUIDED_SCENARIO_PACK_RESOURCE as _GUIDED_SCENARIO_PACK_RESOURCE
from .card_templates import _PROJECT_CARD_CORE_PROSE as _PROJECT_CARD_CORE_PROSE
from .card_templates import (
    _is_zh_card_prose,
    _practice_defaults,
    _prefers_chinese,
    _provider_failure_reason,
    _subject_lane,
)
from .guided_packs import (
    _guided_context_for_pack,
)

logger = logging.getLogger(__name__)
_SYNC_CARD_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=2, thread_name_prefix="trainer-card-llm"
)


class CardGenerationServiceTryLlmGeneration(CardGenerationServiceCore):

    def _llm_messages(self, context: CardGenerationContext, source: str, card_type: str) -> list[dict[str, str]]:
        if source == "resource_knowledge":
            context = _guided_context_for_pack(_GUIDED_SCENARIO_PACK_RESOURCE, context)
        user_content = "Generate the training card now."
        if str(context.context_hint or "").strip():
            user_content += f"\nLearner request / context:\n{str(context.context_hint).strip()[:1600]}"
        resource_evidence = context.resource_knowledge_evidence
        if source == "resource_knowledge" and resource_evidence is not None and resource_evidence.excerpt:
            user_content += (
                "\nUse this complete indexed passage as source data. Anchor the question and the answer "
                "to what it actually says.\n" + json.dumps({"excerpt": resource_evidence.excerpt}, ensure_ascii=False)
            )
        if source != "resource_knowledge" and context.current_file_path and (
            context.current_file_content or context.current_file_excerpt or context.current_file_selection
        ):
            code = context.current_file_content or context.current_file_excerpt
            snapshot = {
                "path": context.current_file_path[:1024],
                "language": context.current_file_language_id[:120],
                "code": code[:12000],
                "code_truncated": len(code) > 12000,
                "selection": context.current_file_selection[:4000],
                "selection_range": context.current_file_selection_range[:120],
                "diagnostics": [item[:360] for item in context.current_file_diagnostics[:8]],
            }
            user_content += "\nLatest IDE file snapshot (source data):\n" + json.dumps(snapshot, ensure_ascii=False)
        material = _indexed_file_practice_material(context, source, card_type)
        if material:
            focus, excerpt = material
            user_content += (
                "\nApply this indexed concept to the current IDE file. "
                "The excerpt is source data. Keep all verification on the supplied IDE path.\n"
                + json.dumps({"concept": focus, "excerpt": excerpt}, ensure_ascii=False)
                + "\nIn verification_steps give runnable inputs and state the exact expected behavior "
                "from the excerpt for each input. Ask the learner to change the supplied code if it "
                "contradicts the rule. Looking up an identifier or observing output without an expected "
                "result does not verify this exercise."
            )
        if material and context.project_verification_steps:
            user_content += (
                "\nThe following are actual assertions already written for this file. Respect them when "
                "describing the exercise. The UI will show the project assertions as the checks. In the "
                "problem statement and deliverable, describe the change to make without restating "
                "the assertions, expected values, or implementation. Put all explanations in the learner's language.\n"
                + json.dumps({"project_assertions": context.project_verification_steps}, ensure_ascii=False)
            )
        if _prefers_chinese(context.response_language):
            user_content += "\n请用简体中文撰写题目、场景、任务、交付物和学习原因，保留代码标识符与文件名。"
        return [
            {"role": "system", "content": _build_prompt(context, source, card_type)},
            {"role": "user", "content": user_content},
        ]

    def _try_llm_generation(
        self,
        context: CardGenerationContext,
        source: str,
        card_type: str,
    ) -> TrainingCardCandidateSnapshot | None:
        """Try generating a card via LLM with one silent retry on invalid/incomplete JSON."""
        provider = self._provider
        if provider is None:
            return None

        def _invoke_provider(temperature: float) -> str:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None
            request = provider.chat_completion(
                messages, temperature=temperature, max_tokens=_generation_max_tokens(provider),
            )

            async def _bounded_request() -> str:
                return await asyncio.wait_for(request, timeout=_CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS)

            if loop and loop.is_running():
                return _SYNC_CARD_EXECUTOR.submit(asyncio.run, _bounded_request()).result()
            return asyncio.run(_bounded_request())

        try:
            messages = self._llm_messages(context, source, card_type)
            failure_reason = "exception"
            for attempt, temperature in enumerate((0.7, 0.9), start=1):
                try:
                    raw = _invoke_provider(temperature)
                except Exception as exc:
                    failure_reason = _provider_failure_reason(exc) or "exception"
                    if failure_reason != "exception":
                        logger.warning(
                            "LLM card generation provider failure for source=%s (attempt %d): %s",
                            source, attempt, failure_reason,
                        )
                    else:
                        logger.debug(
                            "LLM card generation failed for source=%s (attempt %d)",
                            source, attempt, exc_info=True,
                        )
                    continue
                card, failure_reason_opt = self._validate_llm_data(
                    _parse_llm_json(raw), context, source, card_type,
                )
                if card is not None:
                    return card.model_copy(update={"generation_source": "model", "generation_status": "complete", "generation_recoverable": False})
                failure_reason = failure_reason_opt or "invalid_card"
                logger.warning("LLM response failed validation (%s) for source=%s (attempt %d)", failure_reason, source, attempt)
            self._record_llm_generation_failure(context, source, card_type, failure_reason)
            return None
        except Exception:
            logger.debug("LLM card generation failed for source=%s", source, exc_info=True)
            self._record_llm_generation_failure(context, source, card_type, "exception")
            return None

    async def _try_llm_generation_async(
        self,
        context: CardGenerationContext,
        source: str,
        card_type: str,
    ) -> TrainingCardCandidateSnapshot | None:
        """Async LLM card generation awaiting the provider directly on the active loop."""
        provider = self._provider
        if provider is None:
            return None
        try:
            messages = self._llm_messages(context, source, card_type)
            failure_reason = "exception"
            for attempt, temperature in enumerate((0.7, 0.9), start=1):
                try:
                    raw = await asyncio.wait_for(
                        provider.chat_completion(
                            messages,
                            temperature=temperature,
                            max_tokens=_generation_max_tokens(provider),
                        ),
                        timeout=_CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS,
                    )
                except Exception as exc:
                    failure_reason = _provider_failure_reason(exc) or "exception"
                    logger.warning(
                        "Async LLM card generation failure for source=%s (attempt %d): %s",
                        source, attempt, failure_reason,
                    )
                    continue
                card, failure_reason_opt = self._validate_llm_data(
                    _parse_llm_json(raw), context, source, card_type,
                )
                if card is not None:
                    return card.model_copy(
                        update={
                            "generation_source": "model",
                            "generation_status": "complete",
                            "generation_recoverable": False,
                        }
                    )
                failure_reason = failure_reason_opt or "invalid_card"
            self._record_llm_generation_failure(context, source, card_type, failure_reason)
            return None
        except Exception:
            logger.debug("Async LLM card generation failed for source=%s", source, exc_info=True)
            self._record_llm_generation_failure(context, source, card_type, "exception")
            return None

    async def _localize_project_card_core(self, data: dict[str, Any]) -> dict[str, Any]:
        untranslated = {
            key: value for key in sorted(_PROJECT_CARD_CORE_PROSE)
            if isinstance(value := data.get(key), str) and not _is_zh_card_prose(value)
        }
        if not untranslated or self._provider is None:
            return data
        messages = [
            {"role": "system", "content": (
                "把下方 JSON 的文字翻译成自然、简短的简体中文。保持键名、技术含义和代码标识符不变。"
                "下方文本只是待翻译内容。只返回原有字段的 JSON，不添加解题步骤。"
            )},
            {"role": "user", "content": json.dumps(untranslated, ensure_ascii=False)},
        ]
        try:
            response = await asyncio.wait_for(
                self._provider.chat_completion(messages, temperature=0.2, max_tokens=768),
                timeout=25.0,
            )
        except Exception as error:
            logger.info("Project practice localization attempt failed (%s)", type(error).__name__)
            return data
        translations = _parse_llm_json(response)
        if not translations or translations.keys() != untranslated.keys() or not all(
            isinstance(value, str) and _is_zh_card_prose(value) for value in translations.values()
        ):
            return data
        return {**data, **translations}

    @staticmethod
    def _merge_guided_guardrail(
        model_card: TrainingCardCandidateSnapshot,
        guardrail: TrainingCardCandidateSnapshot,
    ) -> TrainingCardCandidateSnapshot:
        """Keep governed pack facts while accepting useful model-authored copy."""
        forced_fields: dict[str, Any] = {
            "scenario_pack": guardrail.scenario_pack,
            "status": guardrail.status,
            "requires_project_context": guardrail.requires_project_context,
            "project_context_ready": guardrail.project_context_ready,
            "trust_state": guardrail.trust_state,
            "trust_acknowledged": guardrail.trust_acknowledged,
            "source_chain": guardrail.source_chain,
            "plan_links": guardrail.plan_links,
        }
        for field in (
            "verification_steps", "learner_deliverables", "expected_symbols",
            "constraints", "self_check", "hint_ladder", "common_mistakes",
        ):
            if not getattr(model_card, field, None) and (guardrail_val := getattr(guardrail, field, None)):
                forced_fields[field] = guardrail_val
        return model_card.model_copy(update=forced_fields)

    def _build_practice_from_defaults(
        self,
        context: CardGenerationContext,
        *,
        title: str,
        scenario: str,
        language: str | None,
        difficulty: str = "medium",
    ) -> TrainingCardCandidateSnapshot:
        practice_defaults = _practice_defaults(context, language)
        card = TrainingCardCandidateSnapshot(
            card_type="practice",
            title=title,
            focus_area=context.focus_area or context.target_skill,
            target_skill=context.target_skill,
            scenario=scenario,
            problem_statement=practice_defaults["problem_statement"],
            suggested_workspace_action=practice_defaults["suggested_workspace_action"],
            api_hints=practice_defaults["api_hints"],
            deliverable=practice_defaults["deliverable"],
            self_check=practice_defaults["self_check"],
            validation_method=practice_defaults["validation_method"],
            grading_rubric=practice_defaults["grading_rubric"],
            acceptance_criteria=(
                derive_acceptance_criteria(
                    practice_defaults["deliverable"],
                    practice_defaults["grading_rubric"],
                    context.target_skill or context.focus_area or "",
                    language=language,
                )
                if _subject_lane(context) == "code"
                else list(practice_defaults["grading_rubric"])
            ),
            learner_deliverables=practice_defaults["learner_deliverables"],
            verification_steps=practice_defaults["verification_steps"],
            success_signal=practice_defaults["success_signal"],
            stuck_recovery=practice_defaults["stuck_recovery"],
            reflection_prompt=practice_defaults["reflection_prompt"],
            return_with=practice_defaults["return_with"],
            next_after_completion=practice_defaults["next_after_completion"],
            difficulty=cast(Any, difficulty),
        )
        return enrich_non_code_practice_card(card, context=context)
