import { memo, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";

import { resolveEffectiveTokenBudgetProfile } from "../../../../../shared/src/smartTokenBudget";
import { useWorkbenchState } from "../../app/useWorkbenchState";
import { appUiCopy } from "../../lib/i18n/appUiCopy";
import type { ComposerLanguage } from "../../lib/types";
import { ComposerIconButton } from "./ComposerIconButton";

function formatTokenCount(value: number | undefined): string {
  const tokens = typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0;
  if (tokens >= 1000000) {
    return `${(tokens / 1000000).toFixed(tokens >= 10000000 ? 0 : 1)}M`;
  }
  if (tokens >= 1000) {
    return `${(tokens / 1000).toFixed(tokens >= 10000 ? 0 : 1)}k`;
  }
  return String(tokens);
}

interface TallyCache {
  conversation: ReturnType<typeof useWorkbenchState.getState>["data"]["conversation"] | undefined;
  conversationCjk: number;
  conversationOther: number;
  streamMessageId: string | undefined;
  streamConsumedChars: number;
  streamCjk: number;
  streamOther: number;
}

function isCjkCodePoint(code: number): boolean {
  return (
    code >= 0x1100 &&
    (code <= 0x11ff ||
      (code >= 0x2e80 && code <= 0x9fff) ||
      (code >= 0xac00 && code <= 0xd7af) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe30 && code <= 0xfe4f) ||
      (code >= 0xff00 && code <= 0xffef))
  );
}

function tallyText(text: string): { cjk: number; other: number } {
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (isCjkCodePoint(code)) cjk += 1;
    else other += 1;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
  }
  return { cjk, other };
}

interface ComposerModelSwitchButtonProps {
  compact?: boolean;
  disabled?: boolean;
  label: string;
  baseTitle: string;
  language: ComposerLanguage;
  onClick?: () => void;
}

export const ComposerModelSwitchButton = memo(function ComposerModelSwitchButton({
  compact = false,
  disabled = false,
  label,
  baseTitle,
  language,
  onClick,
}: ComposerModelSwitchButtonProps) {
  const { conversation, providerConfig, isStreaming, streamMessageId, streamBucket } = useWorkbenchState(
    useShallow((state) => ({
      conversation: state.data.conversation,
      providerConfig: state.data.providerConfig,
      isStreaming: state.streaming.isStreaming,
      streamMessageId: state.streaming.streamMessageId,
      streamBucket: Math.floor((state.streaming.streamedContent?.length ?? 0) / 256),
    })),
  );

  const tallyRef = useRef<TallyCache>({
    conversation: undefined,
    conversationCjk: 0,
    conversationOther: 0,
    streamMessageId: undefined,
    streamConsumedChars: 0,
    streamCjk: 0,
    streamOther: 0,
  });

  const usage = useMemo(() => {
    const model = providerConfig.resolvedModel ?? providerConfig.model;
    const explicitLimit =
      (model ? providerConfig.modelTokenLimits?.[model]?.contextWindowTokens : undefined) ??
      providerConfig.contextWindowTokens;
    const limit =
      explicitLimit ??
      (providerConfig.configured || Boolean(model?.trim())
        ? resolveEffectiveTokenBudgetProfile({
            model,
            protocol: providerConfig.protocol,
            baseUrl: providerConfig.baseUrl,
            providerName: providerConfig.name,
          }).effectiveContextWindowTokens
        : undefined);
    const cache = tallyRef.current;
    if (cache.conversation !== conversation) {
      let cjk = 0;
      let other = 0;
      for (const message of conversation) {
        const bodyTally = tallyText(message.body ?? "");
        cjk += bodyTally.cjk;
        other += bodyTally.other;
        for (const attachment of message.attachments ?? []) {
          const attachmentTally = tallyText(attachment.value ?? "");
          cjk += attachmentTally.cjk;
          other += attachmentTally.other;
        }
        other += 16;
      }
      cache.conversation = conversation;
      cache.conversationCjk = cjk;
      cache.conversationOther = other;
    }
    const streamed = useWorkbenchState.getState().streaming.streamedContent ?? "";
    if (streamMessageId !== cache.streamMessageId || streamed.length < cache.streamConsumedChars) {
      const full = tallyText(streamed);
      cache.streamMessageId = streamMessageId;
      cache.streamConsumedChars = streamed.length;
      cache.streamCjk = full.cjk;
      cache.streamOther = full.other;
    } else if (streamed.length > cache.streamConsumedChars) {
      const delta = tallyText(streamed.slice(cache.streamConsumedChars));
      cache.streamConsumedChars = streamed.length;
      cache.streamCjk += delta.cjk;
      cache.streamOther += delta.other;
    }
    const used = Math.ceil(cache.conversationCjk + cache.streamCjk + (cache.conversationOther + cache.streamOther) / 4) + 1200;
    const ratio = limit && limit > 0 ? Math.min(1, used / limit) : undefined;
    return { used, limit, ratio };
  }, [conversation, providerConfig, streamMessageId, streamBucket, isStreaming]);

  const tone =
    usage.ratio === undefined ? "unknown" : usage.ratio >= 0.85 ? "critical" : usage.ratio >= 0.6 ? "warn" : "ok";

  const detail = usage.limit
    ? appUiCopy(
        language,
        "本会话已用约 {u} 个上下文，上限约 {l}（约 {p}%）。这是按消息长度估算的近似值。",
      )
        .replace("{u}", formatTokenCount(usage.used))
        .replace("{l}", formatTokenCount(usage.limit))
        .replace("{p}", String(Math.round((usage.ratio ?? 0) * 100)))
    : appUiCopy(
        language,
        "本会话已用约 {u} 个上下文（按消息长度估算）。该连接没有可靠的上下文上限，所以只显示估算值。",
      ).replace("{u}", formatTokenCount(usage.used));

  const title = [baseTitle, detail || (usage.used ? formatTokenCount(usage.used) : "")]
    .filter(Boolean)
    .join(" · ");

  const icon = (
    <svg
      viewBox="0 0 18 18"
      width="18"
      height="18"
      aria-hidden="true"
      className={`composer-context-ring composer-context-ring--${tone}`}
    >
      <circle cx="9" cy="9" r="7" fill="none" stroke="currentColor" strokeOpacity="0.32" strokeWidth="2.2" />
      {usage.ratio !== undefined ? (
        <circle
          cx="9"
          cy="9"
          r="7"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeDasharray={`${(usage.ratio * 43.98).toFixed(2)} 43.98`}
          transform="rotate(-90 9 9)"
        />
      ) : (
        <circle cx="9" cy="9" r="1.9" fill="currentColor" />
      )}
    </svg>
  );

  if (compact) {
    return (
      <ComposerIconButton
        disabled={disabled}
        icon={icon}
        label={baseTitle}
        title={title}
        onClick={onClick}
      />
    );
  }

  return (
    <button
      className="button button--ghost composer-secondary-button composer-secondary-button--with-icon"
      type="button"
      disabled={disabled}
      title={title}
      onClick={onClick}
    >
      <span className="button__icon" aria-hidden="true">
        {icon}
      </span>
      <span className="composer-secondary-button__label">{label}</span>
    </button>
  );
});
