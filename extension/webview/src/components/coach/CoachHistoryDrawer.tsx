import { useEffect, useMemo, useRef, useState } from "react";

import { SystemState } from "../common/WorkbenchStateBlocks";

import { branchCopy } from "../../lib/i18n/segments/branchCopy";
import { HISTORY_COPY } from "../../lib/i18n/segments/coachInlineText";
import type { CoachSessionSummary, ComposerLanguage } from "../../lib/types";
import {
  CheckMarkIcon,
  CloseIcon,
  EditRenameIcon,
  PlusIcon,
  SearchIcon,
  TrashIcon,
} from "../icons";

type CoachHistoryGroupKey = "today" | "yesterday" | "last7" | "earlier";

interface OrderedHistoryEntry {
  session: CoachSessionSummary;
  nested: boolean;
}

interface CoachHistoryGroup {
  key: CoachHistoryGroupKey;
  label: string;
  entries: OrderedHistoryEntry[];
}

const GROUP_ORDER: CoachHistoryGroupKey[] = ["today", "yesterday", "last7", "earlier"];

function dayStart(value: Date): number {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
}

function sessionTimestamp(session: CoachSessionSummary): number {
  const stamp = session.updated_at ? new Date(session.updated_at) : undefined;
  return stamp && !Number.isNaN(stamp.getTime()) ? stamp.getTime() : Number.NEGATIVE_INFINITY;
}

/**
 * ChatGPT-style recency buckets (spec §63): Today / Yesterday / Last 7 Days /
 * Earlier. Child branch sessions whose parent is also visible nest directly
 * beneath their parent, and the cluster is placed by its freshest timestamp so
 * parent and branch stay together.
 */
function groupSessionsByRecency(
  sessions: CoachSessionSummary[],
  labels: Record<CoachHistoryGroupKey, string>,
  now: Date = new Date(),
): CoachHistoryGroup[] {
  const todayStart = dayStart(now);
  const yesterdayStart = todayStart - 86_400_000;
  const last7Start = todayStart - 7 * 86_400_000;
  const buckets: Record<CoachHistoryGroupKey, OrderedHistoryEntry[]> = {
    today: [],
    yesterday: [],
    last7: [],
    earlier: [],
  };
  const byId = new Map<string, CoachSessionSummary>();
  const indexById = new Map<string, number>();
  sessions.forEach((session, index) => {
    byId.set(session.session_id, session);
    indexById.set(session.session_id, index);
  });
  const childrenByParent = new Map<string, CoachSessionSummary[]>();
  for (const session of sessions) {
    const parentId = session.parent_session_id?.trim();
    if (parentId && parentId !== session.session_id && byId.has(parentId)) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(session);
      childrenByParent.set(parentId, list);
    }
  }
  const visited = new Set<string>();
  const clusters: Array<{
    entries: OrderedHistoryEntry[];
    latestTime: number;
    firstIndex: number;
  }> = [];
  const collectCluster = (root: CoachSessionSummary) => {
    const entries: OrderedHistoryEntry[] = [];
    let latestTime = Number.NEGATIVE_INFINITY;
    let firstIndex = Number.POSITIVE_INFINITY;
    const walk = (node: CoachSessionSummary, nested: boolean) => {
      if (visited.has(node.session_id)) {
        return;
      }
      visited.add(node.session_id);
      entries.push({ session: node, nested });
      latestTime = Math.max(latestTime, sessionTimestamp(node));
      firstIndex = Math.min(firstIndex, indexById.get(node.session_id) ?? Number.POSITIVE_INFINITY);
      const children = childrenByParent.get(node.session_id);
      if (children) {
        for (const child of children) {
          walk(child, true);
        }
      }
    };
    walk(root, false);
    if (entries.length > 0) {
      clusters.push({ entries, latestTime, firstIndex });
    }
  };
  for (const session of sessions) {
    const parentId = session.parent_session_id?.trim();
    if (!parentId || parentId === session.session_id || !byId.has(parentId)) {
      collectCluster(session);
    }
  }
  for (const session of sessions) {
    if (!visited.has(session.session_id)) {
      collectCluster(session);
    }
  }
  clusters.sort((left, right) => {
    if (left.latestTime !== right.latestTime) {
      return right.latestTime - left.latestTime;
    }
    return left.firstIndex - right.firstIndex;
  });
  for (const cluster of clusters) {
    const time = cluster.latestTime;
    if (time >= todayStart) {
      buckets.today.push(...cluster.entries);
    } else if (time >= yesterdayStart) {
      buckets.yesterday.push(...cluster.entries);
    } else if (time >= last7Start) {
      buckets.last7.push(...cluster.entries);
    } else {
      buckets.earlier.push(...cluster.entries);
    }
  }
  return GROUP_ORDER.filter((key) => buckets[key].length > 0).map((key) => ({
    key,
    label: labels[key],
    entries: buckets[key],
  }));
}

/** Case-insensitive substring match over the user-visible session text. */
function filterSessions(
  sessions: CoachSessionSummary[],
  query: string,
  untitledLabel: string,
): CoachSessionSummary[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) {
    return sessions;
  }
  return sessions.filter((session) => {
    const haystack = [session.summary, session.latest_user_message, untitledLabel]
      .map((part) => (part ?? "").toLocaleLowerCase())
      .join("\n");
    return haystack.includes(needle);
  });
}

function sessionTitle(session: CoachSessionSummary, untitledLabel: string): string {
  return session.summary?.trim() || session.latest_user_message?.trim() || untitledLabel;
}

interface CoachHistoryDrawerProps {
  zh: boolean;
  language?: ComposerLanguage;
  sessions: CoachSessionSummary[];
  status: "idle" | "loading" | "ready" | "error";
  statusMessage?: string;
  onActivate: (sessionId: string) => void;
  onRefresh: () => void;
  onNewChat: () => void;
  onClose: () => void;
  onRenameSession?: (sessionId: string, title: string) => void;
  onDeleteSession?: (sessionId: string) => void;
  onExportSession?: (session: CoachSessionSummary, format: "markdown" | "pdf") => void;
}

/** ChatGPT-style history: new chat on top, search, recency groups, inline rename & delete. */
export function CoachHistoryDrawer({
  zh,
  language = zh ? "zh-CN" : "en-US",
  sessions,
  status,
  statusMessage,
  onActivate,
  onRefresh,
  onNewChat,
  onRenameSession,
  onDeleteSession,
  onExportSession,
}: CoachHistoryDrawerProps) {
  const [query, setQuery] = useState("");
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  const copy = HISTORY_COPY[language] ?? HISTORY_COPY["en-US"];
  const untitledLabel = copy.untitled;

  useEffect(() => {
    if (!renamingSessionId) {
      return;
    }
    window.requestAnimationFrame(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    });
  }, [renamingSessionId]);

  // Clear stale inline edit/delete states if that session vanished after refresh.
  useEffect(() => {
    if (renamingSessionId && !sessions.some((s) => s.session_id === renamingSessionId)) {
      setRenamingSessionId(null);
      setRenameDraft("");
    }
    if (confirmDeleteId && !sessions.some((s) => s.session_id === confirmDeleteId)) {
      setConfirmDeleteId(null);
    }
  }, [confirmDeleteId, renamingSessionId, sessions]);

  const visible = useMemo(
    () => filterSessions(sessions, query, untitledLabel),
    [sessions, query, untitledLabel],
  );
  const groups = useMemo(
    () => groupSessionsByRecency(visible, copy),
    [visible, copy],
  );
  const messageCountLabel = (count: number) => copy.messages.replace("{n}", String(count));
  const formatSessionTime = (value?: string | null) => {
    if (!value) {
      return "";
    }
    const stamp = new Date(value);
    if (Number.isNaN(stamp.getTime())) {
      return "";
    }
    const now = new Date();
    const sameDay =
      stamp.getFullYear() === now.getFullYear() &&
      stamp.getMonth() === now.getMonth() &&
      stamp.getDate() === now.getDate();
    if (sameDay) {
      return stamp.toLocaleTimeString(language, { hour: "2-digit", minute: "2-digit" });
    }
    return stamp.toLocaleDateString(language, { month: "short", day: "numeric" });
  };

  const startRename = (session: CoachSessionSummary) => {
    setConfirmDeleteId(null);
    setRenamingSessionId(session.session_id);
    setRenameDraft(session.summary?.trim() || session.latest_user_message?.trim() || "");
  };

  const cancelRename = () => {
    setRenamingSessionId(null);
    setRenameDraft("");
  };

  const commitRename = (session: CoachSessionSummary) => {
    const trimmed = renameDraft.trim();
    const previous = sessionTitle(session, untitledLabel);
    setRenamingSessionId(null);
    setRenameDraft("");
    if (trimmed && trimmed !== previous) {
      onRenameSession?.(session.session_id, trimmed);
    }
  };

  const canMutate = Boolean(onRenameSession || onDeleteSession || onExportSession);

  return (
    <>
      <div className="composer-menu-panel__header">
        <span className="composer-history-title eyebrow">{copy.title}</span>
      </div>
      <div className="composer-history-search">
        <SearchIcon size={14} />
        <input
          type="text"
          value={query}
          placeholder={`${copy.search}…`}
          aria-label={copy.search}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <button className="composer-history-new" type="button" onClick={onNewChat}>
        <PlusIcon size={14} />
        {copy.newChat.replace(/^\+\s*/, "")}
      </button>
      <div className="composer-menu-panel__section">
        {status === "error" && sessions.length === 0 ? (
          <SystemState
            kind="recoverable-error"
            title={statusMessage ?? copy.error}
            action={{ label: copy.refresh, onClick: onRefresh }}
          />
        ) : sessions.length === 0 && status !== "loading" ? (
          <SystemState kind="empty" title={copy.empty} />
        ) : groups.length === 0 && status !== "loading" ? (
          <SystemState kind="empty" title={copy.noMatches} />
        ) : (
          groups.map((group) => (
            <div key={group.key} className="composer-history-group" role="group">
              <p className="composer-history-group__label">{group.label}</p>
              <div className="composer-provider-list composer-session-list" role="list">
                {group.entries.map(({ session, nested }) => {
                  const active = session.is_active === true;
                  const title = sessionTitle(session, untitledLabel);
                  const time = formatSessionTime(session.updated_at);
                  const isRenaming = renamingSessionId === session.session_id;
                  const isConfirmingDelete = confirmDeleteId === session.session_id;
                  const metaLine = [
                    messageCountLabel(session.message_count),
                    time,
                    session.parent_session_id ? branchCopy(language, "historyTag") : "",
                  ]
                    .filter(Boolean)
                    .join(" · ");

                  if (isRenaming) {
                    return (
                      <div
                        key={session.session_id}
                        role="listitem"
                        data-session-branch={nested ? "nested" : undefined}
                        className={`composer-session-list__entry composer-session-list__entry--editing${
                          nested ? " composer-session-list__entry--branch" : ""
                        }${active ? " is-active" : ""}`}
                      >
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="composer-session-list__rename-input"
                          data-testid="session-rename-input"
                          value={renameDraft}
                          placeholder={copy.renamePlaceholder}
                          aria-label={copy.rename}
                          maxLength={120}
                          onChange={(event) => setRenameDraft(event.target.value)}
                          onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.keyCode === 229) {
                              return;
                            }
                            if (event.key === "Enter") {
                              event.preventDefault();
                              commitRename(session);
                            } else if (event.key === "Escape") {
                              event.preventDefault();
                              event.stopPropagation();
                              cancelRename();
                            }
                          }}
                        />
                        <div className="composer-session-list__inline-actions">
                          <button
                            type="button"
                            className="composer-session-list__action-btn composer-session-list__action-btn--confirm"
                            aria-label={copy.saveRename}
                            title={copy.saveRename}
                            onClick={() => commitRename(session)}
                          >
                            <CheckMarkIcon size={14} />
                          </button>
                          <button
                            type="button"
                            className="composer-session-list__action-btn"
                            aria-label={copy.cancelRename}
                            title={copy.cancelRename}
                            onClick={cancelRename}
                          >
                            <CloseIcon size={14} />
                          </button>
                        </div>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={session.session_id}
                      role="listitem"
                      data-session-branch={nested ? "nested" : undefined}
                      className={`composer-session-list__entry${
                        nested ? " composer-session-list__entry--branch" : ""
                      }${active ? " is-active" : ""}${
                        isConfirmingDelete ? " is-confirming-delete" : ""
                      }`}
                    >
                      <button
                        className={`composer-provider-list__item composer-session-list__item ${
                          active ? "is-active" : ""
                        }`}
                        type="button"
                        disabled={active}
                        aria-current={active ? "true" : undefined}
                        title={title}
                        onClick={() => onActivate(session.session_id)}
                      >
                        <div className="composer-provider-list__row">
                          <span className="composer-provider-list__stack">
                            <span className="composer-provider-list__model composer-session-list__title">
                              {title}
                            </span>
                            <span className="composer-provider-list__label coach-meta-nums">
                              {metaLine}
                            </span>
                          </span>
                          {active ? <span className="sr-only">{copy.current}</span> : null}
                        </div>
                      </button>

                      {canMutate ? (
                        <div className="composer-session-list__actions">
                          {isConfirmingDelete ? (
                            <div className="composer-session-list__delete-confirm">
                              <button
                                type="button"
                                className="composer-session-list__confirm-btn"
                                data-testid="session-delete-confirm"
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  onDeleteSession?.(session.session_id);
                                }}
                              >
                                {copy.confirmDelete}
                              </button>
                              <button
                                type="button"
                                className="composer-session-list__cancel-btn"
                                data-testid="session-delete-cancel"
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                {copy.cancelDelete}
                              </button>
                            </div>
                          ) : (
                            <>
                              {onExportSession ? (
                                <>
                                  <button
                                    type="button"
                                    className="composer-session-list__action-btn composer-session-list__action-btn--text"
                                    data-testid="session-export-md-btn"
                                    aria-label={copy.exportMarkdown}
                                    title={copy.exportMarkdown}
                                    onClick={() => onExportSession(session, "markdown")}
                                  >
                                    MD
                                  </button>
                                  <button
                                    type="button"
                                    className="composer-session-list__action-btn composer-session-list__action-btn--text"
                                    data-testid="session-export-pdf-btn"
                                    aria-label={copy.exportPdf}
                                    title={copy.exportPdf}
                                    onClick={() => onExportSession(session, "pdf")}
                                  >
                                    PDF
                                  </button>
                                </>
                              ) : null}
                              {onRenameSession ? (
                                <button
                                  type="button"
                                  className="composer-session-list__action-btn"
                                  data-testid="session-rename-btn"
                                  aria-label={copy.rename}
                                  title={copy.rename}
                                  onClick={() => startRename(session)}
                                >
                                  <EditRenameIcon size={14} />
                                </button>
                              ) : null}
                              {onDeleteSession ? (
                                <button
                                  type="button"
                                  className="composer-session-list__action-btn composer-session-list__action-btn--danger"
                                  data-testid="session-delete-btn"
                                  aria-label={copy.deleteSession}
                                  title={copy.deleteSession}
                                  onClick={() => {
                                    setRenamingSessionId(null);
                                    setConfirmDeleteId(session.session_id);
                                  }}
                                >
                                  <TrashIcon size={14} />
                                </button>
                              ) : null}
                            </>
                          )}
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
        {status === "loading" ? (
          <div className="composer-history-loading" role="status" aria-live="polite">
            <p className="composer-history-loading__label">{copy.loading}</p>
            <div className="composer-history-skeleton" aria-hidden="true">
              {Array.from({ length: sessions.length > 0 ? 2 : 3 }, (_, index) => (
                <span key={index} className="skeleton composer-history-skeleton__row" />
              ))}
            </div>
          </div>
        ) : null}
        {status === "error" && sessions.length > 0 ? (
          <p className="composer-history-error">
            <span>{statusMessage ?? copy.error}</span>
            <button type="button" onClick={onRefresh}>
              {copy.refresh}
            </button>
          </p>
        ) : null}
      </div>
    </>
  );
}
