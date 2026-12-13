import type { ComposerLanguage } from "./types";
import type { TrainerMessagePart, TrainerToolActivity } from "./protocol";
import { sanitizeErrorSurface, sanitizeErrorSurfaceText } from "./errorSurfaceSanitizer";

export type TurnReasoningSegment = {
  step: number;
  text: string;
  durationMs?: number;
  startedAt?: number;
};

export type TurnProcessNote = {
  step: number;
  text: string;
};

export type TurnProcessStepGroup = {
  step: number;
  reasoning?: TurnReasoningSegment;
  narration?: string;
  activities: TrainerToolActivity[];
};

export type ToolResultPreview = {
  /** Compact inline outcome shown directly on the timeline row. */
  summary?: string;
  /** Structured short lines rendered when the learner expands this step. */
  detailLines?: string[];
  /** Optional sanitized code/output snippet rendered inside the expanded detail card. */
  detailCode?: string;
  /** Optional code language hint for the expanded snippet. */
  detailLanguage?: string;
  /** Compact metadata chips (e.g. line range, match count, verdict). */
  metaBadges?: string[];
};

interface PreviewCopy {
  lines: (n: number) => string;
  matches: (n: number) => string;
  items: (n: number) => string;
  passed: string;
  failed: string;
  pending: string;
  saved: string;
  exitCode: (code: number) => string;
  planSaved: string;
  cardReady: string;
  noPlan: string;
  skipped: string;
}

const PREVIEW_COPY: Record<ComposerLanguage, PreviewCopy> = {
  "zh-CN": {
    lines: (n) => `${n} 行`,
    matches: (n) => `命中 ${n} 处`,
    items: (n) => `${n} 项`,
    passed: "验证通过",
    failed: "验证未通过",
    pending: "待进一步核对",
    saved: "已保存",
    exitCode: (code) => (code === 0 ? "执行完成" : `退出码 ${code}`),
    planSaved: "学习计划已更新",
    cardReady: "训练卡已就绪",
    noPlan: "暂无正式计划",
    skipped: "本轮未执行",
  },
  "en-US": {
    lines: (n) => `${n} lines`,
    matches: (n) => `${n} match${n === 1 ? "" : "es"}`,
    items: (n) => `${n} item${n === 1 ? "" : "s"}`,
    passed: "Verified",
    failed: "Check failed",
    pending: "Pending check",
    saved: "Saved",
    exitCode: (code) => (code === 0 ? "Done" : `exit ${code}`),
    planSaved: "Plan updated",
    cardReady: "Training card ready",
    noPlan: "No formal plan yet",
    skipped: "Skipped",
  },
  "es-ES": {
    lines: (n) => `${n} líneas`,
    matches: (n) => `${n} coincidencia${n === 1 ? "" : "s"}`,
    items: (n) => `${n} elemento${n === 1 ? "" : "s"}`,
    passed: "Verificado",
    failed: "Verificación fallida",
    pending: "Pendiente",
    saved: "Guardado",
    exitCode: (code) => (code === 0 ? "Listo" : `código ${code}`),
    planSaved: "Plan actualizado",
    cardReady: "Tarjeta lista",
    noPlan: "Sin plan formal",
    skipped: "Omitido",
  },
  "fr-FR": {
    lines: (n) => `${n} lignes`,
    matches: (n) => `${n} résultat${n === 1 ? "" : "s"}`,
    items: (n) => `${n} élément${n === 1 ? "" : "s"}`,
    passed: "Vérifié",
    failed: "Échec vérification",
    pending: "En attente",
    saved: "Enregistré",
    exitCode: (code) => (code === 0 ? "Terminé" : `code ${code}`),
    planSaved: "Plan mis à jour",
    cardReady: "Carte prête",
    noPlan: "Pas encore de plan",
    skipped: "Ignoré",
  },
  "de-DE": {
    lines: (n) => `${n} Zeilen`,
    matches: (n) => `${n} Treffer`,
    items: (n) => `${n} Einträge`,
    passed: "Verifiziert",
    failed: "Prüfung fehlgeschlagen",
    pending: "Ausstehend",
    saved: "Gespeichert",
    exitCode: (code) => (code === 0 ? "Fertig" : `Code ${code}`),
    planSaved: "Plan aktualisiert",
    cardReady: "Übungskarte bereit",
    noPlan: "Noch kein Plan",
    skipped: "Übersprungen",
  },
  "ja-JP": {
    lines: (n) => `${n} 行`,
    matches: (n) => `${n} 件一致`,
    items: (n) => `${n} 件`,
    passed: "検証合格",
    failed: "検証失敗",
    pending: "確認待ち",
    saved: "保存済み",
    exitCode: (code) => (code === 0 ? "完了" : `終了コード ${code}`),
    planSaved: "計画を更新",
    cardReady: "練習カード準備完了",
    noPlan: "正式計画なし",
    skipped: "未実行",
  },
  "ko-KR": {
    lines: (n) => `${n}줄`,
    matches: (n) => `${n}건 일치`,
    items: (n) => `${n}개`,
    passed: "검증 통과",
    failed: "검증 실패",
    pending: "확인 대기",
    saved: "저장됨",
    exitCode: (code) => (code === 0 ? "완료" : `종료 코드 ${code}`),
    planSaved: "계획 업데이트",
    cardReady: "훈련 카드 준비",
    noPlan: "정식 계획 없음",
    skipped: "건너뜀",
  },
  "pt-BR": {
    lines: (n) => `${n} linhas`,
    matches: (n) => `${n} ocorrência${n === 1 ? "" : "s"}`,
    items: (n) => `${n} ite${n === 1 ? "m" : "ns"}`,
    passed: "Verificado",
    failed: "Falha na verificação",
    pending: "Pendente",
    saved: "Salvo",
    exitCode: (code) => (code === 0 ? "Concluído" : `código ${code}`),
    planSaved: "Plano atualizado",
    cardReady: "Cartão pronto",
    noPlan: "Sem plano formal",
    skipped: "Ignorado",
  },
};

const MAX_TIMELINE_REASONING_CHARS = 64_000;
const MAX_PREVIEW_LINES = 10;
const MAX_PREVIEW_CODE_CHARS = 640;
const MAX_DETAIL_LINES = 7;

interface ToolErrorCopy {
  tlsFailed: string;
  httpStatus: (status?: number) => string;
  timeout: string;
  connectionFailed: string;
  dnsFailed: string;
  proxyConnectFailed: string;
  responseTooLarge: string;
  blockedAddress: string;
  invalidUrl: string;
  tooManyRedirects: string;
  requestFailed: string;
  notFound: string;
  permissionDenied: string;
  sandboxUnavailable: string;
}

const TOOL_ERROR_COPY: Record<ComposerLanguage, ToolErrorCopy> = {
  "zh-CN": {
    tlsFailed: "站点 HTTPS 握手失败",
    httpStatus: (status) =>
      status === 404
        ? "页面不存在 (404)"
        : status === 403
          ? "页面拒绝访问 (403)"
          : status === 401
            ? "页面需要登录访问 (401)"
            : status === 429
              ? "目标站点请求过频 (429)"
              : status
                ? `网页返回 HTTP ${status}`
                : "网页返回错误状态",
    timeout: "请求超时",
    connectionFailed: "无法连接到目标站点",
    dnsFailed: "域名解析失败",
    proxyConnectFailed: "代理连接失败",
    responseTooLarge: "页面内容超出读取上限",
    blockedAddress: "目标地址不在允许访问范围内",
    invalidUrl: "无效的网页链接",
    tooManyRedirects: "网页重定向次数过多",
    requestFailed: "网页读取失败",
    notFound: "未找到目标文件或内容",
    permissionDenied: "没有访问权限",
    sandboxUnavailable: "当前环境未启用内核沙盒",
  },
  "en-US": {
    tlsFailed: "Site TLS handshake failed",
    httpStatus: (status) =>
      status === 404
        ? "Page not found (404)"
        : status === 403
          ? "Access forbidden (403)"
          : status === 401
            ? "Sign-in required (401)"
            : status === 429
              ? "Rate limited (429)"
              : status
                ? `Returned HTTP ${status}`
                : "Page returned an HTTP error",
    timeout: "Request timed out",
    connectionFailed: "Could not connect to site",
    dnsFailed: "Domain lookup failed",
    proxyConnectFailed: "Proxy connection failed",
    responseTooLarge: "Page exceeded size limit",
    blockedAddress: "Address is outside allowed public hosts",
    invalidUrl: "Invalid URL",
    tooManyRedirects: "Too many redirects",
    requestFailed: "Could not fetch page",
    notFound: "Target file or resource not found",
    permissionDenied: "Permission denied",
    sandboxUnavailable: "Kernel sandbox unavailable",
  },
  "es-ES": {
    tlsFailed: "Falló la conexión HTTPS del sitio",
    httpStatus: (status) => (status === 404 ? "Página no encontrada (404)" : status ? `HTTP ${status}` : "Error HTTP"),
    timeout: "Tiempo de espera agotado",
    connectionFailed: "No se pudo conectar con el sitio",
    dnsFailed: "Error al resolver el dominio",
    proxyConnectFailed: "Error de conexión con el proxy",
    responseTooLarge: "El contenido supera el límite permitido",
    blockedAddress: "Dirección fuera del alcance permitido",
    invalidUrl: "URL no válida",
    tooManyRedirects: "Demasiadas redirecciones",
    requestFailed: "No se pudo leer la página",
    notFound: "No se encontró el archivo o recurso",
    permissionDenied: "Permiso denegado",
    sandboxUnavailable: "Sandbox del núcleo no disponible",
  },
  "fr-FR": {
    tlsFailed: "Échec de la négociation HTTPS du site",
    httpStatus: (status) => (status === 404 ? "Page introuvable (404)" : status ? `HTTP ${status}` : "Erreur HTTP"),
    timeout: "Délai dépassé",
    connectionFailed: "Connexion au site impossible",
    dnsFailed: "Résolution DNS échouée",
    proxyConnectFailed: "Échec de connexion au proxy",
    responseTooLarge: "Contenu trop volumineux",
    blockedAddress: "Adresse non autorisée",
    invalidUrl: "URL invalide",
    tooManyRedirects: "Trop de redirections",
    requestFailed: "Échec de lecture de la page",
    notFound: "Fichier ou ressource introuvable",
    permissionDenied: "Accès refusé",
    sandboxUnavailable: "Bac à sable noyau indisponible",
  },
  "de-DE": {
    tlsFailed: "HTTPS-Handshake der Website fehlgeschlagen",
    httpStatus: (status) => (status === 404 ? "Seite nicht gefunden (404)" : status ? `HTTP ${status}` : "HTTP-Fehler"),
    timeout: "Zeitüberschreitung bei der Anfrage",
    connectionFailed: "Verbindung zur Website fehlgeschlagen",
    dnsFailed: "Domain-Auflösung fehlgeschlagen",
    proxyConnectFailed: "Proxy-Verbindung fehlgeschlagen",
    responseTooLarge: "Antwort überschreitet Größenlimit",
    blockedAddress: "Adresse nicht zulässig",
    invalidUrl: "Ungültige URL",
    tooManyRedirects: "Zu viele Weiterleitungen",
    requestFailed: "Seite konnte nicht geladen werden",
    notFound: "Datei oder Ressource nicht gefunden",
    permissionDenied: "Zugriff verweigert",
    sandboxUnavailable: "Kernel-Sandbox nicht verfügbar",
  },
  "ja-JP": {
    tlsFailed: "サイトの HTTPS 接続に失敗しました",
    httpStatus: (status) => (status === 404 ? "ページが見つかりません (404)" : status ? `HTTP ${status}` : "HTTP エラー"),
    timeout: "リクエストがタイムアウトしました",
    connectionFailed: "サイトに接続できませんでした",
    dnsFailed: "ドメインの名前解決に失敗しました",
    proxyConnectFailed: "プロキシ接続に失敗しました",
    responseTooLarge: "ページサイズが上限を超えています",
    blockedAddress: "許可されていないアドレスです",
    invalidUrl: "無効な URL です",
    tooManyRedirects: "リダイレクトが多すぎます",
    requestFailed: "ページの読み込みに失敗しました",
    notFound: "対象のファイルまたは資料が見つかりません",
    permissionDenied: "アクセス権限がありません",
    sandboxUnavailable: "カーネルサンドボックスが利用できません",
  },
  "ko-KR": {
    tlsFailed: "사이트 HTTPS 핸드셰이크 실패",
    httpStatus: (status) => (status === 404 ? "페이지를 찾을 수 없음 (404)" : status ? `HTTP ${status}` : "HTTP 오류"),
    timeout: "요청 시간 초과",
    connectionFailed: "사이트에 연결할 수 없음",
    dnsFailed: "도메인 조회 실패",
    proxyConnectFailed: "프록시 연결 실패",
    responseTooLarge: "응답 크기 제한 초과",
    blockedAddress: "허용되지 않은 주소",
    invalidUrl: "잘못된 URL",
    tooManyRedirects: "리디렉션이 너무 많음",
    requestFailed: "페이지를 불러오지 못함",
    notFound: "대상 파일 또는 항목을 찾을 수 없음",
    permissionDenied: "접근 권한 없음",
    sandboxUnavailable: "커널 샌드박스를 사용할 수 없음",
  },
  "pt-BR": {
    tlsFailed: "Falha no handshake HTTPS do site",
    httpStatus: (status) => (status === 404 ? "Página não encontrada (404)" : status ? `HTTP ${status}` : "Erro HTTP"),
    timeout: "Tempo limite excedido",
    connectionFailed: "Não foi possível conectar ao site",
    dnsFailed: "Falha na resolução de DNS",
    proxyConnectFailed: "Falha na conexão com o proxy",
    responseTooLarge: "Conteúdo acima do limite",
    blockedAddress: "Endereço fora do escopo permitido",
    invalidUrl: "URL inválida",
    tooManyRedirects: "Muitos redirecionamentos",
    requestFailed: "Falha ao ler a página",
    notFound: "Arquivo ou recurso não encontrado",
    permissionDenied: "Permissão negada",
    sandboxUnavailable: "Sandbox do kernel indisponível",
  },
};

const KNOWN_CONTROLLED_FETCH_BOILERPLATE_RE =
  /^(?:URL TLS validation failed\.?|URL request returned HTTP \d+\.?|URL request timed out\.?|URL request failed\.?|Proxy (?:connection|HTTPS tunnel) .*|URL host .*|Only (?:http and https|standard HTTP) .*|URL (?:is invalid|port is invalid|userinfo is not allowed|response exceeded).*)$/i;

/**
 * Normalize live or persisted tool-call arguments into a plain object record.
 * Providers often emit OpenAI-style JSON-encoded argument strings on live SSE
 * frames; parse JSON-object strings cleanly so file paths and URLs render live.
 */
export function parseToolCallArguments(raw: unknown): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  if (typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed.startsWith("{")) return undefined;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function localizeKnownToolError(
  record: Record<string, unknown> | undefined,
  language: ComposerLanguage,
): { summary: string; suppressRawBoilerplateDetail: boolean } | undefined {
  if (!record) return undefined;
  const code = asTrimmedString(record.error)?.toLowerCase();
  if (!code) return undefined;
  const errCopy = TOOL_ERROR_COPY[language] ?? TOOL_ERROR_COPY["en-US"];
  const rawDetail = asTrimmedString(record.detail) ?? "";
  const statusFromField = asNonNegativeInt(record.status_code ?? record.statusCode);
  const statusMatch = /\bHTTP\s+(\d{3})\b/i.exec(rawDetail);
  const httpStatus = statusFromField ?? (statusMatch ? Number.parseInt(statusMatch[1], 10) : undefined);

  switch (code) {
    case "tls_failed":
      return { summary: errCopy.tlsFailed, suppressRawBoilerplateDetail: true };
    case "http_status":
      return { summary: errCopy.httpStatus(httpStatus), suppressRawBoilerplateDetail: true };
    case "timeout":
      return { summary: errCopy.timeout, suppressRawBoilerplateDetail: true };
    case "connection_failed":
      return { summary: errCopy.connectionFailed, suppressRawBoilerplateDetail: true };
    case "dns_failed":
      return { summary: errCopy.dnsFailed, suppressRawBoilerplateDetail: true };
    case "proxy_connect_failed":
      return { summary: errCopy.proxyConnectFailed, suppressRawBoilerplateDetail: true };
    case "response_too_large":
      return { summary: errCopy.responseTooLarge, suppressRawBoilerplateDetail: true };
    case "blocked_address":
    case "blocked_host":
    case "non_standard_port":
    case "userinfo_not_allowed":
      return { summary: errCopy.blockedAddress, suppressRawBoilerplateDetail: true };
    case "invalid_url":
    case "invalid_host":
    case "invalid_port":
    case "missing_host":
    case "unsupported_scheme":
      return { summary: errCopy.invalidUrl, suppressRawBoilerplateDetail: true };
    case "too_many_redirects":
      return { summary: errCopy.tooManyRedirects, suppressRawBoilerplateDetail: true };
    case "request_failed":
      return { summary: errCopy.requestFailed, suppressRawBoilerplateDetail: true };
    case "not_found":
    case "file_not_found":
      return { summary: errCopy.notFound, suppressRawBoilerplateDetail: false };
    case "permission_denied":
      return { summary: errCopy.permissionDenied, suppressRawBoilerplateDetail: false };
    case "kernel_sandbox_unavailable":
    case "sandbox_unavailable":
      return { summary: errCopy.sandboxUnavailable, suppressRawBoilerplateDetail: true };
    default:
      return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asNonNegativeInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function asStepNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : undefined;
}

function asTrimmedString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

export function formatCompactStepDuration(durationMs: number | undefined): string {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < 0) {
    return "";
  }
  const rounded = Math.round(durationMs);
  if (rounded < 1000) {
    return `${rounded}ms`;
  }
  const seconds = rounded / 1000;
  if (seconds < 60) {
    return `${seconds.toFixed(seconds < 10 ? 1 : 0)}s`;
  }
  const mins = Math.floor(seconds / 60);
  const rem = Math.round(seconds % 60);
  return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

/**
 * Strip internal anchors, host absolute paths, sandbox directories, and
 * credential-like tokens before any tool payload reaches the chat timeline.
 */
export function sanitizeProcessPreviewText(raw: string): string {
  let text = String(raw || "");
  if (!text) return "";
  // Strip raw traceback frames if any slipped through.
  if (/traceback \(most recent call last\):/i.test(text)) {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^File\s+"/.test(line) && !/^Traceback/i.test(line));
    text = lines[lines.length - 1] ?? "";
  }
  text = text
    .replace(/¶[^\s·,;()[\]]*/g, "")
    .replace(/\bcitation:[^\s·,;()[\]]+/gi, "")
    .replace(/\brv-[A-Za-z0-9_-]+\b/gi, "")
    .replace(/\b(?:chunk|block|seg|doc|sha|hash)[-_][A-Za-z0-9_-]+\b/gi, "")
    // Replace absolute UNIX / Windows host paths with their basename.
    .replace(
      /(?:\/(?:Users|home|var|tmp|private|opt|etc|Volumes)\/[^\s"'`,;)]+|[A-Za-z]:\\[^\s"'`,;)]+)/g,
      (match) => {
        const parts = match.split(/[\\/]/).filter(Boolean);
        return parts[parts.length - 1] ?? "";
      },
    )
    .replace(/(?:\/[^\s"'`]*\/sandboxes\/context-[A-Za-z0-9_-]+\/)/gi, "")
    // Redact obvious credential shapes.
    .replace(/\b(?:sk|rk|pk|trbp|trb)-[A-Za-z0-9_-]{10,}\b/g, "[redacted]")
    .replace(/\bBearer\s+[A-Za-z0-9._-]{12,}\b/gi, "Bearer [redacted]");
  return text.trim();
}

function compactSingleLine(raw: string, maxLen = 96): string {
  const cleaned = sanitizeProcessPreviewText(raw).replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  return cleaned.length > maxLen ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…` : cleaned;
}

function compactCodeBlock(raw: string): string | undefined {
  const sanitized = sanitizeProcessPreviewText(raw);
  if (!sanitized) return undefined;
  const lines = sanitized.split(/\r?\n/).slice(0, MAX_PREVIEW_LINES);
  let joined = lines.join("\n").trim();
  if (!joined) return undefined;
  if (joined.length > MAX_PREVIEW_CODE_CHARS) {
    joined = `${joined.slice(0, MAX_PREVIEW_CODE_CHARS - 1).trimEnd()}…`;
  }
  return joined;
}

function inferSnippetLanguage(pathValue: string | undefined): string | undefined {
  const ext = pathValue?.split(".").pop()?.trim().toLowerCase();
  if (!ext) return undefined;
  switch (ext) {
    case "ts":
    case "tsx":
    case "js":
    case "jsx":
    case "py":
    case "rs":
    case "go":
    case "c":
    case "cpp":
    case "h":
    case "json":
    case "md":
    case "sh":
    case "sql":
    case "css":
    case "html":
    case "yaml":
    case "yml":
      return ext;
    default:
      return undefined;
  }
}

function cleanTargetBasename(raw: unknown): string | undefined {
  const str = asTrimmedString(raw);
  if (!str) return undefined;
  const cleaned = sanitizeProcessPreviewText(str);
  if (!cleaned) return undefined;
  if (/^https?:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      return parsed.hostname.replace(/^www\./, "") || cleaned;
    } catch {
      return cleaned;
    }
  }
  return cleaned;
}

export function normalizeReasoningSegments(raw: unknown): TurnReasoningSegment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const segments: TurnReasoningSegment[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const step = asStepNumber(rec.step);
    const text = asTrimmedString(rec.text);
    if (step === undefined || !text) continue;
    const durationMs = asNonNegativeInt(rec.durationMs ?? rec.duration_ms);
    const startedAt = asNonNegativeInt(rec.startedAt ?? rec.started_at);
    segments.push({
      step,
      text: text.slice(0, MAX_TIMELINE_REASONING_CHARS),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(startedAt !== undefined ? { startedAt } : {}),
    });
  }
  return segments.length > 0 ? segments : undefined;
}

export function normalizeProcessNotes(raw: unknown): TurnProcessNote[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const notes: TurnProcessNote[] = [];
  for (const item of raw) {
    const rec = asRecord(item);
    if (!rec) continue;
    const text = asTrimmedString(rec.text);
    if (!text) continue;
    const step = asStepNumber(rec.step) ?? 0;
    notes.push({ step, text: text.slice(0, 320) });
  }
  return notes.length > 0 ? notes : undefined;
}

export function appendTurnReasoningSegment(
  segments: TurnReasoningSegment[] | undefined,
  input: { step?: number; delta: string; durationMs?: number; now?: number },
): TurnReasoningSegment[] {
  const step = asStepNumber(input.step) ?? 0;
  const rawDelta = input.delta;
  const list = Array.isArray(segments) ? segments.map((seg) => ({ ...seg })) : [];
  if (!rawDelta) return list;

  const now = input.now ?? Date.now();
  const idx = list.findIndex((seg) => seg.step === step);
  if (idx >= 0) {
    const existing = list[idx];
    const nextText = (existing.text + rawDelta).slice(0, MAX_TIMELINE_REASONING_CHARS);
    const startedAt = existing.startedAt ?? now;
    const nextDur =
      existing.startedAt !== undefined
        ? Math.max(0, now - startedAt)
        : (asNonNegativeInt(input.durationMs) ?? existing.durationMs);
    list[idx] = {
      ...existing,
      text: nextText,
      startedAt,
      ...(nextDur !== undefined ? { durationMs: nextDur } : {}),
    };
    return list;
  }

  const trimmedLead = rawDelta.replace(/^[\r\n]+/, "");
  if (!trimmedLead) return list;
  list.push({
    step,
    text: trimmedLead.slice(0, MAX_TIMELINE_REASONING_CHARS),
    startedAt: now,
    durationMs: 0,
  });
  list.sort((a, b) => a.step - b.step);
  return list;
}

export function appendTurnProcessNote(
  notes: TurnProcessNote[] | undefined,
  input: { step?: number; text: string },
): TurnProcessNote[] {
  const text = compactSingleLine(input.text, 280);
  const list = Array.isArray(notes) ? [...notes] : [];
  if (!text) return list;
  const step = asStepNumber(input.step) ?? 0;
  const idx = list.findIndex((item) => item.step === step);
  if (idx >= 0) {
    if (list[idx].text === text) return list;
    list[idx] = { step, text };
    return list;
  }
  list.push({ step, text });
  list.sort((a, b) => a.step - b.step);
  return list;
}

export function buildTurnProcessSteps(params: {
  reasoningSegments?: TurnReasoningSegment[];
  fallbackReasoning?: string;
  fallbackReasoningDurationMs?: number;
  reasoningStartedAt?: number;
  processNotes?: TurnProcessNote[];
  activities?: TrainerToolActivity[];
}): TurnProcessStepGroup[] {
  const visibleActivities = (params.activities ?? []).filter(
    (activity) => activity.name !== "coach_finalize",
  );
  const reasoningByStep = new Map<number, TurnReasoningSegment>();
  for (const seg of params.reasoningSegments ?? []) {
    if (!seg.text.trim()) continue;
    reasoningByStep.set(seg.step, seg);
  }
  const notesByStep = new Map<number, string>();
  for (const note of params.processNotes ?? []) {
    if (!note.text.trim()) continue;
    notesByStep.set(note.step, note.text.trim());
  }

  const stepNumbers = new Set<number>();
  for (const step of reasoningByStep.keys()) stepNumbers.add(step);
  for (const step of notesByStep.keys()) stepNumbers.add(step);
  for (const activity of visibleActivities) {
    stepNumbers.add(asStepNumber(activity.step) ?? 0);
  }

  const fallbackReasoning = params.fallbackReasoning?.trim();
  if (reasoningByStep.size === 0 && fallbackReasoning) {
    const anchorStep = stepNumbers.size > 0 ? Math.min(...stepNumbers) : 0;
    stepNumbers.add(anchorStep);
    reasoningByStep.set(anchorStep, {
      step: anchorStep,
      text: fallbackReasoning,
      ...(params.fallbackReasoningDurationMs !== undefined
        ? { durationMs: params.fallbackReasoningDurationMs }
        : {}),
      ...(params.reasoningStartedAt !== undefined
        ? { startedAt: params.reasoningStartedAt }
        : {}),
    });
  }

  const orderedSteps = Array.from(stepNumbers).sort((a, b) => a - b);
  return orderedSteps.map((step) => ({
    step,
    ...(reasoningByStep.has(step) ? { reasoning: reasoningByStep.get(step) } : {}),
    ...(notesByStep.has(step) ? { narration: notesByStep.get(step) } : {}),
    activities: visibleActivities.filter((activity) => (asStepNumber(activity.step) ?? 0) === step),
  }));
}

export function deriveTurnProcessStepsFromParts(
  parts: TrainerMessagePart[] | undefined,
): TurnProcessStepGroup[] {
  if (!Array.isArray(parts) || parts.length === 0) return [];

  const reasoningSegments: TurnReasoningSegment[] = [];
  const fallbackReasoningTexts: string[] = [];
  let fallbackDurationMs: number | undefined;
  const processNotes: TurnProcessNote[] = [];
  const activitiesById = new Map<string, TrainerToolActivity>();
  const activityOrder: string[] = [];

  for (const part of parts) {
    if (part.type === "reasoning") {
      if (Array.isArray(part.segments) && part.segments.length > 0) {
        for (const seg of part.segments) {
          if (seg.text.trim()) {
            reasoningSegments.push({ ...seg });
          }
        }
      } else {
        const text = (part.text ?? part.detail ?? part.summary ?? "").trim();
        if (text) {
          fallbackReasoningTexts.push(text);
        }
      }
      if (part.durationMs !== undefined && fallbackDurationMs === undefined) {
        fallbackDurationMs = part.durationMs;
      }
      continue;
    }

    if (part.type === "process_note") {
      const text = part.text.trim();
      if (text) {
        processNotes.push({ step: asStepNumber(part.step) ?? 0, text });
      }
      continue;
    }

    if (part.type === "tool_call") {
      if (part.name === "coach_finalize") continue;
      const existing = activitiesById.get(part.id);
      const status =
        part.status === "failed"
          ? "failed"
          : part.status === "completed"
            ? "succeeded"
            : part.status === "cancelled"
              ? "skipped"
              : "running";
      if (!existing) activityOrder.push(part.id);
      activitiesById.set(part.id, {
        id: part.id,
        name: part.name,
        status: existing?.status === "succeeded" || existing?.status === "failed" ? existing.status : status,
        args: part.args,
        ...(existing?.result !== undefined ? { result: existing.result } : {}),
        ...(part.step !== undefined ? { step: part.step } : existing?.step !== undefined ? { step: existing.step } : {}),
        ...(existing?.durationMs !== undefined ? { durationMs: existing.durationMs } : {}),
      });
      continue;
    }

    if (part.type === "tool_result") {
      if (part.name === "coach_finalize") continue;
      const id = part.callId;
      const existing = activitiesById.get(id);
      if (!existing) activityOrder.push(id);
      const resultRec = asRecord(part.result);
      const isSkipped = resultRec?.skipped === true;
      const isFailed =
        !isSkipped &&
        (Boolean(part.error) ||
          resultRec?.ok === false ||
          resultRec?.success === false ||
          resultRec?.status === "failed");
      const status: TrainerToolActivity["status"] = isSkipped
        ? "skipped"
        : isFailed
          ? "failed"
          : "succeeded";
      const durationMs =
        part.durationMs ??
        asNonNegativeInt(resultRec?.duration_ms ?? resultRec?.durationMs) ??
        existing?.durationMs;
      activitiesById.set(id, {
        id,
        name: part.name ?? existing?.name ?? id,
        status,
        ...(existing?.args ? { args: existing.args } : {}),
        ...(part.result !== undefined ? { result: part.result } : existing?.result !== undefined ? { result: existing.result } : {}),
        ...(part.step !== undefined ? { step: part.step } : existing?.step !== undefined ? { step: existing.step } : {}),
        ...(durationMs !== undefined ? { durationMs } : {}),
      });
    }
  }

  const activities = activityOrder
    .map((id) => activitiesById.get(id))
    .filter((item): item is TrainerToolActivity => Boolean(item));

  return buildTurnProcessSteps({
    reasoningSegments: reasoningSegments.length > 0 ? reasoningSegments : undefined,
    fallbackReasoning: fallbackReasoningTexts.join("\n\n") || undefined,
    fallbackReasoningDurationMs: fallbackDurationMs,
    processNotes: processNotes.length > 0 ? processNotes : undefined,
    activities,
  });
}

function summarizeListItems(items: unknown[]): string[] {
  const lines: string[] = [];
  for (const item of items.slice(0, MAX_DETAIL_LINES)) {
    if (typeof item === "string") {
      const cleaned = compactSingleLine(item, 110);
      if (cleaned) lines.push(cleaned);
      continue;
    }
    const rec = asRecord(item);
    if (!rec) continue;
    const pathPart = cleanTargetBasename(rec.path ?? rec.file ?? rec.relative_path ?? rec.title ?? rec.name);
    const lineNum = asNonNegativeInt(rec.line ?? rec.line_number ?? rec.start_line);
    const snippet = compactSingleLine(
      String(rec.text ?? rec.line_text ?? rec.preview ?? rec.snippet ?? rec.excerpt ?? rec.message ?? ""),
      90,
    );
    const loc = pathPart ? (lineNum !== undefined ? `${pathPart}:${lineNum}` : pathPart) : "";
    if (loc && snippet && !snippet.startsWith(loc)) {
      lines.push(`${loc} — ${snippet}`);
    } else if (loc) {
      lines.push(loc);
    } else if (snippet) {
      lines.push(snippet);
    }
  }
  return lines;
}

export function extractSafeToolResultPreview(
  activity: TrainerToolActivity,
  language: ComposerLanguage,
): ToolResultPreview {
  const copy = PREVIEW_COPY[language] ?? PREVIEW_COPY["en-US"];
  if (activity.status === "running") {
    return {};
  }
  if (activity.status === "skipped") {
    return { summary: copy.skipped };
  }

  const record = asRecord(activity.result);
  const args = asRecord(activity.args);

  if (activity.status === "failed" || (record && (record.ok === false || record.success === false || typeof record.error === "string"))) {
    const localizedKnown = localizeKnownToolError(record, language);
    const rawError = record?.error ?? record?.detail ?? record?.message;
    const sanitized = sanitizeErrorSurface(rawError, { language });
    const summaryText = localizedKnown
      ? localizedKnown.summary
      : sanitized.message
        ? compactSingleLine(sanitized.message, 84)
        : copy.failed;
    const detailLines: string[] = [];
    const failedUrl = asTrimmedString(args?.url ?? record?.url);
    if (localizedKnown && failedUrl && /^https?:\/\//i.test(failedUrl)) {
      detailLines.push(compactSingleLine(failedUrl, 160));
    }
    const safeDetail = asTrimmedString(record?.detail ?? record?.summary);
    if (
      safeDetail &&
      !(localizedKnown?.suppressRawBoilerplateDetail && KNOWN_CONTROLLED_FETCH_BOILERPLATE_RE.test(safeDetail))
    ) {
      const cleaned = sanitizeErrorSurfaceText(safeDetail, language);
      if (cleaned && cleaned !== summaryText && !detailLines.includes(cleaned)) {
        detailLines.push(compactSingleLine(cleaned, 160));
      }
    }
    const stderrCode = compactCodeBlock(String(record?.stderr ?? record?.stdout ?? ""));
    return {
      summary: summaryText,
      ...(detailLines.length > 0 ? { detailLines } : {}),
      ...(stderrCode ? { detailCode: stderrCode } : {}),
    };
  }

  if (!record) {
    return {};
  }

  const metaBadges: string[] = [];
  const detailLines: string[] = [];
  let summary: string | undefined;
  let detailCode: string | undefined;
  let detailLanguage: string | undefined;

  // 1. Verification results (project_verify / test runs)
  if (typeof record.passed === "boolean" || typeof record.verdict === "string") {
    const verdictRaw = asTrimmedString(record.verdict)?.toLowerCase();
    const isPassed = record.passed === true || verdictRaw === "pass" || verdictRaw === "passed";
    const isPending = verdictRaw === "pending";
    summary = isPassed ? copy.passed : isPending ? copy.pending : copy.failed;
    metaBadges.push(summary);
    const runner = asTrimmedString(record.runner ?? record.command);
    if (runner) {
      detailLines.push(compactSingleLine(runner, 110));
    }
    const rawSummary = asTrimmedString(record.summary);
    if (rawSummary) {
      const cleaned = compactSingleLine(sanitizeErrorSurfaceText(rawSummary, language), 140);
      if (cleaned) detailLines.push(cleaned);
    }
    const criteria = Array.isArray(record.criteria_results)
      ? record.criteria_results
      : Array.isArray(record.criteria)
        ? record.criteria
        : Array.isArray(record.deterministic_checks)
          ? record.deterministic_checks
          : Array.isArray(record.checks)
            ? record.checks
            : undefined;
    if (criteria) {
      for (const item of criteria.slice(0, 5)) {
        const c = asRecord(item);
        if (!c) continue;
        const label = compactSingleLine(String(c.criterion ?? c.name ?? c.label ?? ""), 96);
        if (!label) continue;
        const mark = c.passed === true || c.status === "pass" ? "✓" : c.passed === false || c.status === "fail" ? "✗" : "·";
        detailLines.push(`${mark} ${label}`);
      }
    }
    const outputRaw = String(record.stdout ?? record.output ?? record.stderr ?? "").trim();
    if (outputRaw) {
      detailCode = compactCodeBlock(outputRaw);
    }
    return {
      summary,
      ...(detailLines.length > 0 ? { detailLines } : {}),
      ...(detailCode ? { detailCode } : {}),
      ...(metaBadges.length > 0 ? { metaBadges } : {}),
    };
  }

  // 2. Shell / sandbox execution (library_exec)
  const exitCode = asNonNegativeInt(record.exit_code ?? record.returncode);
  if (exitCode !== undefined || typeof record.stdout === "string") {
    summary = exitCode !== undefined ? copy.exitCode(exitCode) : undefined;
    if (exitCode !== undefined) metaBadges.push(`exit ${exitCode}`);
    const cmd = asTrimmedString(args?.command ?? record.command);
    if (cmd) detailLines.push(`$ ${compactSingleLine(cmd, 100)}`);
    const out = String(record.stdout ?? record.stderr ?? "").trim();
    if (out) {
      detailCode = compactCodeBlock(out);
      if (!summary) summary = compactSingleLine(out, 64);
    }
    return {
      ...(summary ? { summary } : {}),
      ...(detailLines.length > 0 ? { detailLines } : {}),
      ...(detailCode ? { detailCode } : {}),
      ...(metaBadges.length > 0 ? { metaBadges } : {}),
    };
  }

  // 3. Search / listing collections (matches / hits / results / items / files / entries / sources)
  const matchList = Array.isArray(record.matches)
    ? record.matches
    : Array.isArray(record.hits)
      ? record.hits
      : undefined;
  const genericList =
    matchList ??
    (Array.isArray(record.results)
      ? record.results
      : Array.isArray(record.items)
        ? record.items
        : Array.isArray(record.files)
          ? record.files
          : Array.isArray(record.entries)
            ? record.entries
            : Array.isArray(record.sources)
              ? record.sources
              : Array.isArray(record.diagnostics)
                ? record.diagnostics
                : undefined);
  if (genericList) {
    summary = matchList ? copy.matches(genericList.length) : copy.items(genericList.length);
    const extracted = summarizeListItems(genericList);
    if (extracted.length > 0) detailLines.push(...extracted);
    return {
      summary,
      ...(detailLines.length > 0 ? { detailLines } : {}),
    };
  }

  // 4. Library write / saved note
  const savedTarget = cleanTargetBasename(
    record.saved_path ?? record.relative_path ?? record.note_path ?? (record.created === true ? record.path : undefined),
  );
  if (
    activity.name === "library_write" ||
    activity.name === "save_lecture_note" ||
    savedTarget ||
    record.saved === true
  ) {
    const title = compactSingleLine(String(record.title ?? savedTarget ?? args?.title ?? args?.path ?? ""), 52);
    summary = title ? `${copy.saved} · ${title}` : copy.saved;
    if (savedTarget && savedTarget !== title) {
      detailLines.push(savedTarget);
    }
    const noteSummary = compactSingleLine(String(record.summary ?? record.note ?? ""), 140);
    if (noteSummary) detailLines.push(noteSummary);
    return {
      summary,
      ...(detailLines.length > 0 ? { detailLines } : {}),
    };
  }

  // 5. Learning actions / plans / cards
  if (record.committed === true && (activity.name === "learning_action" || activity.name === "save_formal_plan")) {
    summary = copy.planSaved;
    const goal = compactSingleLine(String(record.goal ?? record.title ?? ""), 120);
    if (goal) detailLines.push(goal);
    return { summary, ...(detailLines.length > 0 ? { detailLines } : {}) };
  }
  if (asTrimmedString(record.card_id)) {
    summary = copy.cardReady;
    const title = compactSingleLine(String(record.title ?? record.card_title ?? ""), 110);
    if (title) detailLines.push(title);
    return { summary, ...(detailLines.length > 0 ? { detailLines } : {}) };
  }
  if (record.plan === null || record.summary === "no plan exists for this workspace yet") {
    return { summary: copy.noPlan };
  }

  // 6. File / web / resource read content
  const lineCount = asNonNegativeInt(record.line_count ?? record.total_lines);
  const startLine = asNonNegativeInt(record.start_line ?? args?.start_line);
  const endLine = asNonNegativeInt(record.end_line ?? args?.end_line);
  if (startLine !== undefined && endLine !== undefined && endLine >= startLine) {
    metaBadges.push(`L${startLine}-${endLine}`);
  }
  if (lineCount !== undefined) {
    summary = copy.lines(lineCount);
  }
  const pageTitle = compactSingleLine(String(record.title ?? ""), 64);
  if (!summary && pageTitle) {
    summary = pageTitle;
  }

  const rawBody =
    typeof record.content === "string"
      ? record.content
      : typeof record.excerpt === "string"
        ? record.excerpt
        : typeof record.text === "string"
          ? record.text
          : typeof record.snippet === "string"
            ? record.snippet
            : undefined;
  if (rawBody && rawBody.trim()) {
    const pathHint = asTrimmedString(record.path ?? args?.path ?? args?.sandbox_path);
    const lang = inferSnippetLanguage(pathHint);
    if (activity.name === "project_read" || lang) {
      detailCode = compactCodeBlock(rawBody);
      detailLanguage = lang;
    } else {
      const cleanedLines = sanitizeProcessPreviewText(rawBody)
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, 4)
        .map((line) => (line.length > 160 ? `${line.slice(0, 159).trimEnd()}…` : line));
      detailLines.push(...cleanedLines);
    }
    if (!summary) {
      const lineTotal = rawBody.split(/\r?\n/).length;
      if (activity.name === "project_read") {
        summary = copy.lines(lineTotal);
      } else {
        const first = compactSingleLine(rawBody, 64);
        if (first) summary = first;
      }
    }
  }

  // 7. Concise safe fallback summary/note
  if (!summary) {
    for (const key of ["summary", "note", "status"]) {
      const candidate = asTrimmedString(record[key]);
      if (candidate) {
        const cleaned = compactSingleLine(sanitizeErrorSurfaceText(candidate, language), 76);
        if (cleaned) {
          summary = cleaned;
          break;
        }
      }
    }
  }

  return {
    ...(summary ? { summary } : {}),
    ...(detailLines.length > 0 ? { detailLines } : {}),
    ...(detailCode ? { detailCode } : {}),
    ...(detailLanguage ? { detailLanguage } : {}),
    ...(metaBadges.length > 0 ? { metaBadges } : {}),
  };
}
