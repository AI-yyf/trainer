"""Training-acceptance evidence checks and evaluation context notes."""
from __future__ import annotations

import ast
from typing import Any

from ...core.models import EvaluationCheck
from ...core.workspace_live_identity import live_training_card_title
from .acceptance_evidence import (
    _PYTHON_EVIDENCE_EXPRESSIONS,
    _PYTHON_LANGUAGE_IDS,
    _code_evidence_text,
    _dedupe_non_empty,
    _requires_code_evidence,
)
from .artifact_signals import (
    _NO_CODE_SIGNAL,
    _artifact_requirement,
    _artifact_requirements,
    _artifact_targets,
    _artifact_term_kind,
    _criterion_is_explanation_only,
    _criterion_requires_explicit_evidence,
    _defer_if_unsignalled,
    _is_artifact_term,
    _python_definitions,
)
from .criterion_result import (
    _FILE_VERIFICATION_VERB,
    _criterion_file_references,
    _criterion_result,
    _expected_symbol_result,
    _looks_like_file_reference,
)


class EvaluatorTrainingAcceptanceMixin:
    """Derives training-acceptance checks and leftover context notes."""

    def _evaluation_context_notes(
        self,
        *,
        source: str | None,
        file_path: str | None,
        language_id: str | None,
        training_card_title: str | None,
        leftover_plan: Any | None = None,
        leftover_runtime: dict[str, Any] | None = None,
        leftover_task_title: str = "",
    ) -> list[str]:
        notes: list[str] = []
        if source == "training":
            notes.append("Source: training practice verification.")
        elif source:
            notes.append(f"Source: {source}.")
        leftover_runtime = leftover_runtime if isinstance(leftover_runtime, dict) else {}
        live_title = live_training_card_title(
            plan=leftover_plan,
            runtime=leftover_runtime,
            existing=leftover_runtime,
            task_title=leftover_task_title,
            card_title=str(training_card_title or "").strip(),
        )
        if live_title:
            notes.append(f"Training card: {live_title}.")
        if file_path:
            language_suffix = f" ({language_id})" if language_id else ""
            notes.append(f"Current file: {file_path}{language_suffix}.")
        elif language_id:
            notes.append(f"Language: {language_id}.")
        return notes

    def _training_acceptance_check(
        self,
        *,
        source: str | None,
        code: str,
        language_id: str | None,
        acceptance_criteria: list[str],
        learner_deliverables: list[str],
        expected_symbols: list[str],
        execution_passed: bool = False,
        script_stdout: str | None = None,
    ) -> EvaluationCheck | None:
        if source != "training":
            return None

        # Explanations, screenshots and reflections are collected by the return
        # flow. They must not become impossible source-code presence checks.
        criteria = _dedupe_non_empty(acceptance_criteria or learner_deliverables)
        all_symbols = _dedupe_non_empty(expected_symbols)
        if not criteria and not all_symbols:
            # No card contract was supplied at all: keep the historical warning,
            # not a hard failure, so generic current-file inspection still works.
            return EvaluationCheck(
                id="training-acceptance",
                label="training-acceptance",
                status="warning",
                detail=(
                    "No training acceptance criteria were supplied with this current-file "
                    "verification, so Trainer cannot mark the practice card as passed."
                ),
            )
        file_references = [item for item in all_symbols if _looks_like_file_reference(item)]
        artifact_symbols = [item for item in all_symbols if _is_artifact_term(item)]
        symbols = [
            item
            for item in all_symbols
            if item not in file_references and not _is_artifact_term(item)
        ]
        if not criteria and not symbols and not artifact_symbols:
            # A contract existed, but only as file targets: a file verification
            # cannot pass on the target file alone.
            return EvaluationCheck(
                id="training-acceptance",
                label="training-acceptance",
                status="failed",
                detail=(
                    "This card has no concrete code criterion or code symbol; a file "
                    "verification cannot pass on the target file alone. Use reflection "
                    "or manual verification for an explanation-only card."
                ),
            )

        requires_code_evidence = _requires_code_evidence(language_id)
        evidence = _code_evidence_text(code, language_id) if requires_code_evidence else code
        literal_evidence = (
            _code_evidence_text(code, language_id, mask_strings=False)
            if requires_code_evidence
            else code
        )
        implicit_protocols: set[str] = set()
        python_expressions: set[str] = set()
        is_python = str(language_id or "").lower() in _PYTHON_LANGUAGE_IDS
        defined: set[str] = set()
        annotated: set[str] = set()
        # None outside Python: a docstring or annotation cannot be checked
        # there, so it must never become a permanent miss.
        documented: set[str] | None = None
        if is_python:
            try:
                syntax = ast.parse(code)
            except SyntaxError:
                syntax = None
            defined, parsed_documented, parsed_annotated = _python_definitions(syntax)
            documented = parsed_documented
            annotated = parsed_annotated
            if syntax is not None:
                python_expressions = {
                    ast.dump(node, include_attributes=False)
                    for node in ast.walk(syntax)
                    if isinstance(node, _PYTHON_EVIDENCE_EXPRESSIONS)
                    and not isinstance(getattr(node, "ctx", None), ast.Store)
                }
            if syntax is not None and any(
                isinstance(node, ast.Subscript) and isinstance(node.ctx, ast.Store)
                for node in ast.walk(syntax)
            ):
                implicit_protocols.add("__setitem__")
        criteria_results: list[dict[str, Any]] = [
            _criterion_result(
                item,
                evidence,
                requires_code_evidence=requires_code_evidence,
                expected_symbols=symbols,
                execution_passed=execution_passed,
                implicit_protocols=implicit_protocols,
                python_expressions=python_expressions,
                script_stdout=script_stdout,
                raw_code=literal_evidence,
                defer_without_signals=(
                    _criterion_is_explanation_only(item)
                    and not _criterion_requires_explicit_evidence(item)
                ),
            )
            for item in criteria
        ]
        # An artifact requirement is structural: a docstring or type hints are
        # met by the real thing on the definition the criterion names (or by
        # any definition when it names none), never by the word appearing in
        # the file. Comments and out-of-file documentation cannot be verified
        # from this file at all, so they defer instead of blocking forever.
        artifact_kinds = _artifact_requirements(documented or set(), annotated)
        for result in criteria_results:
            criterion_text = str(result["text"])
            requirement = _artifact_requirement(criterion_text, artifact_kinds)
            if requirement is None:
                continue
            if documented is None or requirement.satisfied is None:
                _defer_if_unsignalled(result)
                continue
            targets = _artifact_targets(criterion_text, defined)
            label = f"{requirement.label} " + (", ".join(targets) if targets else "a definition")
            satisfied = bool(requirement.satisfied(targets, defined))
            if result["missing_signals"] == [_NO_CODE_SIGNAL]:
                result["missing_signals"] = []
            if satisfied:
                result["matched_signals"] = [*result["matched_signals"], label]
                if not result["missing_signals"]:
                    result["status"] = "matched"
            else:
                result["missing_signals"] = [*result["missing_signals"], label]
                result["status"] = "missing"
        symbol_results = [
            _expected_symbol_result(
                item,
                evidence,
                requires_code_evidence=requires_code_evidence,
                python_expressions=python_expressions,
                raw_code=literal_evidence,
            )
            for item in symbols
        ]
        # Cards also list the artifact among their expected symbols
        # ("docstring", "comment", "type hints").
        for item in artifact_symbols:
            requirement = _artifact_term_kind(item, artifact_kinds)
            if requirement is None:
                continue
            targets = sorted(
                {
                    target
                    for criterion in criteria
                    if requirement.mention.search(criterion)
                    for target in _artifact_targets(criterion, defined)
                }
            )
            label = f"{requirement.label} " + (", ".join(targets) if targets else "a definition")
            if documented is None or requirement.satisfied is None:
                artifact_result: dict[str, Any] = {
                    "text": item,
                    "status": "deferred",
                    "matched_signals": [],
                    "missing_signals": [],
                }
            elif requirement.satisfied(targets, defined):
                artifact_result = {
                    "text": item,
                    "status": "matched",
                    "matched_signals": [label],
                    "missing_signals": [],
                }
            else:
                artifact_result = {
                    "text": item,
                    "status": "missing",
                    "matched_signals": [],
                    "missing_signals": [label],
                }
            symbol_results.append(artifact_result)
        # A criterion such as "verify the result via `queue_lock.py`" names a
        # file target, not a missing code symbol. When that target is the
        # current verified file, the criterion is satisfied. Implementation
        # verbs stay strict so an untouched file cannot pass that way.
        verified_file_references = {item.lower() for item in file_references}
        for result in criteria_results:
            if result["status"] != "missing" or result["matched_signals"]:
                continue
            criterion_text = str(result["text"])
            criterion_files = _criterion_file_references(criterion_text)
            if (
                criterion_files
                and _FILE_VERIFICATION_VERB.search(criterion_text)
                and all(item.lower() in verified_file_references for item in criterion_files)
            ):
                result["status"] = "matched"
                result["matched_signals"] = ["current file target"]
                result["missing_signals"] = []
        deferred_results = [
            item for item in [*criteria_results, *symbol_results] if item["status"] == "deferred"
        ]
        missing_results = [
            item
            for item in [*criteria_results, *symbol_results]
            if item["status"] not in {"matched", "deferred"}
        ]
        total_signals = len(criteria_results) + len(symbol_results)
        matched_signals = total_signals - len(missing_results) - len(deferred_results)
        no_concrete_code_evidence = total_signals > 0 and matched_signals == 0
        detail_lines = [
            f"Acceptance progress: {matched_signals}/{total_signals} acceptance signals matched.",
            f"Acceptance criteria supplied: {len(criteria)}.",
            f"Expected symbols supplied: {len(symbols) + len(artifact_symbols)}.",
            *[
                f"Matched: {item['text']} ({', '.join(item['matched_signals'])})"
                for item in [*criteria_results, *symbol_results]
                if item["status"] == "matched"
            ],
            *[
                f"Missing: {item['text']} ({', '.join(item['missing_signals'])})"
                for item in missing_results
            ],
            *[
                f"Deferred to reflection: {item['text']}"
                for item in deferred_results
            ],
            *(
                [f"File targets verified as the current file: {', '.join(file_references)}"]
                if file_references else []
            ),
            *(
                ["No concrete code signal matched; deferred explanation alone cannot verify a file."]
                if no_concrete_code_evidence else []
            ),
        ]

        return EvaluationCheck(
            id="training-acceptance",
            label="training-acceptance",
            status="passed" if not missing_results and not no_concrete_code_evidence else "failed",
            detail="\n".join(detail_lines),
        )
