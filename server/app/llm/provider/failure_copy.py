"""Localized provider failure summaries and next steps (§五十二 extraction).

Pure copy only: no transport, no provider config, no credentials. The service
keeps the public methods and delegates here so callers and tests keep the same
surface.
"""

from __future__ import annotations

from ..coaching_recovery import _localized_text, _prefers_chinese
from .redaction import _compact_text, redact_provider_error

_QUOTA_COPY: dict[str, tuple[str, str]] = {
    "zh-CN": (
        "模型服务商的账户额度已用完，这一轮暂时无法继续。",
        "请补充服务商账户额度，或在设置中换一个可用连接，再重发这一轮。",
    ),
    "en-US": (
        "The provider account has no quota left, so this turn cannot continue.",
        "Restore the provider account's quota or choose another connection in Settings, then resend this turn.",
    ),
    "es-ES": (
        "La cuenta del proveedor no tiene cuota disponible; este turno no puede continuar.",
        "Añade cuota a la cuenta del proveedor o elige otra conexión en Ajustes y vuelve a enviar este turno.",
    ),
    "fr-FR": (
        "Le quota du compte du fournisseur est épuisé ; cet échange ne peut pas continuer.",
        "Rétablissez le quota du fournisseur ou choisissez une autre connexion dans les paramètres, puis renvoyez ce message.",
    ),
    "de-DE": (
        "Das Kontingent des Anbieterkontos ist aufgebraucht; diese Anfrage kann nicht fortgesetzt werden.",
        "Füllen Sie das Kontingent auf oder wählen Sie in den Einstellungen eine andere Verbindung und senden Sie die Anfrage erneut.",
    ),
    "ja-JP": (
        "モデル提供元のアカウントの利用枠がなくなったため、このやり取りを続けられません。",
        "提供元の利用枠を補充するか、設定で別の接続を選んでから、このメッセージを再送してください。",
    ),
    "ko-KR": (
        "모델 제공업체 계정의 사용 한도가 소진되어 이 대화를 계속할 수 없습니다.",
        "제공업체의 사용 한도를 충전하거나 설정에서 다른 연결을 선택한 후 이 메시지를 다시 보내세요.",
    ),
    "pt-BR": (
        "A conta do provedor está sem cota; esta conversa não pode continuar agora.",
        "Reponha a cota do provedor ou escolha outra conexão nas configurações e envie esta mensagem novamente.",
    ),
}


def provider_quota_copy(language: str | None) -> tuple[str, str]:
    return _QUOTA_COPY.get(language or "en-US", _QUOTA_COPY["en-US"])


def provider_quota_reply(language: str | None) -> str:
    summary, next_step = provider_quota_copy(language)
    return f"{summary}\n\n{next_step}"

# Failures where the provider answered and the *reply* fell short, as opposed
# to the connection being unusable.
_REPLY_FELL_SHORT_CATEGORIES = frozenset({"truncated_or_empty", "empty_response", "reasoning_leak"})

_SUMMARIES: dict[str, tuple[str, str]] = {
    "invalid_key_or_permission": (
        "The provider rejected this turn's API key or permissions.",
        "当前模型服务拒绝了这一轮使用的 API 密钥或访问权限。",
    ),
    "model_unsupported": (
        "The provider reached the endpoint, but this model name is not accepted there.",
        "模型连接可以连通，但当前服务地址不接受这个模型名称。",
    ),
    "model_not_found": (
        "The provider reached the gateway, but no available channel matched this model.",
        "模型连接可以连通，但当前服务地址下没有可用通道匹配这个模型。",
    ),
    "empty_response": (
        "The provider reached the endpoint, but returned no usable visible reply.",
        "模型服务可达，但没有返回可用的可见回复。",
    ),
    "malformed_response": (
        "The endpoint responded, but the payload did not match the configured protocol.",
        "当前服务地址有响应，但返回内容不符合当前配置的接口协议。",
    ),
    "truncated_or_empty": (
        "The provider ended the response before it produced a complete visible coaching reply.",
        "模型服务在完整返回前就结束了输出，这一轮没有得到完整回答。",
    ),
    "streaming_unavailable": (
        "The configured provider has no verified native streaming path for this turn.",
        "当前模型连接没有通过验证的原生流式输出能力，这一轮不能继续。",
    ),
    "rate_limit": (
        "The provider rate-limited this turn before Trainer could continue.",
        "当前模型服务对这一轮请求触发了频率限制，Trainer 暂时无法继续。",
    ),
    "upstream_unavailable": (
        "The provider answered, but its own upstream failed on this turn. Nothing "
        "needs changing in the connection — retrying shortly is the fix.",
        "模型服务已经应答，但它自己的上游在这一轮失败了。连接配置不用改，稍后重试即可。",
    ),
    "timeout": (
        "Trainer could not get a response from the provider before the timeout.",
        "Trainer 在超时前没有从模型服务收到响应。",
    ),
    "network": (
        "Trainer could not reach the provider over the network.",
        "Trainer 目前无法通过网络连到这个模型服务。",
    ),
}

_NEXT_STEPS: dict[str, tuple[str, str]] = {
    "invalid_key_or_permission": (
        "Check the API key or provider permissions, retest the connection, and resend this exact turn.",
        "先在设置里检查 API 密钥或访问权限，重新测试连接后再重发这一轮。",
    ),
    "model_unsupported": (
        "Switch to a model name that this provider actually supports, retest, and resend this exact turn.",
        "先换成当前模型连接真正支持的模型名称，重新测试后再重发这一轮。",
    ),
    "model_not_found": (
        "Pick a channel-backed model at this gateway, retest, and resend this exact turn.",
        "先换成当前服务地址下真实可用的模型，重新测试后再重发这一轮。",
    ),
    "empty_response": (
        "Retest with a visible-text probe or switch to a model that returns visible text.",
        "先在设置里重新测试连接，或切换到会返回可见文本的模型。",
    ),
    "malformed_response": (
        "Check that the endpoint really speaks the configured protocol, then retest and resend this exact turn.",
        "先确认当前服务地址真的支持所选接口协议，再测试并重发这一轮。",
    ),
    "truncated_or_empty": (
        "Raise the model's output limit or shorten the visible answer, then resend this exact turn.",
        "先提高模型的输出上限或缩短回答长度，再重发这一轮。",
    ),
    "streaming_unavailable": (
        "Choose a provider and model with verified native streaming in Settings, retest it, and resend this exact turn.",
        "先在设置里选择已验证支持原生流式的模型连接和模型，重新测试后再重发这一轮。",
    ),
    "rate_limit": (
        "Wait briefly, then retry this same turn once the rate limit clears.",
        "先稍等片刻，等频率限制解除后再重试这一轮。",
    ),
    "upstream_unavailable": (
        "The provider itself is up — its upstream is failing. Retry this same turn in a moment; "
        "do not change the connection settings.",
        "模型服务本身是通的，是它的上游在报错。稍等一下重试这一轮即可，不用改连接配置。",
    ),
    "timeout": (
        "Retry once after checking provider latency or gateway load.",
        "先检查模型服务延迟或服务地址负载，再重试这一轮。",
    ),
    "network": (
        "Check the network path or proxy settings, then resend this exact turn.",
        "先检查网络连接或代理设置，再重发这一轮。",
    ),
}

_FALLBACK_SUMMARY = (
    "Trainer is blocked on the provider path for this turn.",
    "Trainer 这一轮在模型连接上受阻。",
)
_FALLBACK_NEXT_STEP = (
    "Repair the provider path, then resend this exact coaching turn.",
    "先检查并修复模型连接，再重发这一轮对话。",
)


def provider_failure_summary_text(category: str, response_language: str | None) -> str:
    if category == "quota_exhausted":
        return provider_quota_copy(response_language)[0]
    english, chinese = _SUMMARIES.get(category, _FALLBACK_SUMMARY)
    return _localized_text(english, chinese, response_language)


def provider_failure_next_step_text(category: str, response_language: str | None) -> str:
    if category == "quota_exhausted":
        return provider_quota_copy(response_language)[1]
    english, chinese = _NEXT_STEPS.get(category, _FALLBACK_NEXT_STEP)
    return _localized_text(english, chinese, response_language)


def provider_failure_reply_text(
    category: str,
    detail: str | None,
    response_language: str | None,
    *,
    api_key: str | None = None,
) -> str:
    if category == "quota_exhausted":
        return provider_quota_reply(response_language)
    detail_text = (
        _compact_text(redact_provider_error(detail, api_key=api_key))
        if detail
        else ""
    )
    summary = provider_failure_summary_text(category, response_language)
    next_step = provider_failure_next_step_text(category, response_language)
    reply_fell_short = category in _REPLY_FELL_SHORT_CATEGORIES
    if _prefers_chinese(response_language):
        lines = [
            "模型这次没有给出完整的可见回复，这一轮先停在这里。"
            if reply_fell_short
            else "当前模型连接不可用，这轮对话暂时无法继续。",
            "",
            summary,
        ]
        if detail_text:
            lines.append(f"详情：{detail_text}")
        lines.append(f"下一步：{next_step}")
        return "\n".join(lines)
    headline = (
        "The model answered, but not with a complete visible reply, so this turn stops here."
        if reply_fell_short
        else "Trainer is blocked on the provider path, so I cannot continue this coaching turn yet."
    )
    if detail_text:
        return f"{headline}\n\n{summary}\nDetail: {detail_text}\nNext: {next_step}"
    return f"{headline}\n\n{summary}\nNext: {next_step}"
