"""card_templates helpers: CardGenerationStreamEvent, _CARD_STREAM_IDLE_TIMEOUT_SECONDS, _CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS, _normalize_card_locale, _localized_8, _PROVIDER_FAILURE_DETAIL_BY_LOCALE, _PROVIDER_UNAVAILABLE_DETAIL_BY_LOCALE, _PROVIDER_QUOTA_DETAIL_BY_LOCALE."""

from __future__ import annotations

from dataclasses import dataclass
from typing import cast

from ....core.models import (
    CardGenerationContext,
    TrainingCardCandidateSnapshot,
    TrainingCardCreatedFrom,
)
from ....features.learning.pedagogy.evidence_controls import (
    CodeReveal,
    Difficulty,
    MaterialRecommendation,
    NextPlanStep,
    PedagogyControls,
    PedagogyMode,
    PracticeType,
    ReviewFrequency,
    apply_controls_to_card,
)
from ....llm.provider.errors import provider_error_quota_exhausted


@dataclass(frozen=True, slots=True)
class CardGenerationStreamEvent:
    """One visible provider chunk or the completed generated card."""

    chunk: str | None = None
    card: TrainingCardCandidateSnapshot | None = None

_CARD_STREAM_IDLE_TIMEOUT_SECONDS = 45.0

_CARD_GENERATION_ATTEMPT_TIMEOUT_SECONDS = 300.0


def _normalize_card_locale(language: str | None) -> str:
    raw = str(language or "").strip().lower().replace("_", "-")
    if raw.startswith("zh"):
        return "zh-CN"
    if raw.startswith("es"):
        return "es-ES"
    if raw.startswith("fr"):
        return "fr-FR"
    if raw.startswith("de"):
        return "de-DE"
    if raw.startswith("ja"):
        return "ja-JP"
    if raw.startswith("ko"):
        return "ko-KR"
    if raw.startswith("pt"):
        return "pt-BR"
    return "en-US"


def _localized_8(copy_by_locale: dict[str, str], language: str | None) -> str:
    locale = _normalize_card_locale(language)
    return copy_by_locale.get(locale) or copy_by_locale["en-US"]

_PROVIDER_FAILURE_DETAIL_BY_LOCALE: dict[str, str] = {
    "en-US": "The model-authored card was not accepted; retry generation to obtain a model card.",
    "zh-CN": "模型生成的卡片未被接受；可以重试以获取模型卡片。",
    "es-ES": "No se aceptó la tarjeta generada por el modelo; vuelve a intentar la generación para obtener una tarjeta del modelo.",
    "fr-FR": "La carte générée par le modèle n'a pas été acceptée ; relance la génération pour obtenir une carte du modèle.",
    "de-DE": "Die vom Modell erstellte Karte wurde nicht akzeptiert; starte die Generierung erneut, um eine Modellkarte zu erhalten.",
    "ja-JP": "モデルが生成したカードが受け入れられませんでした。モデルカードを取得するには再生成してください。",
    "ko-KR": "모델이 생성한 카드가 수락되지 않았습니다. 모델 카드를 받으려면 생성을 다시 시도하세요.",
    "pt-BR": "O cartão gerado pelo modelo não foi aceito; tente gerar novamente para obter um cartão do modelo.",
}

_PROVIDER_UNAVAILABLE_DETAIL_BY_LOCALE: dict[str, str] = {
    "en-US": "The model provider is temporarily unavailable; retry card generation in a moment.",
    "zh-CN": "模型提供方暂时不可用；请稍等片刻后重试生成卡片。",
    "es-ES": "El proveedor del modelo no está disponible temporalmente; vuelve a generar la tarjeta en unos instantes.",
    "fr-FR": "Le fournisseur du modèle est temporairement indisponible ; relance la génération dans un instant.",
    "de-DE": "Der Modellanbieter ist vorübergehend nicht erreichbar; starte die Kartengenerierung gleich erneut.",
    "ja-JP": "モデル提供元が一時的に利用できません。しばらくしてからカード生成を再試行してください。",
    "ko-KR": "모델 제공자가 일시적으로 사용할 수 없습니다. 잠시 후 카드 생성을 다시 시도하세요.",
    "pt-BR": "O provedor do modelo está temporariamente indisponível; tente gerar o cartão novamente em instantes.",
}

_PROVIDER_QUOTA_DETAIL_BY_LOCALE: dict[str, str] = {
    "en-US": "The model provider account quota is exhausted; top up the account before generating a card.",
    "zh-CN": "模型提供方的账户额度已用尽；补充额度后再生成卡片。",
    "es-ES": "La cuota de la cuenta del proveedor del modelo está agotada; recarga la cuenta antes de generar una tarjeta.",
    "fr-FR": "Le quota du compte du fournisseur est épuisé ; recharge le compte avant de générer une carte.",
    "de-DE": "Das Kontingent des Modellanbieter-Kontos ist aufgebraucht; lade das Konto auf, bevor du eine Karte erzeugst.",
    "ja-JP": "モデル提供元アカウントの利用枠が上限に達しました。残高を追加してからカードを生成してください。",
    "ko-KR": "모델 제공자 계정의 사용 한도가 소진되었습니다. 충전 후 카드를 생성하세요.",
    "pt-BR": "A cota da conta do provedor do modelo esgotou; recarregue a conta antes de gerar um cartão.",
}


def _provider_failure_reason(error: BaseException) -> str:
    """Classify transport failures in a provider exception chain.

    ``ProviderService.chat_completion`` wraps every transport error in a plain
    ``RuntimeError`` and keeps the original as ``__cause__``, so the status
    code and retryable marker live one or more links down the chain.
    """
    current: BaseException | None = error
    seen: set[int] = set()
    while current is not None and id(current) not in seen:
        seen.add(id(current))
        category = str(getattr(current, "provider_error_category", "") or "").strip().lower()
        status = getattr(current, "status_code", None)
        if not isinstance(status, int):
            response = getattr(current, "response", None)
            status = getattr(response, "status_code", None)
        if category == "quota_exhausted" or status == 402:
            return "provider_quota_exhausted"
        if (
            status == 429
            and isinstance(current, Exception)
            and provider_error_quota_exhausted(current)
        ):
            # A rate limit and an exhausted account both arrive as 429; only
            # the latter is pointless to retry.
            return "provider_quota_exhausted"
        if isinstance(status, int) and (status >= 500 or status in {408, 429}):
            return "provider_unavailable"
        if getattr(current, "provider_retryable", None) is True:
            return "provider_unavailable"
        if isinstance(current, TimeoutError) or type(current).__name__ in {
            "APIConnectionError", "APITimeoutError", "ConnectError", "ConnectTimeout",
            "ReadTimeout", "RemoteProtocolError",
        }:
            return "provider_unavailable"
        current = current.__cause__ or current.__context__
    return ""


class CardGenerationProviderFailure(RuntimeError):
    """A live provider did not produce a valid card; do not persist a template."""

    def __init__(self, reason: str, *, response_language: str | None = None) -> None:
        self.reason = str(reason or "invalid_card")
        copy = _PROVIDER_FAILURE_DETAIL_BY_LOCALE
        if self.reason == "provider_unavailable":
            copy = _PROVIDER_UNAVAILABLE_DETAIL_BY_LOCALE
        elif self.reason == "provider_quota_exhausted":
            copy = _PROVIDER_QUOTA_DETAIL_BY_LOCALE
        self.detail = _localized_8(copy, response_language)
        # Only a real outage is worth retrying as-is; quota and malformed
        # model output need a different learner action.
        self.retryable = self.reason == "provider_unavailable"
        super().__init__(self.detail)


class CardGenerationStreamError(RuntimeError):
    """A provider stream ended before a card could be validated.

    The route layer must surface this as a recoverable stream error.  In
    particular, this exception is intentionally distinct from malformed model
    JSON: an interrupted provider stream must never be converted into a
    deterministic card that looks like a completed model turn.
    """

    code = "card_generation_stream_interrupted"
    recoverable = True
    retryable = True
    provider_error_category = "stream_interrupted"
    provider_retryable = True

    def __init__(self, source: str, *, reason: str = "provider_stream_interrupted") -> None:
        self.source = source
        self.reason = reason
        detail = (
            f"{self.code}: source={source}; reason={reason}; "
            "recoverable=true; retryable=true"
        )
        self.safe_detail = detail
        super().__init__(detail)


def _apply_context_pedagogy_controls(
    card: TrainingCardCandidateSnapshot,
    context: CardGenerationContext,
) -> TrainingCardCandidateSnapshot:
    difficulty = str(context.difficulty or card.difficulty or "medium").strip().lower()
    if difficulty not in {"easy", "medium", "hard"}:
        difficulty = "medium"
    hint_count = context.hint_count
    if hint_count is None:
        hint_count = 3 if difficulty == "easy" else 1 if difficulty == "hard" else 2
    code_reveal = str(context.code_reveal or "").strip().lower()
    if code_reveal not in {"full", "scaffold", "withhold"}:
        code_reveal = "full" if difficulty == "easy" else "withhold" if difficulty == "hard" else "scaffold"
    practice_type = str(context.practice_type or "").strip().lower()
    if practice_type not in {"recover", "focused", "stretch"}:
        practice_type = "recover" if difficulty == "easy" else "stretch" if difficulty == "hard" else "focused"
    review_frequency = str(context.review_frequency or "").strip().lower()
    if review_frequency not in {"sooner", "normal", "later"}:
        review_frequency = "sooner" if difficulty == "easy" else "later" if difficulty == "hard" else "normal"
    material = str(context.material_recommendation or "").strip().lower()
    if material not in {"simpler", "current", "transfer"}:
        material = "simpler" if difficulty == "easy" else "current"
    next_step = str(context.next_plan_step or "").strip().lower()
    if next_step not in {"shrink", "hold", "widen"}:
        next_step = "shrink" if difficulty == "easy" else "widen" if difficulty == "hard" else "hold"
    should_reveal = context.should_reveal_code
    if should_reveal is None:
        should_reveal = code_reveal == "full"
    pedagogy_mode = str(context.pedagogy_mode or "").strip().lower()
    if pedagogy_mode not in {"socratic", "direct", "debug_guide"}:
        pedagogy_mode = "debug_guide" if difficulty == "easy" else "socratic" if difficulty == "hard" else "direct"
    controls = PedagogyControls(
        # The whitelist normalization above guarantees each value is a member
        # of its Literal; the casts only recover that fact for the typechecker.
        difficulty=cast(Difficulty, difficulty),
        hint_count=max(1, min(5, int(hint_count))),
        explanation_depth="rebuild" if difficulty == "easy" else "grounded",
        code_reveal=cast(CodeReveal, code_reveal),
        practice_type=cast(PracticeType, practice_type),
        review_frequency=cast(ReviewFrequency, review_frequency),
        material_recommendation=cast(MaterialRecommendation, material),
        next_plan_step=cast(NextPlanStep, next_step),
        should_reveal_code=bool(should_reveal),
        challenge_level="lower" if difficulty == "easy" else "raise" if difficulty == "hard" else "steady",
        hint_depth="direct" if difficulty == "easy" else "lighter" if difficulty == "hard" else "guided",
        review_urgency="high" if review_frequency == "sooner" else "low" if review_frequency == "later" else "normal",
        next_step_bias="shrink" if next_step == "shrink" else "widen" if next_step == "widen" else "steady",
        pedagogy_mode=cast(PedagogyMode, pedagogy_mode),
    )
    return apply_controls_to_card(card, controls, language=context.response_language)

CardGenerationStreamInterrupted = CardGenerationStreamError

_SOURCE_MAP: dict[str, TrainingCardCreatedFrom] = {
    "conversation_gap": "conversation",
    "coach_action_flashcard_create": "conversation",
    "plan_requirement": "plan",
    "resource_knowledge": "resource",
    "practice_feedback": "practice_feedback",
    "dependency_mastery": "dependency_mastery",
    "review_due": "review_due",
    "review_queue": "review_due",
    "review": "review_due",
}
