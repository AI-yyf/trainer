"""Task scaffolding helpers (§五十二: extracted from provider_service.py).

Only the argument shapes a read-only practice verification needs. The local
coaching scaffold that used to live here — canned anchor, diagnosis, teaching
note and close composed after a failed or empty turn — is gone: a failed turn
reports the failure and its next step, and nothing pretends to teach.
"""

from __future__ import annotations

from typing import Any


def _practice_verification_arguments(
    *,
    current_file: dict[str, object],
    coach_context: dict[str, Any] | None,
) -> dict[str, Any]:
    criteria: list[str] = []
    expected_symbols: list[str] = []

    def add_text(value: Any) -> None:
        text = str(value or "").strip()
        if text and text not in criteria:
            criteria.append(text)

    def add_list(value: Any) -> None:
        if not isinstance(value, list):
            return
        for item in value:
            add_text(item)

    def add_symbol(value: Any) -> None:
        text = str(value or "").strip()
        if text and text not in expected_symbols:
            expected_symbols.append(text)

    def add_symbol_list(value: Any) -> None:
        if not isinstance(value, list):
            return
        for item in value:
            add_symbol(item)

    def collect_from_record(record: Any) -> None:
        if not isinstance(record, dict):
            return
        add_list(record.get("acceptance_criteria") or record.get("acceptanceCriteria"))
        add_list(record.get("learner_deliverables") or record.get("learnerDeliverables"))
        add_list(record.get("verification_steps") or record.get("verificationSteps"))
        add_list(record.get("self_check") or record.get("selfCheck"))
        add_list(record.get("constraints"))
        for key in (
            "success_signal",
            "successSignal",
            "deliverable",
            "problem_statement",
            "problemStatement",
            "suggested_workspace_action",
            "suggestedWorkspaceAction",
        ):
            add_text(record.get(key))
        add_symbol_list(record.get("expected_symbols") or record.get("expectedSymbols"))
        add_symbol_list(record.get("api_hints") or record.get("apiHints"))

    collect_from_record(current_file)
    if isinstance(coach_context, dict):
        collect_from_record(coach_context.get("exercise_prompt"))
        collect_from_record(coach_context)
        routing = coach_context.get("active_training_card_routing") or coach_context.get("activeTrainingCardRouting")
        if isinstance(routing, dict):
            collect_from_record(routing.get("selected_card") or routing.get("selectedCard"))
        memory = coach_context.get("memory")
        if isinstance(memory, dict):
            routing = memory.get("active_training_card_routing") or memory.get("activeTrainingCardRouting")
            if isinstance(routing, dict):
                collect_from_record(routing.get("selected_card") or routing.get("selectedCard"))
            ledger = memory.get("training_event_ledger") or memory.get("trainingEventLedger")
            if isinstance(ledger, list):
                for item in ledger[-4:]:
                    collect_from_record(item)

    return {
        "acceptance_criteria": criteria[:12],
        "expected_symbols": expected_symbols[:12],
        "max_evidence": 8,
    }


def _learner_file_name(file_path: str | None) -> str | None:
    """The file as the learner names it, never the absolute path the host sends."""
    if not file_path:
        return None
    name = file_path.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1].strip()
    return name or None
