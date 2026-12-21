"""Library excerpt, anchor comparison and rubric review tool handlers.

Split out of ``verification_and_excerpt`` so that module keeps one lane per
file: the three read-mostly tools that serve real excerpt text, compare a
submission against an anchor and run a rubric review, plus the deterministic
sentence signals that comparison reports.
"""

from __future__ import annotations

import logging
import re
from typing import Any

from ...features.library.resources.search import citation_id_for
from ...features.verify.llm_judge import StructuredLLMRubricReviewer
from ...features.verify.verifiers import LocalRubricReviewer
from .excerpt_resolution import (
    _canonical_excerpt_fallback,
    _chunk_for_anchor,
    _chunk_id_for_paragraph_anchor,
    _citation_for_anchor,
    _current_resource_version,
    _fragment_for_anchor,
    _resolve_excerpt_resource,
    _resource_display,
)
from .registry_core import ToolContext
from .rubric_support import _host_rubric_spec, _workspace_judge_provider

logger = logging.getLogger("trainer.llm.tools")


def _excerpt_sentence_list(text: str) -> list[str]:
    """Split text into sentences with CJK-aware terminators (deterministic)."""
    sentences: list[str] = []
    current: list[str] = []
    for char in str(text or "").strip():
        current.append(char)
        if char in "。！？!?…；;":
            candidate = "".join(current).strip()
            if candidate:
                sentences.append(candidate)
            current = []
    tail = "".join(current).strip()
    if tail:
        sentences.append(tail)
    return sentences


def _sentence_stats(sentences: list[str]) -> dict[str, Any]:
    lengths = [len("".join(s.split())) for s in sentences if s.strip()]
    if not lengths:
        return {"sentence_count": 0, "mean_length": 0.0, "std_length": 0.0}
    mean = sum(lengths) / len(lengths)
    variance = sum((value - mean) ** 2 for value in lengths) / len(lengths)
    return {
        "sentence_count": len(lengths),
        "mean_length": round(mean, 2),
        "std_length": round(variance ** 0.5, 2),
    }


def _punctuation_density(text: str) -> float:
    if not text:
        return 0.0
    punctuation = sum(1 for char in text if char in "，。、；：？！""''（）[]《》“”\",.!?;:()[]{}")
    return round(punctuation * 100 / max(1, len(text)), 2)


def _compare_deterministic_signals(anchor_text: str, submission: str) -> dict[str, Any]:
    """Deterministic imitation-comparison statistics (no semantic judgment)."""
    anchor_stats = _sentence_stats(_excerpt_sentence_list(anchor_text))
    submission_stats = _sentence_stats(_excerpt_sentence_list(submission))
    delta = round(abs(anchor_stats["mean_length"] - submission_stats["mean_length"]), 2)
    rhythm_similarity = max(0.0, 1.0 - delta / max(1.0, anchor_stats["mean_length"] or 1.0))
    return {
        "anchor": {**anchor_stats, "punctuation_density": _punctuation_density(anchor_text)},
        "submission": {**submission_stats, "punctuation_density": _punctuation_density(submission)},
        "mean_sentence_length_delta": delta,
        "rhythm_similarity": round(rhythm_similarity, 3),
        "lane": "deterministic",
        "evidence_bearing": False,
    }


async def _handle_read_resource_excerpt(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    """Read a real excerpt from the resource library (read-only, P2 #15).

    Serves actual chunk text — never fabricated — and pins every excerpt to
    its stable ¶ anchor plus the version-scoped citation when the fragment is
    available, so coach answers can cite the passage without drifting on
    re-layout.
    """
    record, error = await _resolve_excerpt_resource(context, args)
    if record is None:
        if error in {"missing_selector"}:
            return {
                "ok": False,
                "error": error,
                "detail": "read_resource_excerpt requires resource_id or query.",
            }
        return {"ok": False, "error": error or "read_failed"}
    resource_service = getattr(context.runtime, "resource_service", None)
    registry = getattr(resource_service, "registry", None)
    chunks = registry.list_chunks(record.id) if registry is not None else []
    if not chunks:
        fallback_text = _canonical_excerpt_fallback(context, record, args)
        if fallback_text:
            return fallback_text
        return {
            "ok": False,
            "error": "index_missing",
            "detail": (
                "This resource has no indexed chunks yet; index it (or upload a "
                "text-bearing copy) before asking for excerpts."
            ),
            "resource_id": record.id,
        }
    anchor_id = str(args.get("anchor_id") or "").strip()
    anchor_line_match = re.search(r"@(\d+)$", anchor_id) if anchor_id else None
    anchor_line = int(anchor_line_match.group(1)) if anchor_line_match else None
    selected: list[Any] = []
    if anchor_id:
        matched = _chunk_for_anchor(chunks, anchor_id)
        if not matched:
            fragment_chunk_id = _chunk_id_for_paragraph_anchor(record, anchor_id)
            if fragment_chunk_id:
                matched = [c for c in chunks if getattr(c, "chunk_id", None) == fragment_chunk_id]
        if not matched:
            return {
                "ok": False,
                "error": "anchor_not_found",
                "detail": f"No chunk matches anchor {anchor_id!r}.",
                "resource_id": record.id,
                "available_anchors": [
                    f"¶chunk:{getattr(c, 'order', i)}@{getattr(c, 'start_line', 0)}"
                    for i, c in enumerate(chunks[:12])
                ],
            }
        selected = matched
    else:
        selected = list(chunks[:3])
    try:
        max_chars = max(200, min(int(args.get("chars", 1600) or 1600), 4000))
    except Exception as exc:
        logger.debug("Suppressed exception in excerpt_handlers: %s", exc)
        max_chars = 1600
    per_excerpt = max(200, max_chars // max(1, len(selected)))
    resource_display = _resource_display(record)
    current_version = _current_resource_version(context, record)
    excerpts: list[dict[str, Any]] = []
    for chunk in selected:
        text = str(getattr(chunk, "text", "") or "").strip()
        if not text:
            continue
        chunk_anchor = f"¶chunk:{getattr(chunk, 'order', 0)}@{getattr(chunk, 'start_line', 0)}"
        truncated = len(text) > per_excerpt
        if truncated:
            text = text[:per_excerpt] + "…"
        # A real paragraph anchor (EPUB spine / PDF page) carries its fragment's
        # citation; the synthetic chunk anchor is the fallback identity.
        fragment_anchor = anchor_id or chunk_anchor
        fragment = _fragment_for_anchor(record, fragment_anchor)
        excerpt_version = (
            (fragment or {}).get("version_id")
            or current_version.get("version_id")
            or resource_display.get("version_id")
        )
        citation = (
            (_citation_for_anchor(record, anchor_id) if anchor_id else None)
            or _citation_for_anchor(record, chunk_anchor)
            or citation_id_for(record.id, excerpt_version)
        )
        raw_fragment_location = fragment.get("location") if isinstance(fragment, dict) else None
        fragment_location: dict[str, Any] = (
            dict(raw_fragment_location) if isinstance(raw_fragment_location, dict) else {}
        )
        excerpt_location = dict(fragment_location)
        excerpt_location.setdefault("anchor", chunk_anchor)
        if anchor_line is not None:
            excerpt_location["start_line"] = anchor_line
        elif getattr(chunk, "start_line", None) is not None:
            excerpt_location.setdefault("start_line", getattr(chunk, "start_line", None))
        if getattr(chunk, "end_line", None) is not None:
            excerpt_location.setdefault("end_line", getattr(chunk, "end_line", None))
        current_version_id = current_version.get("version_id")
        stale = bool(
            excerpt_version and current_version_id and excerpt_version != current_version_id
        )
        excerpts.append({
            "anchor_id": chunk_anchor,
            "paragraph_anchor": anchor_id or None,
            "text": text,
            "start_line": anchor_line
            if anchor_line is not None
            else getattr(chunk, "start_line", None),
            "end_line": getattr(chunk, "end_line", None),
            "citation_id": citation,
            "version_id": excerpt_version,
            "content_hash": (
                (fragment or {}).get("content_hash")
                or current_version.get("content_hash")
                or resource_display.get("content_hash")
            ),
            "location": excerpt_location,
            "truncated": truncated,
            "stale": stale,
            "current_version_id": current_version_id if stale else None,
            "current_content_hash": (
                current_version.get("content_hash") if stale else None
            ),
        })
    return {
        "ok": True,
        "tool": "read_resource_excerpt",
        "read_only": True,
        "resource": resource_display,
        "excerpts": excerpts,
        "note": (
            "Excerpts come from indexed chunk text with stable ¶ anchors; cite the "
            "anchor or citation id instead of re-describing the passage."
        ),
    }


async def _handle_compare_with_anchor(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    """Imitation comparison (P2 #15): deterministic stats against an anchor.

    The anchor can come inline (``anchor_text``) or from the library
    (``resource_id`` + ``anchor_id`` → real chunk text). This tool only
    produces deterministic signals — it never upgrades evidence, never
    verifies, and says so in every response.
    """
    submission = str(args.get("submission") or "").strip()
    if not submission:
        return {
            "ok": False,
            "error": "missing_submission",
            "detail": "compare_with_anchor requires the learner's submission text.",
        }
    anchor_text = str(args.get("anchor_text") or "").strip()
    anchor_citation: str | None = None
    anchor_resource: dict[str, Any] | None = None
    if not anchor_text:
        resource_id = str(args.get("resource_id") or "").strip()
        anchor_id = str(args.get("anchor_id") or "").strip()
        if not resource_id or not anchor_id:
            return {
                "ok": False,
                "error": "missing_anchor",
                "detail": (
                    "Provide anchor_text, or resource_id + anchor_id to load the "
                    "anchor passage from the resource library."
                ),
            }
        record, error = await _resolve_excerpt_resource(context, {"resource_id": resource_id})
        if record is None:
            return {"ok": False, "error": error or "anchor_unavailable"}
        resource_service = getattr(context.runtime, "resource_service", None)
        registry = getattr(resource_service, "registry", None)
        chunks = registry.list_chunks(record.id) if registry is not None else []
        matched = _chunk_for_anchor(chunks, anchor_id)
        if not matched:
            fragment_chunk_id = _chunk_id_for_paragraph_anchor(record, anchor_id)
            if fragment_chunk_id:
                matched = [c for c in chunks if getattr(c, "chunk_id", None) == fragment_chunk_id]
        if not matched:
            return {
                "ok": False,
                "error": "anchor_not_found",
                "detail": f"No chunk matches anchor {anchor_id!r}.",
                "resource_id": record.id,
            }
        anchor_text = str(getattr(matched[0], "text", "") or "").strip()
        anchor_citation = _citation_for_anchor(record, anchor_id)
        display = _resource_display(record)
        anchor_resource = {"id": display["id"], "name": display["name"], "source": display["source"]}
    if not anchor_text:
        return {"ok": False, "error": "empty_anchor", "detail": "The resolved anchor passage is empty."}
    signals = _compare_deterministic_signals(anchor_text, submission)
    return {
        "ok": True,
        "tool": "compare_with_anchor",
        "read_only": True,
        "anchor": {
            "resource": anchor_resource,
            "anchor_id": str(args.get("anchor_id") or "") or None,
            "citation_id": anchor_citation,
            "chars": len(anchor_text),
        },
        "signals": signals,
        "interpretation": (
            "Rhythm similarity is a deterministic ratio of mean sentence-length "
            "agreement; it says nothing about intent or quality."
        ),
        "evidence_note": (
            "Deterministic comparison alone never verifies a practice; evidence "
            "still flows only through the training verification flow with the "
            "trusted-source whitelist."
        ),
    }


async def _handle_run_rubric_review(context: ToolContext, args: dict[str, Any]) -> dict[str, Any]:
    """Explicitly-gated rubric review (P2 #15).

    The rubric ALWAYS comes from the host card context (``rubric_items`` on
    the host current_file) — never from model-authored arguments — and the
    reviewer lane is the deterministic local one. The result is advisory to
    the conversation: it never mints evidence on its own (§2.2 P4 fail-closed).
    """
    extra = context.extra if isinstance(context.extra, dict) else {}
    submission = str(args.get("submission") or "").strip()
    if not submission:
        return {
            "ok": False,
            "error": "missing_submission",
            "detail": "run_rubric_review requires the submission text to review.",
        }
    current_file = extra.get("current_file")
    rubric = _host_rubric_spec(current_file) if isinstance(current_file, dict) else None
    if rubric is None:
        # text_payload lane: the host also delivers the card rubric on the
        # text_submission payload (same host data, different carrier).
        text_submission = extra.get("text_submission")
        if isinstance(text_submission, dict) and isinstance(text_submission.get("rubric_items"), list):
            rubric = _host_rubric_spec({
                "rubric_items": text_submission.get("rubric_items"),
                "anchor_text": text_submission.get("anchor_text"),
            })
    if rubric is None:
        return {
            "ok": False,
            "error": "host_rubric_missing",
            "detail": (
                "run_rubric_review needs a host-supplied card rubric "
                "(rubric_items with non-empty anchors). Model-authored rubrics "
                "are refused by design."
            ),
        }
    judge_provider = _workspace_judge_provider(context)
    if judge_provider is not None:
        judge_cfg = getattr(judge_provider, "_config", None)
        judge_model = str(getattr(judge_cfg, "judge_model", "") or "").strip() or None
        review = await StructuredLLMRubricReviewer(judge_provider, model=judge_model).review_async(rubric, submission)
    else:
        review = LocalRubricReviewer().review(rubric, submission)
    return {
        "ok": True,
        "tool": "run_rubric_review",
        "read_only": True,
        "rubric_source": "host_card",
        "reviewer_lane": review.source,
        "status": review.status.value,
        "summary": review.summary,
        "matched": list(review.matched),
        "missing": list(review.missing),
        "item_count": len(rubric.items),
        "evidence_bearing": False,
        "note": (
            "Rubric review alone is not evidence: verification still requires a "
            "deterministic pass (or explicit human adoption) through the "
            "training verification flow."
        ),
    }
