"""card_templates helpers: _load_guided_scenario_pack_catalog, _pick_localized_value, _localized_string, _string_list, _localized_string_list, _feedback_dict, _normalize_function_guidance_terms, _normalize_function_guidance_card."""

from __future__ import annotations

import json
import logging
import re
from functools import lru_cache
from importlib.resources import files as resource_files
from typing import Any

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
)
from .card_templates_apply_context_pedagogy import _normalize_card_locale
from .card_templates_explicit_card_fallback import (
    _GUIDED_SCENARIO_PACK_CATALOG,
    _WHY_NOW_MESSAGES,
    _WHY_NOW_MESSAGES_BY_LOCALE,
)
from .subject_taxonomy import classify_learning_subject

logger = logging.getLogger(__name__)


@lru_cache(maxsize=1)
def _load_guided_scenario_pack_catalog() -> dict[str, dict[str, Any]]:
    try:
        raw = (
            resource_files("app.features.learning.training")
            .joinpath(_GUIDED_SCENARIO_PACK_CATALOG)
            .read_text(encoding="utf-8")
        )
        data = json.loads(raw)
    except Exception:
        logger.warning("Failed to load guided scenario pack catalog", exc_info=True)
        return {}

    packs = data.get("packs")
    if not isinstance(packs, list):
        return {}

    catalog: dict[str, dict[str, Any]] = {}
    for pack in packs:
        pack_id = pack.get("id") if isinstance(pack, dict) else None
        if isinstance(pack_id, str):
            catalog[pack_id] = pack
    return catalog


def _pick_localized_value(value: Any, language: str = "en-US", default: Any = None) -> Any:
    if isinstance(value, dict):
        if language in value:
            return value[language]
        if language.lower().startswith("zh"):
            for candidate in ("zh-CN", "zh-Hans", "zh-TW", "zh"):
                if candidate in value:
                    return value[candidate]
        if "en-US" in value:
            return value["en-US"]
    return value if value is not None else default


def _localized_string(value: Any, language: str = "en-US") -> str:
    resolved = _pick_localized_value(value, language, "")
    return resolved.strip() if isinstance(resolved, str) else ""


def _string_list(value: Any) -> list[str]:
    if not isinstance(value, list):
        return []
    return [item for item in value if isinstance(item, str) and item.strip()]


def _localized_string_list(value: Any, language: str = "en-US") -> list[str]:
    return _string_list(_pick_localized_value(value, language, []))


def _feedback_dict(value: Any, language: str = "en-US") -> dict[str, str]:
    resolved = _pick_localized_value(value, language, {})
    if not isinstance(resolved, dict):
        return {}
    return {
        key: item
        for key, item in resolved.items()
        if isinstance(key, str) and isinstance(item, str) and key.strip()
    }


def _normalize_function_guidance_terms(text: str) -> str:
    replacements = (
        ("函数契约", "function contract"),
        ("调用点", "call site"),
        ("函数提示", "function guidance"),
        ("函数签名", "function signature"),
        ("签名提示", "signature help"),
        ("悬停", "hover"),
        ("查看定义", "definition"),
        ("跳转定义", "definition"),
        ("定义", "definition"),
        ("引用", "references"),
        ("参数提示", "signature help"),
        ("自动补全", "autocomplete"),
    )
    normalized = text
    for source, target in replacements:
        normalized = normalized.replace(source, target)
    normalized = re.sub(r"(?<=[\u4e00-\u9fff])(?=[A-Za-z])", " ", normalized)
    normalized = re.sub(r"(?<=[A-Za-z])(?=[\u4e00-\u9fff])", " ", normalized)
    normalized = re.sub(r"\s{2,}", " ", normalized).strip()
    return normalized


def _normalize_function_guidance_card(
    card: TrainingCardCandidateSnapshot,
    language: str = "en-US",
) -> TrainingCardCandidateSnapshot:
    if not _prefers_chinese(language):
        return card

    text_fields = (
        "title",
        "why_now",
        "focus_area",
        "target_skill",
        "scenario",
        "problem_statement",
        "suggested_workspace_action",
        "deliverable",
        "validation_method",
        "stuck_recovery",
        "reflection_prompt",
        "return_with",
        "next_after_completion",
        "question",
        "context",
        "expected_answer",
        "success_signal",
    )
    update_payload: dict[str, Any] = {}
    for field in text_fields:
        value = getattr(card, field, "")
        if isinstance(value, str) and value.strip():
            update_payload[field] = _normalize_function_guidance_terms(value)

    list_fields = (
        "constraints",
        "self_check",
        "grading_rubric",
        "hint_ladder",
        "common_mistakes",
        "learner_deliverables",
        "verification_steps",
        "expected_symbols",
        "files_to_touch",
        "source_chain",
    )
    for field in list_fields:
        value = getattr(card, field, [])
        if isinstance(value, list) and value:
            update_payload[field] = [
                _normalize_function_guidance_terms(item) if isinstance(item, str) else item
                for item in value
            ]

    feedback = getattr(card, "feedback", {})
    if isinstance(feedback, dict) and feedback:
        update_payload["feedback"] = {
            key: _normalize_function_guidance_terms(item) if isinstance(item, str) else item
            for key, item in feedback.items()
        }

    return card.model_copy(update=update_payload) if update_payload else card


def _prefers_chinese(language: str | None) -> bool:
    return bool((language or "").strip().lower().startswith("zh"))


def _localized_text(english: str, chinese: str, language: str | None) -> str:
    return chinese if _prefers_chinese(language) else english

_FALLBACK_REASON_BY_LOCALE: dict[str, dict[str, str]] = {
    "invalid_json": {
        "en-US": "invalid JSON",
        "zh-CN": "无效 JSON",
        "es-ES": "JSON no válido",
        "fr-FR": "JSON invalide",
        "de-DE": "ungültiges JSON",
        "ja-JP": "無効な JSON",
        "ko-KR": "유효하지 않은 JSON",
        "pt-BR": "JSON inválido",
    },
    "invalid_card": {
        "en-US": "invalid card payload",
        "zh-CN": "无效卡片内容",
        "es-ES": "contenido de tarjeta no válido",
        "fr-FR": "contenu de carte invalide",
        "de-DE": "ungültige Kartendaten",
        "ja-JP": "無効なカード内容",
        "ko-KR": "유효하지 않은 카드 데이터",
        "pt-BR": "conteúdo de cartão inválido",
    },
    "missing_required_fields": {
        "en-US": "missing required fields",
        "zh-CN": "缺少必需字段",
        "es-ES": "faltan campos obligatorios",
        "fr-FR": "champs obligatoires manquants",
        "de-DE": "fehlende Pflichtfelder",
        "ja-JP": "必須フィールドが不足しています",
        "ko-KR": "필수 필드가 누락되었습니다",
        "pt-BR": "campos obrigatórios ausentes",
    },
    "language_mismatch": {
        "en-US": "language mismatch",
        "zh-CN": "语言不匹配",
        "es-ES": "idioma no coincidente",
        "fr-FR": "langue incohérente",
        "de-DE": "Sprache stimmt nicht überein",
        "ja-JP": "言語が一致しません",
        "ko-KR": "언어가 일치하지 않습니다",
        "pt-BR": "idioma incompatível",
    },
    "provider_stalled": {
        "en-US": "provider stalled",
        "zh-CN": "provider 无响应",
        "es-ES": "el proveedor no respondió",
        "fr-FR": "le fournisseur ne répond plus",
        "de-DE": "Anbieter reagiert nicht",
        "ja-JP": "プロバイダーが応答しません",
        "ko-KR": "공급자가 응답하지 않습니다",
        "pt-BR": "provedor sem resposta",
    },
}

_FALLBACK_PROVENANCE_TEMPLATE_BY_LOCALE: dict[str, str] = {
    "en-US": "Generation source: deterministic fallback ({reason_label}). The model-authored card was not accepted; retry generation to obtain a model card.",
    "zh-CN": "生成来源：确定性降级卡（{reason_label}）。模型生成的卡片未被接受；可以重试以获取模型卡片。",
    "es-ES": "Origen de generación: respaldo determinista ({reason_label}). No se aceptó la tarjeta del modelo; vuelve a intentarlo para obtener una tarjeta generada por el modelo.",
    "fr-FR": "Source de génération : repli déterministe ({reason_label}). La carte du modèle n'a pas été acceptée ; relance la génération pour obtenir une carte du modèle.",
    "de-DE": "Erstellungsquelle: deterministischer Rückfall ({reason_label}). Die Modellkarte wurde nicht akzeptiert; wiederhole die Generierung für eine Modellkarte.",
    "ja-JP": "生成元: 決定論的フォールバック（{reason_label}）。モデルが生成したカードが受け入れられませんでした。モデルカードを取得するには再生成してください。",
    "ko-KR": "생성 출처: 결정론적 대체 카드({reason_label}). 모델이 생성한 카드가 수락되지 않았습니다. 모델 카드를 받으려면 다시 생성하세요.",
    "pt-BR": "Origem da geração: fallback determinístico ({reason_label}). O cartão gerado pelo modelo não foi aceito; tente gerar novamente para obter um cartão do modelo.",
}


def _localized_why_now(source: str, why_now: str, language: str | None) -> str:
    locale = _normalize_card_locale(language)
    if locale == "en-US":
        return why_now

    english = _WHY_NOW_MESSAGES.get(source)
    localized = _WHY_NOW_MESSAGES_BY_LOCALE.get(locale, {}).get(source)
    if english and localized and why_now.startswith(english):
        return why_now.replace(english, localized, 1)
    if english and localized and why_now == english:
        return localized
    return why_now


def _fallback_provenance_copy(
    reason: str,
    language: str | None,
) -> tuple[str, str]:
    """Return a machine-readable source marker and learner-facing explanation."""
    normalized_reason = reason.strip() or "unknown"
    locale = _normalize_card_locale(language)
    reason_table = _FALLBACK_REASON_BY_LOCALE.get(normalized_reason)
    reason_label = (
        reason_table.get(locale) or reason_table["en-US"]
        if reason_table is not None
        else normalized_reason
    )
    source_marker = f"generation_source=deterministic_fallback;reason={normalized_reason}"
    template = _FALLBACK_PROVENANCE_TEMPLATE_BY_LOCALE.get(
        locale,
        _FALLBACK_PROVENANCE_TEMPLATE_BY_LOCALE["en-US"],
    )
    return source_marker, template.format(reason_label=reason_label)


def _subject_taxonomy(context: CardGenerationContext):
    return classify_learning_subject(
        context.focus_area,
        context.target_skill,
        context.context_hint,
        context.why_now,
    )


def _subject_lane(context: CardGenerationContext) -> str:
    return _subject_taxonomy(context).family
