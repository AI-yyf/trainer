"""DrillsAndLabsCoordinator part 2/3: submit_flashcard_answer."""

from __future__ import annotations

import re
from typing import Any

from fastapi import HTTPException

from ....core.event_ledger import EVENT_PRACTICE_SUBMISSION_RECORDED
from ....core.models import (
    FlashcardAttempt,
)
from .assistance import is_independent_mastery_eligible, normalize_assistance_level
from .card_lifecycle import _normalize_dependency_key, _record_persisted_card_activity
from .drills_and_labs_core import DrillsAndLabsCoordinatorCore
from .drills_and_labs_flash_layer_prompts import (
    _ANSWER_MODE_ALIASES,
    _CJK_TEXT_CORRECT_THRESHOLD,
    _cjk_answer_similarity,
    _contains_cjk_answer_text,
    _text_answer_conflicts,
)


class DrillsAndLabsCoordinatorSubmitFlashcardAnswer(DrillsAndLabsCoordinatorCore):

    def submit_flashcard_answer(
        self,
        workspace_id: str,
        card_id: str,
        learner_answer: str = "",
        selected_option_index: int | None = None,
        selected_option_indices: list[int] | None = None,
        fill_blank_answers: dict[str, str] | None = None,
        sort_order: list[int] | None = None,
        assistance_level: str | None = None,
    ) -> FlashcardAttempt:
        structured = self._memory._structured_for(workspace_id)
        if structured._dependency_mastery and structured._flash_deck is None:
            structured._flash_deck = self._build_flash_deck_snapshot(structured)
        card = self._memory.get_card(workspace_id, card_id)
        if card is None:
            raise HTTPException(status_code=404, detail="Flashcard not found. Refresh Training to load the current cards.")
        if card.status == "archived" or card.review_state in {"dismissed", "rejected", "deferred"}:
            raise HTTPException(status_code=409, detail="Select an available card from your library.")
        if card.review_state == "pending":
            card = card.model_copy(
                update={"review_state": "saved", "updated_at": self._memory._now().isoformat()}
            )
            structured._training_cards[card.card_id] = card
        if card.review_state == "saved" and self._memory.live_selected_training_card_id(workspace_id) != card_id:
            from ....core.models import ActiveCardSelectionResult

            if card.status in {"reviewed", "fed_back"}:
                structured._active_training_card_routing = ActiveCardSelectionResult(
                    selected_card=card,
                    selected_card_id=card.card_id,
                )
            else:
                selected = self._memory.persist_active_card_selection(
                    workspace_id,
                    ActiveCardSelectionResult(selected_card=card, selected_card_id=card.card_id),
                )
                card = selected.selected_card or self._memory.get_card(workspace_id, card_id) or card

        answer_text = learner_answer.strip()
        selected_indices = sorted(
            {int(index) for index in (selected_option_indices or []) if isinstance(index, int) and index >= 0}
        )
        if selected_option_index is not None and selected_option_index >= 0 and selected_option_index not in selected_indices:
            selected_indices.append(selected_option_index)
            selected_indices.sort()
        submitted_blanks = {
            str(key): str(value).strip()
            for key, value in (fill_blank_answers or {}).items()
            if str(value).strip()
        }
        submitted_sort_order = [int(index) for index in (sort_order or []) if isinstance(index, int) and index >= 0]

        answer_mode = _ANSWER_MODE_ALIASES.get(
            str(card.answer_mode or "text").strip().lower(),
            str(card.answer_mode or "text").strip().lower(),
        )
        expected_indices = sorted(
            {int(index) for index in (card.correct_option_indices or []) if isinstance(index, int) and index >= 0}
        )
        if not expected_indices and card.correct_option_index is not None:
            expected_indices = [card.correct_option_index]
        expected_blanks = {
            str(key): str(value).strip()
            for key, value in (card.fill_blank_answers or {}).items()
            if str(value).strip()
        }
        expected_sort_order = [int(index) for index in (card.correct_sort_order or []) if isinstance(index, int) and index >= 0]

        score = 0.0
        mismatches: list[str] = []
        correct = False
        keyword_fallback = False
        conflicts = False
        if answer_mode in {"single_choice", "true_false"} and not selected_indices and answer_text and card.options:
            letter = answer_text.rstrip(".)：:").strip().upper()
            if len(letter) == 1 and "A" <= letter <= "Z":
                letter_idx = ord(letter) - ord("A")
                if 0 <= letter_idx < len(card.options):
                    selected_indices = [letter_idx]
            if not selected_indices:
                norm_ans = re.sub(r"\s+", " ", answer_text.lower())
                for opt_idx, opt in enumerate(card.options):
                    if re.sub(r"\s+", " ", opt.strip().lower()) == norm_ans:
                        selected_indices = [opt_idx]
                        break
        if answer_mode in {"single_choice", "true_false"}:
            correct = bool(expected_indices and selected_indices == expected_indices)
            score = 1.0 if correct else 0.0
            if not correct:
                mismatches.append("selected_option")
        elif answer_mode == "multiple_choice":
            expected_set, selected_set = set(expected_indices), set(selected_indices)
            if expected_set:
                score = len(expected_set & selected_set) / len(expected_set)
            correct = bool(expected_set and selected_set == expected_set)
            if selected_set - expected_set:
                mismatches.append("extra_options")
            if expected_set - selected_set:
                mismatches.append("missing_options")
        elif answer_mode == "sorting":
            if expected_sort_order:
                matched = sum(
                    expected == actual
                    for expected, actual in zip(expected_sort_order, submitted_sort_order, strict=False)
                )
                score = matched / len(expected_sort_order)
            correct = bool(expected_sort_order and submitted_sort_order == expected_sort_order)
            if not correct:
                mismatches.append("sort_order")
        elif answer_mode == "fill_blank" and expected_blanks:
            ordered_keys = sorted(
                expected_blanks,
                key=lambda v: (0, int(v), "") if (v.isascii() and v.isdigit()) else (1, 0, v),
            )
            expected_keys = set(ordered_keys)
            submitted_keys = set(submitted_blanks)
            zero_based_keys = {str(i) for i in range(len(ordered_keys))}
            one_based_keys = {str(i + 1) for i in range(len(ordered_keys))}
            direct_hit = bool(submitted_keys & expected_keys)
            use_one_based_fallback = bool(
                submitted_keys
                and (
                    (expected_keys == zero_based_keys and submitted_keys <= one_based_keys and "0" not in submitted_keys and str(len(ordered_keys)) in submitted_keys)
                    or (not direct_hit and submitted_keys <= one_based_keys)
                )
            )
            use_zero_based_fallback = bool(
                not use_one_based_fallback
                and submitted_keys
                and (
                    (expected_keys == one_based_keys and submitted_keys <= zero_based_keys and "0" in submitted_keys)
                    or (not direct_hit and submitted_keys <= zero_based_keys)
                )
            )
            matched = 0
            for pos, key in enumerate(ordered_keys):
                expected_val = re.sub(r"\s+", " ", expected_blanks[key].lower()).strip("`\"'")
                actual_raw = (
                    submitted_blanks.get(str(pos + 1))
                    if use_one_based_fallback
                    else submitted_blanks.get(str(pos))
                    if use_zero_based_fallback
                    else submitted_blanks.get(key)
                )
                actual_val = re.sub(r"\s+", " ", str(actual_raw or "").lower()).strip("`\"'")
                if actual_val and actual_val == expected_val:
                    matched += 1
            score = matched / len(ordered_keys) if ordered_keys else 0.0
            correct = bool(ordered_keys and matched == len(ordered_keys))
            if not correct:
                mismatches.append("fill_blank")
        elif card.expected_answer:
            expected = re.sub(r"\s+", " ", card.expected_answer.strip().lower())
            answer = re.sub(r"\s+", " ", answer_text.lower())
            stripped_expected = expected.strip("`\"'.,。；;!?！？ ")
            stripped_answer = answer.strip("`\"'.,。；;!?！？ ")
            exact = bool(
                (answer and answer == expected)
                or (stripped_answer and stripped_answer == stripped_expected)
            )
            answer_in_expected = False
            if answer and answer in expected:
                if _contains_cjk_answer_text(expected):
                    ans_cjk = sum(1 for ch in answer if "\u4e00" <= ch <= "\u9fff")
                    exp_cjk = sum(1 for ch in expected if "\u4e00" <= ch <= "\u9fff")
                    answer_in_expected = ans_cjk >= max(2, int(exp_cjk * 0.45))
                else:
                    min_sub_len = min(len(expected), max(4, int(len(expected) * 0.45)))
                    answer_in_expected = len(answer) >= min_sub_len
            expected_in_answer = bool(expected and len(expected) >= 2 and expected in answer)
            containment = bool(answer_in_expected or expected_in_answer)
            stop_words = {"a", "an", "and", "are", "for", "in", "is", "of", "on", "or", "the", "to", "use", "with"}
            short_domain_terms = {"db", "io", "os", "gc", "id", "kv", "ui", "ml", "ai", "lr", "df"}
            expected_tokens = {
                token for token in re.split(r"[^a-z0-9]+", expected) if (len(token) > 2 or token in short_domain_terms) and token not in stop_words
            }
            answer_tokens = {
                token for token in re.split(r"[^a-z0-9]+", answer) if (len(token) > 2 or token in short_domain_terms) and token not in stop_words
            }
            overlap = len(expected_tokens & answer_tokens)
            overlap_threshold = max(1, min(3, len(expected_tokens)), (len(expected_tokens) + 1) // 2) if expected_tokens else 1
            conflicts = _text_answer_conflicts(expected, answer, expected_tokens, answer_tokens)
            correct = bool(
                exact
                or (
                    not conflicts
                    and (containment or (expected_tokens and overlap >= overlap_threshold))
                )
            )
            score = 1.0 if correct else 0.0
            if not correct and (_contains_cjk_answer_text(expected) or _contains_cjk_answer_text(answer)):
                coefficient = _cjk_answer_similarity(expected, answer)
                if coefficient >= _CJK_TEXT_CORRECT_THRESHOLD and not conflicts:
                    correct = True
                    score = coefficient
            if not correct:
                mismatches.append("text_answer")
        else:
            correct = False
            mismatches.append("missing_answer_key")

        if card.status in {"candidate", "needs_primer", "blocked", "skipped"}:
            self._memory.transition_card_status(
                workspace_id,
                card.card_id,
                "active",
                reason="Flashcard answer attempt started.",
            )
            card = self._memory.get_card(workspace_id, card.card_id) or card
        if card.status == "active":
            self._memory.transition_card_status(
                workspace_id,
                card.card_id,
                "answered" if correct else "needs_primer",
                reason=(
                    "Flashcard answer submitted."
                    if correct
                    else "Flashcard answer was incorrect; keep the card for retry and reinforcement."
                ),
            )
            card = self._memory.get_card(workspace_id, card.card_id) or card

        detail = (
            "Flashcard answer matches the answer key."
            if correct
            else "Flashcard answer needs another pass against the answer key."
        )
        feedback: dict[str, Any] = {
            "kind": "flashcard_answer",
            "answer_mode": answer_mode,
            "correct": correct,
            "score": round(score, 3),
            "detail": detail,
            "retry_required": not correct,
            "recall_credited": not keyword_fallback,
            "mismatches": mismatches,
            "expected_option_indices": [] if not correct else expected_indices,
            "selected_option_indices": selected_indices,
            "expected_sort_order": [] if not correct else expected_sort_order,
            "submitted_sort_order": submitted_sort_order,
            "expected_fill_blank_answers": {} if not correct else expected_blanks,
            "submitted_fill_blank_answers": submitted_blanks,
        }
        updated_card = card.model_copy(
            update={
                "last_feedback": feedback,
                "learner_answer": learner_answer,
                "learner_selected_option_indices": selected_indices,
                "learner_fill_blank_answers": submitted_blanks,
                "learner_sort_order": submitted_sort_order,
                "updated_at": self._memory._now().isoformat(),
            }
        )
        structured._training_cards[card.card_id] = updated_card
        routing = structured._active_training_card_routing
        if routing is not None and routing.selected_card_id == card.card_id:
            structured._active_training_card_routing = routing.model_copy(
                update={"selected_card": updated_card, "selected_card_id": updated_card.card_id}
            )
        card = updated_card

        effective_assistance = normalize_assistance_level(
            assistance_level if assistance_level is not None else "independent"
        )
        independent_eligible = is_independent_mastery_eligible(effective_assistance)
        credited_correct = correct and not keyword_fallback
        independent_pass = credited_correct and independent_eligible
        if card.focus_area and not keyword_fallback:
            if not credited_correct:
                structured.update_mastery(
                    card.focus_area,
                    delta=-0.02,
                    confidence=0.55,
                    review_after_days=1,
                )
                structured.record_weakness(
                    card.focus_area or card.target_skill or card.title,
                    f"Flashcard recall miss: {(card.question or card.problem_statement or card.title)[:120]}",
                    severity=1,
                    review_after_days=1,
                    context=card.card_id,
                )
            elif independent_pass:
                structured.update_mastery(
                    card.focus_area,
                    delta=0.08,
                    confidence=0.72,
                    review_after_days=2,
                )

        if card.dependency_key:
            dependency_key = _normalize_dependency_key(card.dependency_key)
            current = structured._dependency_mastery.get(dependency_key) or {}
            current_stage = str(current.get("mastery_stage") or "understood")
            dep_norm = dependency_key.replace("-", "")
            ans_compact = answer_text.lower().replace(" ", "")
            substantive_dep_pass = (
                independent_pass
                or (
                    independent_eligible
                    and not conflicts
                    and dep_norm in ans_compact
                    and len(answer_text.split()) >= 5
                    and bool(card.target_skill and card.target_skill.lower() in answer_text.lower())
                )
                if answer_mode == "text" and card.answer_mode == "text"
                else independent_pass
            )
            next_stage = self._preserve_highest_mastery_stage(current_stage, "recalled") if substantive_dep_pass else current_stage
            if substantive_dep_pass:
                structured.upsert_dependency_mastery(
                    dependency_key,
                    dependency_name=str(current.get("dependency_name") or dependency_key),
                    apis=list(current.get("apis") or []),
                    use_cases=list(current.get("use_cases") or []),
                    scenarios=list(current.get("scenarios") or []),
                    weakest_points=list(current.get("weakest_points") or []),
                    evidence=list(current.get("evidence") or []),
                    mastery_stage=next_stage,
                    mastery_stage_progress=self._ensure_stage_progress(
                        list(current.get("mastery_stage_progress") or []),
                        next_stage,
                    ),
                )
            else:
                structured.update_workspace(latest_flashcard_recovery_mode="flashcards")

        attempt = FlashcardAttempt(
            card_id=card.card_id,
            correct=correct,
            score=round(score, 3),
            detail=detail,
            learner_answer=learner_answer,
            selected_option_index=selected_option_index,
            selectedOptionIndices=selected_indices,
            fillBlankAnswers=submitted_blanks,
            sortOrder=submitted_sort_order,
            answer_mode=answer_mode,
            feedback=feedback,
            keyword_fallback=keyword_fallback,
            dependency_key=card.dependency_key,
            dependency_layer=card.dependency_layer,
            question_style=card.question_style,
            knowledge_type=card.knowledge_type,
            dependency_mastery=self._dependency_mastery_snapshots(structured),
        )
        structured._recent_flash_attempts.insert(0, attempt)
        structured._recent_flash_attempts = structured._recent_flash_attempts[:16]
        self._memory._persist_structured(workspace_id)
        _record_persisted_card_activity(
            self._memory,
            workspace_id,
            card,
            EVENT_PRACTICE_SUBMISSION_RECORDED,
            attempt.recorded_at,
        )
        return attempt
