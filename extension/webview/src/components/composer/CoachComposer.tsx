import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { composerAddCopy,composerLocaleCopy } from "../../lib/i18n/segments/coachInlineText";
import { branchCopy } from "../../lib/i18n/segments/branchCopy";
import { messageRichContentCopy } from "../../lib/i18n/segments/messageRichContentCopy";
import { extractClipboardImageFiles,formatImageAttachmentDataUrl } from "../../lib/imageAttachments";
import type { ComposerLanguage,MessageAttachment } from "../../lib/types";
import { useImageAttachmentStaging } from "../../lib/useImageAttachmentStaging";
import { SystemState } from "../common/WorkbenchStateBlocks";
import { AttachmentIcon,CheckMarkIcon,CloseIcon,PlusIcon,SendIcon,SquareIcon } from "../icons";
import { ComposerIconButton } from "./ComposerIconButton";

interface ComposerActionItem {
  id: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  description?: string;
  group?: string;
  focusComposer?: boolean;
  /**
   * The row opens another surface that takes focus. Focus is parked on this
   * menu's trigger before the row unmounts, so that surface can hand focus
   * back here when it closes instead of dropping it on the document body.
   */
  opensSurface?: boolean;
  onClick?: () => void;
}

interface ComposerSecondaryAction {
  id: string;
  label: string;
  title?: string;
  ariaLabel?: string;
  icon?: ReactNode;
  compact?: boolean;
  disabled?: boolean;
  tone?: "accent" | "ghost";
  type?: "button" | "submit";
  onClick?: () => void;
  render?: (disabled: boolean) => ReactNode;
}

interface ComposerModeControl {
  id: string;
  label: string;
  value: string;
  options: Array<{
    value: string;
    label: string;
    description?: string;
  }>;
  disabled?: boolean;
  onChange: (value: string) => void;
}

type ComposerMentionKind = "resource" | "file" | "context";

export interface ComposerMentionItem {
  id: string;
  kind: ComposerMentionKind;
  label: string;
  detail?: string;
  /** Text inserted after "@"; defaults to label. */
  insertText?: string;
  resourceId?: string;
  path?: string;
}

export interface ComposerContextChipItem {
  id: string;
  label: string;
  kind?: "resource" | "file" | "goal";
  title?: string;
  removeLabel?: string;
  onRemove?: () => void;
}

interface CoachComposerProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onCancel?: () => void;
  density?: "default" | "compact";
  placeholder?: string;
  disabled?: boolean;
  submitDisabled?: boolean;
  busy?: boolean;
  /** The running reply is an agent loop: sending now steers it instead of queueing. */
  steerable?: boolean;
  /** A closed-book assessment is running: the input shows it and offers the answer. */
  closedBook?: boolean;
  onRevealAnswer?: () => void;
  /** The next send goes on a branch of the conversation, from this message. */
  branchDraft?: { excerpt: string } | null;
  onCancelBranch?: () => void;
  /** Unified context chips rendered inside the top tray of the capsule. */
  contextChips?: ComposerContextChipItem[];
  /**
   * Browser side panel: what the next message will carry from the page. A
   * staged selection is shown as a reference the learner can drop; the page
   * itself is a toggle.
   */
  pageContextCapsule?: {
    selection?: string;
    pageTitle?: string;
    includePage: boolean;
    onTogglePage: () => void;
    onDismissSelection: () => void;
  };
  busyLabel?: string;
  textareaId?: string;
  minRows?: number;
  submitLabel?: string;
  cancelLabel?: string;
  submitAriaLabel?: string;
  emptySubmitAriaLabel?: string;
  accessibilityLabel?: string;
  allowEmptySubmit?: boolean;
  inputReadOnly?: boolean;
  summary?: string;
  hintText?: string;
  shortcutHint?: string;
  leadingActions?: ComposerActionItem[];
  onAddMenuOpen?: () => void;
  secondaryActions?: ComposerSecondaryAction[];
  modeControl?: ComposerModeControl;
  showCharCount?: boolean;
  maxLength?: number;
  language?: ComposerLanguage;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  onNavigateHistory?: (direction: "previous" | "next") => boolean;
  accessory?: ReactNode;
  /**
   * The deck the input opened (skills for `$`, commands for `/`), described
   * the way the mention menu describes itself: the listbox id, and the option
   * the arrow keys are on. Absent while no deck is open.
   */
  accessoryPopup?: { id: string; activeOptionId?: string };
  /** Image attachments staged for the next send (paste / drop). */
  attachments?: MessageAttachment[];
  attachmentScope?: string;
  onAttachmentsChange?: (attachments: MessageAttachment[]) => void;
  attachmentsAvailable?: boolean;
  attachmentsUnavailableReason?: string;
  submitBlockedReason?: string;
  /** @-mention candidates: linked resources and workspace files. */
  mentionItems?: ComposerMentionItem[];
  onMentionSelect?: (item: ComposerMentionItem) => void;
  /** Optional queued-follow-ups strip rendered calmly above the input while streaming. */
  queueBanner?: ReactNode;
  /** Optional handler to enqueue the current draft while a stream is in flight. */
  onQueueSubmit?: () => void;
}

const COMPOSER_QUEUE_BUTTON_COPY: Record<
  ComposerLanguage,
  { ariaLabel: string; title: string }
> = {
  "zh-CN": { ariaLabel: "排队发送（完成后自动发出）", title: "排队发送（Enter）" },
  "en-US": { ariaLabel: "Queue message to send next", title: "Queue message (Enter)" },
  "es-ES": { ariaLabel: "Poner en cola para enviar después", title: "Enviar en cola (Enter)" },
  "fr-FR": { ariaLabel: "Mettre en file d'attente pour envoi suivant", title: "Mettre en file (Entrée)" },
  "de-DE": { ariaLabel: "Als Nächstes in Warteschlange senden", title: "In Warteschlange (Enter)" },
  "ja-JP": { ariaLabel: "キューに追加（返信完了後に送信）", title: "キュー送信（Enter）" },
  "ko-KR": { ariaLabel: "대기열에 추가 (완료 후 자동 전송)", title: "대기열 전송 (Enter)" },
  "pt-BR": { ariaLabel: "Enfileirar mensagem para enviar depois", title: "Enfileirar (Enter)" },
};

const COMPOSER_QUEUE_BUTTON_PARKED_COPY: Record<
  ComposerLanguage,
  { ariaLabel: string; title: string }
> = {
  "zh-CN": { ariaLabel: "排队发送（完成后自动发出）", title: "排队发送" },
  "en-US": { ariaLabel: "Queue message to send next", title: "Queue message" },
  "es-ES": { ariaLabel: "Poner en cola para enviar después", title: "Enviar en cola" },
  "fr-FR": { ariaLabel: "Mettre en file d'attente pour envoi suivant", title: "Mettre en file" },
  "de-DE": { ariaLabel: "Als Nächstes in Warteschlange senden", title: "In Warteschlange" },
  "ja-JP": { ariaLabel: "キューに追加（返信完了後に送信）", title: "キュー送信" },
  "ko-KR": { ariaLabel: "대기열에 추가 (완료 후 자동 전송)", title: "대기열 전송" },
  "pt-BR": { ariaLabel: "Enfileirar mensagem para enviar depois", title: "Enfileirar" },
};

export const COMPOSER_CLOSED_BOOK_COPY: Record<
  ComposerLanguage,
  { label: string; reveal: string; toggle: string; exit: string }
> = {
  "zh-CN": { label: "闭卷自测中 · 先凭记忆作答", reveal: "直接看答案", toggle: "闭卷自测", exit: "退出闭卷" },
  "en-US": { label: "Closed-book check — answer from memory", reveal: "Show answer", toggle: "Closed-book check", exit: "Exit closed-book" },
  "es-ES": { label: "Repaso a libro cerrado: responde de memoria", reveal: "Ver respuesta", toggle: "Evaluación a libro cerrado", exit: "Salir de libro cerrado" },
  "fr-FR": { label: "Interrogation à livre fermé — répondez de mémoire", reveal: "Voir la réponse", toggle: "Test à livre fermé", exit: "Quitter le livre fermé" },
  "de-DE": { label: "Geschlossener Test – antworte aus dem Gedächtnis", reveal: "Antwort anzeigen", toggle: "Geschlossener Test", exit: "Test beenden" },
  "ja-JP": { label: "閉巻テスト中 − 先に自分で答えてください", reveal: "答えを見る", toggle: "閉巻テスト", exit: "閉巻を終了" },
  "ko-KR": { label: "닫힌 책 평가 중 — 기억으로 답하세요", reveal: "정답 보기", toggle: "닫힌 책 테스트", exit: "닫힌 책 종료" },
  "pt-BR": { label: "Verificação a livro fechado — responda de memória", reveal: "Ver resposta", toggle: "Modo livro fechado", exit: "Sair do livro fechado" },
};

const PAGE_CONTEXT_COPY: Record<ComposerLanguage, { selection: string; page: string; dismiss: string }> = {
  "zh-CN": { selection: "引用当前选区（{n} 字）", page: "结合当前页面", dismiss: "取消引用选区" },
  "en-US": { selection: "Quote the selected passage ({n} chars)", page: "Use this page", dismiss: "Drop the selected passage" },
  "es-ES": { selection: "Citar el pasaje seleccionado ({n} caracteres)", page: "Usar esta página", dismiss: "Quitar el pasaje seleccionado" },
  "fr-FR": { selection: "Citer le passage sélectionné ({n} caractères)", page: "Utiliser cette page", dismiss: "Retirer le passage sélectionné" },
  "de-DE": { selection: "Auswahl zitieren ({n} Zeichen)", page: "Diese Seite verwenden", dismiss: "Auswahl entfernen" },
  "ja-JP": { selection: "選択した文章を引用（{n} 文字）", page: "このページを参照", dismiss: "選択した文章を外す" },
  "ko-KR": { selection: "선택한 문단 인용 ({n}자)", page: "이 페이지 사용", dismiss: "선택한 문단 제거" },
  "pt-BR": { selection: "Citar o trecho selecionado ({n} caracteres)", page: "Usar esta página", dismiss: "Remover o trecho selecionado" },
};

const COMPOSER_STEER_HINT_COPY: Record<ComposerLanguage, string> = {
  "zh-CN": "回答进行中 · 现在发送会直接插入并调整本轮回答",
  "en-US": "Reply in progress — sending now steers it",
  "es-ES": "Respuesta en curso: enviar ahora la reorienta",
  "fr-FR": "Réponse en cours : l’envoyer maintenant la réoriente",
  "de-DE": "Antwort läuft – senden steuert sie jetzt",
  "ja-JP": "回答中 · 今送るとこの回答に割り込めます",
  "ko-KR": "답변 진행 중 · 지금 보내면 이 답변을 바로 조정합니다",
  "pt-BR": "Resposta em andamento — enviar agora a reorienta",
};

export const CoachComposer = memo(function CoachComposer({
  value,
  onChange,
  onSubmit,
  onCancel,
  density = "default",
  placeholder,
  disabled = false,
  submitDisabled = false,
  busy = false,
  steerable = false,
  closedBook = false,
  onRevealAnswer,
  branchDraft,
  onCancelBranch,
  contextChips,
  pageContextCapsule,
  busyLabel,
  textareaId = "coach-composer",
  minRows = 1,
  submitLabel = "",
  cancelLabel,
  submitAriaLabel,
  emptySubmitAriaLabel,
  accessibilityLabel,
  allowEmptySubmit = false,
  inputReadOnly = false,
  summary,
  hintText,
  shortcutHint,
  leadingActions,
  onAddMenuOpen,
  secondaryActions,
  modeControl,
  showCharCount = true,
  maxLength = 32000,
  language = "zh-CN",
  onKeyDown,
  onNavigateHistory,
  accessory,
  accessoryPopup,
  attachments,
  onAttachmentsChange,
  attachmentScope = textareaId,
  attachmentsAvailable = true,
  attachmentsUnavailableReason,
  submitBlockedReason,
  mentionItems = [],
  onMentionSelect,
  queueBanner,
  onQueueSubmit,
}: CoachComposerProps) {
  const localizedCopy = composerLocaleCopy[language] ?? composerLocaleCopy["en-US"];
  const addCopy = composerAddCopy[language];
  const resolvedPlaceholder = placeholder ?? localizedCopy.placeholder;
  const resolvedBusyLabel = busyLabel ?? localizedCopy.busyLabel;
  const resolvedCancelLabel = cancelLabel ?? localizedCopy.cancelLabel;
  const resolvedAccessibilityLabel = accessibilityLabel ?? localizedCopy.accessibilityLabel;
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imComposingRef = useRef(false);
  const modeControlRef = useRef<HTMLDivElement | null>(null);
  const modeOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const plusControlRef = useRef<HTMLDivElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const plusOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const dragDepthRef = useRef(0);
  const sideButtonHandledRef = useRef<number | null>(null);
  const [showAttachmentCapabilityNote, setShowAttachmentCapabilityNote] = useState(false);
  const [previewAttachment, setPreviewAttachment] = useState<MessageAttachment | null>(null);
  const [isDragActive, setIsDragActive] = useState(false);
  const [isModeMenuOpen, setIsModeMenuOpen] = useState(false);
  const [isPlusMenuOpen, setIsPlusMenuOpen] = useState(false);
  const [mentionMenu, setMentionMenu] = useState<{
    start: number;
    query: string;
    activeIndex: number;
  } | null>(null);
  const filteredMentionItems = useMemo(() => {
    if (!mentionMenu) {
      return [];
    }
    const query = mentionMenu.query.trim().toLowerCase();
    return mentionItems
      .filter((item) => {
        if (!query) {
          return true;
        }
        return `${item.label} ${item.detail ?? ""} ${item.path ?? ""}`
          .toLowerCase()
          .includes(query);
      })
      .slice(0, 8);
  }, [mentionItems, mentionMenu]);
  const updateMentionFromCaret = useCallback(
    (nextValue: string, caret: number) => {
      if (mentionItems.length === 0) {
        setMentionMenu(null);
        return;
      }
      const beforeCaret = nextValue.slice(0, caret);
      const match = /(^|[\s\n])@([^\s@]*)$/.exec(beforeCaret);
      if (!match) {
        setMentionMenu(null);
        return;
      }
      setMentionMenu((current) => {
        const query = match[2];
        const start = caret - query.length - 1;
        const activeIndex =
          current && current.query === query && current.start === start
            ? current.activeIndex
            : 0;
        return { start, query, activeIndex };
      });
    },
    [mentionItems.length],
  );
  useEffect(() => {
    if (!mentionMenu) {
      return;
    }
    const handleOutside = (event: PointerEvent) => {
      const frame = textareaRef.current?.closest(".composer__frame");
      const target = event.target;
      if (frame && target instanceof Node && frame.contains(target)) {
        return;
      }
      setMentionMenu(null);
    };
    document.addEventListener("pointerdown", handleOutside, true);
    return () => document.removeEventListener("pointerdown", handleOutside, true);
  }, [mentionMenu]);

  const selectMention = useCallback(
    (item: ComposerMentionItem) => {
      if (!mentionMenu) {
        return;
      }
      const token = (item.insertText ?? item.label).trim();
      if (!token) {
        return;
      }
      const before = value.slice(0, mentionMenu.start);
      const after = value.slice(mentionMenu.start + 1 + mentionMenu.query.length);
      const inserted = `@${token} `;
      onChange(`${before}${inserted}${after}`.slice(0, maxLength));
      onMentionSelect?.(item);
      setMentionMenu(null);
      const nextCaret = before.length + inserted.length;
      window.requestAnimationFrame(() => {
        textareaRef.current?.focus();
        textareaRef.current?.setSelectionRange(nextCaret, nextCaret);
      });
    },
    [maxLength, mentionMenu, onMentionSelect, onChange, value],
  );
  const compactMode = density === "compact";
  const isTextareaDisabled = disabled;
  const attachmentsEnabled = Boolean(onAttachmentsChange) && !inputReadOnly;
  const attachmentsInteractive = attachmentsEnabled && attachmentsAvailable;
  const stagedAttachments = attachments ?? [];
  const attachmentCapabilityText = attachmentsEnabled && !attachmentsInteractive
    ? attachmentsUnavailableReason?.trim() ||
      localizedCopy.attachmentCapability
    : "";
  const attachmentCapabilityNoteId = `${textareaId}-attachment-capability-note`;
  const submitBlockedReasonId = `${textareaId}-submit-blocked-reason`;
  const composerStatusId = `${textareaId}-status`;
  const revealAttachmentCapabilityNote = useCallback(() => {
    setShowAttachmentCapabilityNote(true);
  }, []);

  useEffect(() => {
    if (attachmentsInteractive) {
      setShowAttachmentCapabilityNote(false);
    }
  }, [attachmentsInteractive]);

  const imageStaging = useImageAttachmentStaging({
    scope: attachmentScope, language, attachments: stagedAttachments,
    onChange: onAttachmentsChange,
  });
  const handleAttachFiles = useCallback(async (files: FileList | File[]) => {
    if (attachmentsInteractive && onAttachmentsChange) await imageStaging.stage(files);
  }, [attachmentsInteractive, onAttachmentsChange, imageStaging.stage]);

  const handlePaste = useCallback(
    (event: ClipboardEvent<HTMLTextAreaElement>) => {
      const images = extractClipboardImageFiles(event.clipboardData);
      if (images.length === 0) return;
      if (!attachmentsInteractive || !onAttachmentsChange) {
        revealAttachmentCapabilityNote();
        return;
      }
      event.preventDefault();
      void handleAttachFiles(images);
    },
    [attachmentsInteractive, onAttachmentsChange, handleAttachFiles, revealAttachmentCapabilityNote],
  );

  const handleDragEnter = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!Array.from(event.dataTransfer.types).includes("Files")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current += 1;
      if (attachmentsEnabled) {
        setIsDragActive(true);
      }
    },
    [attachmentsEnabled],
  );

  const handleDragOver = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!Array.from(event.dataTransfer.types).includes("Files")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = attachmentsInteractive ? "copy" : "none";
    },
    [attachmentsInteractive],
  );

  const handleDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    if (!Array.from(event.dataTransfer.types).includes("Files")) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDragActive(false);
    }
  }, []);

  const handleDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      if (!Array.from(event.dataTransfer.types).includes("Files")) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      dragDepthRef.current = 0;
      setIsDragActive(false);
      if (!attachmentsInteractive || !onAttachmentsChange) {
        revealAttachmentCapabilityNote();
        return;
      }
      void handleAttachFiles(event.dataTransfer.files);
      textareaRef.current?.focus();
    },
    [attachmentsInteractive, onAttachmentsChange, handleAttachFiles, revealAttachmentCapabilityNote],
  );

  const handleRemoveAttachment = useCallback(
    (id: string) => {
      if (!onAttachmentsChange) return;
      imageStaging.clearError();
      onAttachmentsChange(stagedAttachments.filter((item) => item.id !== id));
    },
    [onAttachmentsChange, stagedAttachments, imageStaging.clearError],
  );
  const areActionsDisabled = disabled;
  const trimmedValue = value.trim();
  const hasSubmissionContent = trimmedValue.length > 0 || stagedAttachments.length > 0;
  const hasSubmissionPermission = allowEmptySubmit || hasSubmissionContent;
  const isSubmitDisabled = imageStaging.busy || submitDisabled || !hasSubmissionPermission;
  const canSubmit = !disabled && !busy && !isSubmitDisabled;
  const canSteerWhileBusy = Boolean(
    busy && steerable && !disabled && !isSubmitDisabled && trimmedValue.length > 0 && stagedAttachments.length === 0,
  );
  const canQueueWhileBusy = Boolean(busy && !disabled && onQueueSubmit && hasSubmissionContent && !imageStaging.busy && !submitDisabled);
  const sendState = busy ? "streaming" : submitDisabled ? "blocked" : hasSubmissionPermission ? "ready" : "idle";
  const resolvedSummary = summary?.trim() ? summary : undefined;
  const resolvedHintText = hintText?.trim() ? hintText : undefined;
  const primaryHelperText = busy ? "" : resolvedSummary ?? resolvedHintText;
  const resolvedShortcutHint = !busy && shortcutHint?.trim() ? shortcutHint : undefined;
  const resolvedSecondaryActions = secondaryActions ?? [];
  const plusMenuActions: ComposerActionItem[] = [
    ...(attachmentsEnabled ? [{
      id: "image-attachment",
      label: addCopy.attachment,
      icon: <AttachmentIcon size={16} />,
      onClick: () => {
        if (attachmentsInteractive) imageInputRef.current?.click();
        else revealAttachmentCapabilityNote();
      },
    }] : []),
    ...(leadingActions ?? []),
  ];
  const hasPlusMenu = plusMenuActions.length > 0;
  const hasSecondaryActions = resolvedSecondaryActions.length > 0;
  const selectedModeOption = modeControl?.options.find((option) => option.value === modeControl.value) ?? modeControl?.options[0];
  const modeMenuId = `${modeControl?.id ?? textareaId}-menu`;
  const plusMenuId = `${textareaId}-plus-menu`;
  const mentionMenuId = `${textareaId}-mention-menu`;
  // The option the mention menu highlights is the one the textarea points at;
  // the two can disagree for a render when the filtered list shrinks.
  const activeMentionIndex = mentionMenu
    ? Math.min(mentionMenu.activeIndex, filteredMentionItems.length - 1)
    : -1;
  const activeMentionOptionId =
    activeMentionIndex >= 0 ? `${mentionMenuId}-option-${activeMentionIndex}` : undefined;
  // The mention menu owns the arrow keys while it has candidates; an empty one
  // leaves them to whichever deck the draft opened, so the popup the input
  // announces is always the popup the keys drive.
  const mentionOwnsKeyboard = Boolean(mentionMenu) && filteredMentionItems.length > 0;
  const comboboxPopupId =
    mentionOwnsKeyboard || !accessoryPopup
      ? mentionMenu
        ? mentionMenuId
        : undefined
      : accessoryPopup.id;
  const comboboxActiveOptionId =
    mentionOwnsKeyboard || !accessoryPopup ? activeMentionOptionId : accessoryPopup.activeOptionId;
  const comboboxExpanded = Boolean(mentionMenu) || Boolean(accessoryPopup);
  const plusMenuAriaLabel = addCopy.heading;
  const showToolbarDivider = false;
  const steerHint = steerable && busy && hasSubmissionContent
    ? (COMPOSER_STEER_HINT_COPY[language] ?? COMPOSER_STEER_HINT_COPY["en-US"])
    : "";
  const showSteerHint = steerHint.length > 0;
  const queueButtonCopy = steerable
    ? (COMPOSER_QUEUE_BUTTON_PARKED_COPY[language] ?? COMPOSER_QUEUE_BUTTON_PARKED_COPY["en-US"])
    : (COMPOSER_QUEUE_BUTTON_COPY[language] ?? COMPOSER_QUEUE_BUTTON_COPY["en-US"]);
  const showHelperText = Boolean(
    resolvedSummary ||
      (resolvedHintText && trimmedValue.length > 0 && trimmedValue.length < 24) ||
      (resolvedShortcutHint && trimmedValue.length === 0),
  );
  const classes = [
    "composer",
    compactMode ? "composer--compact" : "",
    primaryHelperText || resolvedShortcutHint || showSteerHint ? "composer--with-helper" : "composer--quiet",
    hasPlusMenu ? "composer--with-leading-actions" : "",
    hasSecondaryActions ? "composer--with-secondary-actions" : "",
  ]
    .filter(Boolean)
    .join(" ");
  const submitButtonLabel =
    submitAriaLabel?.trim() || accessibilityLabel?.trim() || submitLabel?.trim() || localizedCopy.submitLabel;
  const emptySubmitLabel = emptySubmitAriaLabel?.trim() || localizedCopy.emptySubmitLabel;
  const blockedSubmitLabel = localizedCopy.blockedSubmitLabel;
  const resolvedSubmitButtonLabel = busy && !canSteerWhileBusy
    ? resolvedBusyLabel
    : submitDisabled && hasSubmissionContent
      ? blockedSubmitLabel
      : !hasSubmissionPermission
        ? emptySubmitLabel
        : submitButtonLabel;
  const attachmentCountLabel = localizedCopy.attachmentCount(stagedAttachments.length);
  const resolvedSubmitBlockedReason = submitBlockedReason?.trim() || "";
  const composerStatusText = busy
    ? resolvedBusyLabel
    : submitDisabled && hasSubmissionContent
      ? resolvedSubmitBlockedReason || blockedSubmitLabel
      : showAttachmentCapabilityNote
        ? attachmentCapabilityText
        : "";
  const charCount = value.length;
  const isNearLimit = charCount >= maxLength * 0.9;
  const dropPromptText = attachmentsInteractive ? localizedCopy.dropToAttach : localizedCopy.imageUnavailable;
  const hasContextChips = Boolean(contextChips && contextChips.length > 0);
  const hasPageContext = Boolean(pageContextCapsule && (pageContextCapsule.selection || pageContextCapsule.pageTitle));

  const focusModeOption = useCallback((index: number) => {
    modeOptionRefs.current[index]?.focus();
  }, []);

  const openModeMenu = useCallback(
    (focusIndex?: number) => {
      if (!modeControl || modeControl.disabled || areActionsDisabled) {
        return;
      }
      const selectedIndex = modeControl.options.findIndex((option) => option.value === modeControl.value);
      const nextIndex = focusIndex ?? Math.max(0, selectedIndex);
      setIsPlusMenuOpen(false);
      setIsModeMenuOpen(true);
      window.requestAnimationFrame(() => focusModeOption(nextIndex));
    },
    [areActionsDisabled, focusModeOption, modeControl],
  );

  const closeModeMenu = useCallback((restoreFocus = false) => {
    setIsModeMenuOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        modeControlRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      });
    }
  }, []);

  const handleModeOptionSelect = useCallback(
    (value: string) => {
      if (!modeControl) {
        return;
      }
      modeControl.onChange(value);
      closeModeMenu(true);
    },
    [closeModeMenu, modeControl],
  );

  const handleModeTriggerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (!modeControl || event.key === "Tab") {
        return;
      }
      if (event.key === "Escape") {
        closeModeMenu();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        const selectedIndex = modeControl.options.findIndex((option) => option.value === modeControl.value);
        const lastIndex = Math.max(0, modeControl.options.length - 1);
        const targetIndex =
          event.key === "ArrowUp"
            ? Math.max(0, selectedIndex - 1)
            : event.key === "End"
              ? lastIndex
              : event.key === "Home"
                ? 0
                : Math.min(lastIndex, selectedIndex + 1);
        openModeMenu(targetIndex);
      }
    },
    [closeModeMenu, modeControl, openModeMenu],
  );

  const handleModeMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (!modeControl) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeModeMenu(true);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        return;
      }
      event.preventDefault();
      const currentIndex = modeOptionRefs.current.findIndex((element) => element === document.activeElement);
      const lastIndex = Math.max(0, modeControl.options.length - 1);
      const nextIndex =
        event.key === "ArrowUp"
          ? Math.max(0, currentIndex - 1)
          : event.key === "End"
            ? lastIndex
            : event.key === "Home"
              ? 0
              : Math.min(lastIndex, currentIndex + 1);
      focusModeOption(nextIndex);
    },
    [closeModeMenu, focusModeOption, modeControl],
  );

  useEffect(() => {
    if (!isModeMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (!modeControlRef.current?.contains(event.target as Node)) {
        closeModeMenu();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [closeModeMenu, isModeMenuOpen]);

  useEffect(() => {
    if (!modeControl || modeControl.disabled || areActionsDisabled) {
      setIsModeMenuOpen(false);
    }
  }, [areActionsDisabled, modeControl?.disabled, modeControl?.id]);

  const focusPlusOption = useCallback((index: number, step: number) => {
    const options = plusOptionRefs.current;
    for (let cursor = index; cursor >= 0 && cursor < options.length; cursor += step) {
      const option = options[cursor];
      if (option && !option.disabled) {
        option.focus();
        return;
      }
    }
  }, []);

  const openPlusMenu = useCallback(
    (fromEnd = false) => {
      if (!hasPlusMenu || areActionsDisabled) {
        return;
      }
      onAddMenuOpen?.();
      setMentionMenu(null);
      setIsModeMenuOpen(false);
      setIsPlusMenuOpen(true);
      window.requestAnimationFrame(() => focusPlusOption(fromEnd ? plusMenuActions.length - 1 : 0, fromEnd ? -1 : 1));
    },
    [areActionsDisabled, focusPlusOption, hasPlusMenu, onAddMenuOpen, plusMenuActions.length],
  );

  const closePlusMenu = useCallback((restoreFocus = false) => {
    setIsPlusMenuOpen(false);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        plusControlRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
      });
    }
  }, []);

  const handlePlusOptionSelect = useCallback(
    (action: ComposerActionItem) => {
      if (action.disabled) {
        return;
      }
      action.onClick?.();
      if (action.opensSurface) {
        // The surface that just opened moves focus into itself and hands it
        // back to whatever held it when it opened. Park focus on the trigger
        // now, while this row is still mounted, so the hand-back lands there.
        plusControlRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
        closePlusMenu(false);
        return;
      }
      closePlusMenu(!action.focusComposer);
      if (action.focusComposer) window.requestAnimationFrame(() => textareaRef.current?.focus());
    },
    [closePlusMenu],
  );

  const handlePlusTriggerKeyDown = useCallback(
    (event: KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === "Tab") {
        return;
      }
      if (event.key === "Escape") {
        closePlusMenu();
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp" || event.key === "Home" || event.key === "End") {
        event.preventDefault();
        openPlusMenu(event.key === "ArrowUp" || event.key === "End");
      }
    },
    [closePlusMenu, openPlusMenu],
  );

  const handlePlusMenuKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePlusMenu(true);
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        return;
      }
      event.preventDefault();
      const currentIndex = plusOptionRefs.current.findIndex((element) => element === document.activeElement);
      const backwards = event.key === "ArrowUp" || event.key === "End";
      const nextIndex =
        event.key === "ArrowUp"
          ? currentIndex - 1
          : event.key === "End"
            ? plusMenuActions.length - 1
            : event.key === "Home"
              ? 0
              : currentIndex + 1;
      focusPlusOption(nextIndex, backwards ? -1 : 1);
    },
    [closePlusMenu, focusPlusOption, plusMenuActions],
  );

  useEffect(() => {
    if (!isPlusMenuOpen) {
      return;
    }
    const handlePointerDown = (event: PointerEvent) => {
      if (!plusControlRef.current?.contains(event.target as Node)) {
        closePlusMenu();
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [closePlusMenu, isPlusMenuOpen]);

  useEffect(() => {
    if (!hasPlusMenu || areActionsDisabled) {
      setIsPlusMenuOpen(false);
    }
  }, [areActionsDisabled, hasPlusMenu]);

  const handleCompositionStart = useCallback(() => {
    imComposingRef.current = true;
  }, []);
  const handleCompositionEnd = useCallback(() => {
    window.setTimeout(() => {
      imComposingRef.current = false;
    }, 0);
  }, []);

  useEffect(() => {
    if (!previewAttachment) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); setPreviewAttachment(null); }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [previewAttachment]);

  const handleTextareaKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229 || imComposingRef.current) {
        // Never preventDefault on IME composition Enter: macOS/Windows CJK IMEs
        // use Enter to commit raw Latin characters (e.g. `RoPE`, `datasets.py`).
        // Skipping onKeyDown here is enough to keep the form from submitting.
        return;
      }
      if (event.key === "Escape") {
        if (previewAttachment) {
          event.preventDefault();
          setPreviewAttachment(null);
          return;
        }
        if (mentionMenu) {
          event.preventDefault();
          setMentionMenu(null);
          return;
        }
        if (busy && onCancel && !isPlusMenuOpen && !isModeMenuOpen && !accessoryPopup) {
          event.preventDefault();
          onCancel();
          return;
        }
      }
      if (mentionMenu) {
        if (filteredMentionItems.length > 0) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const delta = event.key === "ArrowDown" ? 1 : -1;
            setMentionMenu((current) =>
              current
                ? {
                    ...current,
                    activeIndex:
                      (current.activeIndex + delta + filteredMentionItems.length) %
                      filteredMentionItems.length,
                  }
                : current,
            );
            return;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            event.preventDefault();
            selectMention(
              filteredMentionItems[
                Math.min(mentionMenu.activeIndex, filteredMentionItems.length - 1)
              ],
            );
            return;
          }
        }
      }
      onKeyDown?.(event);
      if (
        event.defaultPrevented ||
        !onNavigateHistory ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }

      const textarea = event.currentTarget;
      const hasCollapsedCaret = textarea.selectionStart === textarea.selectionEnd;
      const atStart = hasCollapsedCaret && textarea.selectionStart === 0;
      const atEnd = hasCollapsedCaret && textarea.selectionEnd === textarea.value.length;
      const direction = event.key === "ArrowUp" && atStart
        ? "previous"
        : event.key === "ArrowDown" && atEnd
          ? "next"
          : undefined;

      if (direction && onNavigateHistory(direction)) {
        event.preventDefault();
      }
    },
    [
      accessoryPopup,
      busy,
      filteredMentionItems,
      isModeMenuOpen,
      isPlusMenuOpen,
      mentionMenu,
      onCancel,
      onKeyDown,
      onNavigateHistory,
      previewAttachment,
      selectMention,
    ],
  );

  const navigateWithSideButton = useCallback(
    (button: number) => {
      if (!onNavigateHistory || (button !== 3 && button !== 4)) {
        return;
      }
      onNavigateHistory(button === 3 ? "previous" : "next");
      textareaRef.current?.focus();
    },
    [onNavigateHistory],
  );

  const handleComposerMouseDown = useCallback(
    (event: MouseEvent<HTMLFormElement>) => {
      if (event.button !== 3 && event.button !== 4) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      sideButtonHandledRef.current = event.button;
      navigateWithSideButton(event.button);
    },
    [navigateWithSideButton],
  );

  const handleComposerAuxClick = useCallback(
    (event: MouseEvent<HTMLFormElement>) => {
      if (event.button !== 3 && event.button !== 4) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (sideButtonHandledRef.current === event.button) {
        sideButtonHandledRef.current = null;
        return;
      }
      navigateWithSideButton(event.button);
    },
    [navigateWithSideButton],
  );

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) {
      return;
    }

    const computedStyle = window.getComputedStyle(textarea);
    const lineHeight = Number.parseFloat(computedStyle.lineHeight) || 21;
    const padTop = Number.parseFloat(computedStyle.paddingTop) || 0;
    const padBottom = Number.parseFloat(computedStyle.paddingBottom) || 0;
    const minHeight = Math.max(
      Math.round(lineHeight * minRows) + padTop + padBottom,
      26,
    );
    const maxHeight = Math.max(minHeight, compactMode ? 156 : 220);

    textarea.style.height = "0px";
    const contentHeight = textarea.scrollHeight;
    const nextHeight = Math.min(Math.max(contentHeight, minHeight), maxHeight);
    textarea.style.height = `${nextHeight}px`;
    textarea.style.overflowY = contentHeight > maxHeight ? "auto" : "hidden";
    if (contentHeight <= maxHeight) {
      textarea.scrollTop = 0;
    }
  }, [compactMode, value, minRows]);

  return (
    <form
      className={classes}
      aria-busy={busy}
      data-send-state={sendState}
      data-drop-state={isDragActive ? "active" : undefined}
      onAuxClick={handleComposerAuxClick}
      onMouseDown={handleComposerMouseDown}
      onSubmit={(event) => {
        event.preventDefault();
        if (imComposingRef.current) {
          return;
        }
        if (canSubmit || canSteerWhileBusy) {
          onSubmit();
        }
      }}
    >
      {accessory ? <div className="composer__accessory">{accessory}</div> : null}
      {attachmentsInteractive ? (
        <input
          ref={imageInputRef}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            const files = Array.from(event.currentTarget.files ?? []);
            event.currentTarget.value = "";
            if (files.length) void handleAttachFiles(files);
          }}
        />
      ) : null}

      <label className="sr-only" htmlFor={textareaId}>
        {resolvedAccessibilityLabel}
      </label>
      <span className="sr-only" id={composerStatusId} aria-live="polite">
        {composerStatusText}
      </span>
      {imageStaging.error ? <SystemState kind="recoverable-error" title={imageStaging.error} /> : null}
      {attachmentsEnabled && showAttachmentCapabilityNote && attachmentCapabilityText ? (
        <div className="composer__capability-note" id={attachmentCapabilityNoteId} role="status">
          <AttachmentIcon size={14} />
          <span>{attachmentCapabilityText}</span>
        </div>
      ) : null}
      {stagedAttachments.length > 0 && resolvedSubmitBlockedReason ? (
        <div className="composer__capability-note" id={submitBlockedReasonId} role="status">
          <AttachmentIcon size={14} />
          <span>{resolvedSubmitBlockedReason}</span>
        </div>
      ) : null}
      <div className="composer__body">
        {queueBanner}
        <div
          className={`composer__frame ${showCharCount ? "composer__frame--with-count" : ""} ${
            isDragActive ? "composer__frame--drop-target" : ""
          } ${isDragActive && !attachmentsInteractive ? "composer__frame--drop-unavailable" : ""
          } ${closedBook ? "composer__frame--closed-book" : ""}`.trim()}
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {hasPageContext || hasContextChips ? (
            <div className="composer__page-context composer__context-tray" data-testid={hasPageContext ? "composer-page-context" : "composer-context-tray"}>
              {pageContextCapsule?.selection ? (
                <>
                  <span className="composer__page-context-chip composer__page-context-chip--on">
                    {(PAGE_CONTEXT_COPY[language] ?? PAGE_CONTEXT_COPY["en-US"]).selection.replace(
                      "{n}",
                      String(pageContextCapsule.selection.length),
                    )}
                  </span>
                  <button
                    type="button"
                    className="composer__page-context-dismiss"
                    aria-label={(PAGE_CONTEXT_COPY[language] ?? PAGE_CONTEXT_COPY["en-US"]).dismiss}
                    title={(PAGE_CONTEXT_COPY[language] ?? PAGE_CONTEXT_COPY["en-US"]).dismiss}
                    onClick={pageContextCapsule.onDismissSelection}
                  >
                    ×
                  </button>
                </>
              ) : null}
              {hasPageContext && pageContextCapsule ? (() => {
                const rawTitle = pageContextCapsule.pageTitle?.trim() || "";
                const shortPageTitle = rawTitle.length > 26 ? `${rawTitle.slice(0, 25)}…` : rawTitle;
                return (
                  <button
                    type="button"
                    className={`composer__page-context-chip composer__page-context-toggle ${
                      pageContextCapsule.includePage ? "composer__page-context-chip--on" : ""
                    }`.trim()}
                    title={rawTitle || undefined}
                    aria-pressed={pageContextCapsule.includePage}
                    onClick={pageContextCapsule.onTogglePage}
                  >
                    <span>{(PAGE_CONTEXT_COPY[language] ?? PAGE_CONTEXT_COPY["en-US"]).page}</span>
                    {shortPageTitle ? (
                      <span className="composer__page-context-title"> · {shortPageTitle}</span>
                    ) : null}
                  </button>
                );
              })() : null}
              {contextChips?.map((chip) => (
                <span
                  key={chip.id}
                  className={`composer__page-context-chip composer__page-context-chip--on composer__context-pill${
                    chip.kind ? ` composer__context-pill--${chip.kind}` : ""
                  }`}
                  title={chip.title ?? chip.label}
                  data-context-chip-kind={chip.kind}
                >
                  <span className="composer__context-pill-label">{chip.label}</span>
                  {chip.onRemove ? (
                    <button
                      type="button"
                      className="composer__page-context-dismiss composer__context-pill-remove"
                      aria-label={chip.removeLabel ?? chip.label}
                      title={chip.removeLabel ?? chip.label}
                      onClick={chip.onRemove}
                    >
                      ×
                    </button>
                  ) : null}
                </span>
              ))}
            </div>
          ) : null}
          {branchDraft ? (
            <div className="composer__branch" role="status" data-testid="composer-branch">
              <span className="composer__branch-label">
                {branchCopy(language, "composerBanner", { excerpt: branchDraft.excerpt })}
              </span>
              {onCancelBranch ? (
                <button
                  type="button"
                  className="composer__branch-cancel button button--ghost button--compact"
                  data-testid="composer-branch-cancel"
                  onClick={onCancelBranch}
                >
                  {branchCopy(language, "cancel")}
                </button>
              ) : null}
            </div>
          ) : null}
          {closedBook ? (
            <div className="composer__closed-book" role="status" data-testid="composer-closed-book">
              <span className="composer__closed-book-label">
                {(COMPOSER_CLOSED_BOOK_COPY[language] ?? COMPOSER_CLOSED_BOOK_COPY["en-US"]).label}
              </span>
              {onRevealAnswer ? (
                <button
                  type="button"
                  className="composer__closed-book-reveal button button--ghost button--compact"
                  onClick={onRevealAnswer}
                >
                  {(COMPOSER_CLOSED_BOOK_COPY[language] ?? COMPOSER_CLOSED_BOOK_COPY["en-US"]).reveal}
                </button>
              ) : null}
            </div>
          ) : null}
          {mentionMenu ? (
            <div className="composer__mention-menu">
              {/* A listbox owns options and nothing else: the "no match" text
                  is a sibling of it, not its content. */}
              <div
                className="composer__mention-list"
                id={mentionMenuId}
                role="listbox"
                aria-label={localizedCopy.mentionMenu}
              >
                {filteredMentionItems.map((item, index) => (
                  <button
                    key={item.id}
                    id={`${mentionMenuId}-option-${index}`}
                    type="button"
                    role="option"
                    aria-selected={index === mentionMenu.activeIndex}
                    // Focus stays in the textarea; aria-activedescendant
                    // points at the active option, so options are not tab stops.
                    tabIndex={-1}
                    className={`composer__mention-item${
                      index === mentionMenu.activeIndex
                        ? " composer__mention-item--active"
                        : ""
                    }`}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseEnter={() =>
                      setMentionMenu((current) =>
                        current ? { ...current, activeIndex: index } : current,
                      )
                    }
                    onClick={() => selectMention(item)}
                  >
                    {item.kind !== "context" ? <span className="composer__mention-kind">
                      {item.kind === "resource"
                        ? localizedCopy.mentionResource
                        : localizedCopy.mentionFile}
                    </span> : null}
                    <span className="composer__mention-label">{item.label}</span>
                    {item.detail ? (
                      <span className="composer__mention-detail">{item.detail}</span>
                    ) : null}
                  </button>
                ))}
              </div>
              {filteredMentionItems.length === 0 ? (
                <div className="composer__mention-empty">{localizedCopy.mentionEmpty}</div>
              ) : null}
            </div>
          ) : null}
          <textarea
            ref={textareaRef}
            id={textareaId}
            value={value}
            rows={minRows}
            disabled={isTextareaDisabled}
            readOnly={inputReadOnly}
            role="combobox"
            aria-expanded={comboboxExpanded}
            aria-haspopup="listbox"
            aria-autocomplete="list"
            aria-controls={comboboxPopupId}
            aria-activedescendant={comboboxActiveOptionId}
            aria-describedby={[
              composerStatusId,
              showAttachmentCapabilityNote ? attachmentCapabilityNoteId : "",
              stagedAttachments.length > 0 && resolvedSubmitBlockedReason ? submitBlockedReasonId : "",
            ]
              .filter(Boolean)
              .join(" ")}
            placeholder={resolvedPlaceholder}
            onChange={(event) => {
              const nextValue = event.target.value.slice(0, maxLength);
              onChange(nextValue);
              updateMentionFromCaret(
                nextValue,
                event.target.selectionStart ?? nextValue.length,
              );
            }}
            onKeyDown={handleTextareaKeyDown}
            onCompositionStart={handleCompositionStart}
            onCompositionEnd={handleCompositionEnd}
            onPaste={attachmentsEnabled ? handlePaste : undefined}
          />
          {attachmentsEnabled && stagedAttachments.length > 0 ? (
            <div className="composer__attachments" aria-label={attachmentCountLabel} aria-live="polite">
              {stagedAttachments.map((attachment) => {
                const thumbSrc =
                  attachment.kind === "image" ? formatImageAttachmentDataUrl(attachment) : undefined;
                return (
                  <span
                    key={attachment.id}
                    className={`composer__attachment-chip${thumbSrc ? " composer__attachment-chip--thumb" : ""}`}
                    title={`${attachment.name ?? attachment.id} (${attachment.mimeType})`}
                  >
                    {thumbSrc ? (
                      <button
                        type="button"
                        className="composer__attachment-preview-trigger"
                        aria-label={attachment.name ?? localizedCopy.image}
                        onClick={() => setPreviewAttachment(attachment)}
                      >
                        <img
                          src={thumbSrc}
                          alt={attachment.name ?? localizedCopy.image}
                          className="composer__attachment-thumb"
                        />
                      </button>
                    ) : (
                      <span className="composer__attachment-icon" aria-hidden="true">
                        <AttachmentIcon size={12} />
                      </span>
                    )}
                    <span className="composer__attachment-label">
                      {attachment.name ?? localizedCopy.image}
                    </span>
                    <button
                      type="button"
                      className="composer__attachment-remove"
                      aria-label={localizedCopy.removeAttachment}
                      onClick={() => {
                        if (previewAttachment?.id === attachment.id) {
                          setPreviewAttachment(null);
                        }
                        handleRemoveAttachment(attachment.id);
                      }}
                      disabled={isTextareaDisabled}
                    >
                      <CloseIcon size={12} />
                    </button>
                  </span>
                );
              })}
            </div>
          ) : null}
          {previewAttachment && previewAttachment.dataBase64 ? (
            <div
              className="composer__attachment-lightbox"
              role="dialog"
              aria-modal="true"
              aria-label={previewAttachment.name ?? localizedCopy.image}
              onClick={() => setPreviewAttachment(null)}
            >
              <div
                className="composer__attachment-lightbox-card"
                onClick={(event) => event.stopPropagation()}
              >
                <div className="composer__attachment-lightbox-header">
                  <span className="composer__attachment-lightbox-name">
                    {previewAttachment.name ?? localizedCopy.image}
                  </span>
                  <button
                    type="button"
                    className="composer__attachment-remove"
                    aria-label={messageRichContentCopy(language, "关闭预览")}
                    onClick={() => setPreviewAttachment(null)}
                  >
                    <CloseIcon size={14} />
                  </button>
                </div>
                <img
                  src={formatImageAttachmentDataUrl(previewAttachment) ?? ""}
                  alt={previewAttachment.name ?? localizedCopy.image}
                  className="composer__attachment-lightbox-img"
                />
              </div>
            </div>
          ) : null}
          {isDragActive ? (
            <div
              className={`composer__drop-prompt ${
                !attachmentsInteractive ? "composer__drop-prompt--unavailable" : ""
              }`.trim()}
              role="status"
              aria-live="polite"
            >
              <span className="composer__drop-prompt-pulse" aria-hidden="true" />
              <span>{dropPromptText}</span>
            </div>
          ) : null}
          {showCharCount && isNearLimit && (
            <span
              className={`composer__char-count ${isNearLimit ? "composer__char-count--near-limit" : ""}`}
              // The count only exists near the limit, and that is exactly when
              // a learner needs to hear it: a polite live region says so
              // without taking focus away from the text.
              role="status"
            >
              {charCount}/{maxLength}
            </span>
          )}
        </div>
      </div>
      <div className="composer__footer">
        {showSteerHint ? (
          <div className="composer__summary" data-testid="composer-steer-hint">
            <span className="composer__summary-main">
              <span className="composer__hint">{steerHint}</span>
            </span>
          </div>
        ) : null}
        {showHelperText ? (
          <div className="composer__summary" aria-live={busy ? "polite" : undefined}>
            <span className="composer__summary-main">
              {(resolvedSummary || (resolvedHintText && trimmedValue.length > 0)) && primaryHelperText ? (
                <span className="composer__hint" title={resolvedHintText ?? primaryHelperText}>
                  {primaryHelperText}
                </span>
              ) : null}
            </span>
            {resolvedShortcutHint && trimmedValue.length === 0 ? (
              <span className="composer__shortcut" title={resolvedShortcutHint}>
                {resolvedShortcutHint}
              </span>
            ) : null}
          </div>
        ) : (
          <div className="composer__summary composer__summary--quiet" aria-hidden="true" />
        )}

        <div className="composer__actions">
          {hasPlusMenu ? (
            <div className="composer__leading-actions">
              <div className="composer__plus-control" ref={plusControlRef} onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) closePlusMenu();
              }}>
                <button
                  aria-controls={isPlusMenuOpen ? plusMenuId : undefined}
                  aria-expanded={isPlusMenuOpen}
                  aria-haspopup="menu"
                  aria-label={plusMenuAriaLabel}
                  className={`icon-button composer-plus-control__trigger ${
                    isPlusMenuOpen ? "is-open" : ""
                  }`.trim()}
                  disabled={areActionsDisabled}
                  onClick={() => {
                    if (isPlusMenuOpen) {
                      closePlusMenu();
                      return;
                    }
                    openPlusMenu();
                  }}
                  onKeyDown={handlePlusTriggerKeyDown}
                  title={plusMenuAriaLabel}
                  type="button"
                >
                  <span className="icon-button__glyph" aria-hidden="true">
                    <PlusIcon size={16} />
                  </span>
                </button>
                {isPlusMenuOpen ? (
                  <div
                    aria-label={plusMenuAriaLabel}
                    className="composer-mode-menu composer-plus-menu"
                    id={plusMenuId}
                    onKeyDown={handlePlusMenuKeyDown}
                    role="menu"
                  >
                    <div className="composer-plus-menu__heading" aria-hidden="true">{addCopy.heading}</div>
                    {plusMenuActions.map((action, index) => {
                      const isActive = Boolean(action.active);
                      return (
                        <div key={action.id} role="none">
                          {action.group && action.group !== plusMenuActions[index - 1]?.group ? (
                            <div className="composer-plus-menu__heading" aria-hidden="true">{action.group}</div>
                          ) : null}
                          <button
                            aria-checked={action.active === undefined ? undefined : isActive}
                            className={`composer-mode-menu__option composer-plus-menu__option ${
                              isActive ? "is-active" : ""
                            }`}
                            disabled={action.disabled || areActionsDisabled}
                            onClick={() => handlePlusOptionSelect(action)}
                            ref={(element) => {
                              plusOptionRefs.current[index] = element;
                            }}
                            role={action.active === undefined ? "menuitem" : "menuitemcheckbox"}
                            tabIndex={-1}
                            type="button"
                          >
                            <span className="composer-plus-menu__icon" aria-hidden="true">{action.icon}</span>
                            <span className="composer-mode-menu__copy">
                              <strong>{action.label}</strong>
                              {action.description ? <span>{action.description}</span> : null}
                            </span>
                            {isActive ? <span className="composer-mode-menu__state" aria-hidden="true"><CheckMarkIcon size={16} /></span> : null}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {modeControl ? (
            <div className="composer__mode-control" ref={modeControlRef}>
              <button
                aria-controls={isModeMenuOpen ? modeMenuId : undefined}
                aria-expanded={isModeMenuOpen}
                aria-haspopup="menu"
                aria-label={`${modeControl.label}: ${selectedModeOption?.label ?? modeControl.label}`}
                className={`icon-button composer-mode-control__trigger composer-mode-control__trigger--label ${
                  isModeMenuOpen ? "is-open" : ""
                }`.trim()}
                disabled={modeControl.disabled || areActionsDisabled}
                id={modeControl.id}
                onClick={() => {
                  if (isModeMenuOpen) {
                    closeModeMenu();
                    return;
                  }
                  openModeMenu();
                }}
                onKeyDown={handleModeTriggerKeyDown}
                title={selectedModeOption?.label ?? modeControl.label}
                type="button"
              >
                <span className="composer-mode-control__label">
                  {selectedModeOption?.label ?? modeControl.label}
                </span>
              </button>
              {isModeMenuOpen ? (
                <div
                  aria-label={modeControl.label}
                  className="composer-mode-menu"
                  id={modeMenuId}
                  onKeyDown={handleModeMenuKeyDown}
                  role="menu"
                >
                  {modeControl.options.map((option, index) => {
                    const isSelected = option.value === modeControl.value;
                    return (
                      <button
                        key={option.value}
                        aria-checked={isSelected}
                        className={`composer-mode-menu__option ${isSelected ? "is-active" : ""}`}
                        onClick={() => handleModeOptionSelect(option.value)}
                        ref={(element) => {
                          modeOptionRefs.current[index] = element;
                        }}
                        role="menuitemradio"
                        // The menu moves focus with the arrow keys, so its rows
                        // are not tab stops of their own.
                        tabIndex={-1}
                        type="button"
                      >
                        <span className="composer-mode-menu__copy">
                          <strong>{option.label}</strong>
                        </span>
                        <span className="composer-mode-menu__state" aria-hidden="true">
                          {isSelected ? <CheckMarkIcon size={16} /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : null}
            </div>
          ) : null}

          {hasSecondaryActions ? (
            <div className="composer__buttons">
              {resolvedSecondaryActions.map((action) => (
                action.render ? (
                  action.render(Boolean(action.disabled || areActionsDisabled))
                ) : action.compact && action.icon ? (
                  <ComposerIconButton
                    key={action.id}
                    active={action.tone === "accent"}
                    disabled={action.disabled || areActionsDisabled}
                    icon={action.icon}
                    label={action.ariaLabel ?? action.label}
                    title={action.title}
                    onClick={action.onClick}
                  />
                ) : (
                  <button
                    key={action.id}
                    className={`button ${action.tone === "accent" ? "button--accent" : "button--ghost"} ${
                      action.icon ? "composer-secondary-button composer-secondary-button--with-icon" : "composer-secondary-button"
                    }`}
                    type={action.type ?? "button"}
                    disabled={action.disabled || areActionsDisabled}
                    title={action.title ?? action.label}
                    onClick={action.type === "submit" ? undefined : action.onClick}
                  >
                    {action.icon ? (
                      <span className="button__icon" aria-hidden="true">
                        {action.icon}
                      </span>
                    ) : null}
                    <span className="composer-secondary-button__label">{action.label}</span>
                  </button>
                )
              ))}
            </div>
          ) : null}

          {showToolbarDivider ? <span className="composer__toolbar-divider" aria-hidden="true" /> : null}

          <div className="composer__send-wrap">
            {canQueueWhileBusy && !canSteerWhileBusy ? (
              <button
                aria-label={queueButtonCopy.ariaLabel}
                title={queueButtonCopy.title}
                className="composer__queue-btn"
                onClick={onQueueSubmit}
                type="button"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="14"
                  height="14"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M2.5 4.5h7.5M2.5 8h5.5M2.5 11.5h4.5" />
                  <path d="M11.5 7.5v5M9.5 10.5l2 2 2-2" />
                </svg>
              </button>
            ) : null}
            {canSteerWhileBusy ? (
              <>
                {canQueueWhileBusy ? (
                  <button
                    aria-label={queueButtonCopy.ariaLabel}
                    title={queueButtonCopy.title}
                    className="composer__queue-btn"
                    onClick={onQueueSubmit}
                    type="button"
                  >
                    <svg
                      viewBox="0 0 16 16"
                      width="14"
                      height="14"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M2.5 4.5h7.5M2.5 8h5.5M2.5 11.5h4.5" />
                      <path d="M11.5 7.5v5M9.5 10.5l2 2 2-2" />
                    </svg>
                  </button>
                ) : null}
                <button
                  aria-label={resolvedCancelLabel}
                  title={resolvedCancelLabel}
                  className="composer__stop-btn"
                  disabled={!onCancel}
                  onClick={onCancel}
                  type="button"
                >
                  <SquareIcon size={12} />
                </button>
                <button
                  aria-label={submitButtonLabel}
                  title={steerHint || submitButtonLabel}
                  className="composer__send composer__send--steer"
                  type="submit"
                >
                  <SendIcon size={16} />
                </button>
              </>
            ) : (
              <button
                aria-label={busy ? resolvedCancelLabel : resolvedSubmitButtonLabel}
                title={busy ? resolvedCancelLabel : resolvedSubmitButtonLabel}
                className={`composer__send ${busy ? "is-busy" : ""}`.trim()}
                disabled={busy ? !onCancel : !canSubmit}
                onClick={busy ? onCancel : undefined}
                type={busy ? "button" : "submit"}
              >
                {busy ? <SquareIcon size={16} /> : <SendIcon size={16} />}
              </button>
            )}
          </div>
        </div>
      </div>
    </form>
  );
});
