import type { ActiveThread, ConversationArtifact, ConversationMessage } from "../models";
import { normalizeTrainerMessageParts } from "../protocol";
import { mapResearchPreparation } from "../researchBrief";
import {
  asNumber,
  asRawString,
  asRawStringArray,
  asRecord,
  asString,
  asStringArray,
  pickRawStr,
} from "../snapshotMapperPrimitives";
import { toArtifactKind, toSuggestedAction } from "./literals";
import { formatTimestamp, normalizeConversationSourceView } from "./primitives";

export function mapActiveThread(
  raw: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  fallback?: ActiveThread,
): ActiveThread | undefined {
  const record = asRecord(raw);
  if (!record) return undefined;
  return {
    scenario: asRawString(record.scenario) ?? fallback?.scenario,
    focusArea: normalizeText(record.focus_area ?? record.focusArea) ?? fallback?.focusArea,
    summary: normalizeText(record.summary) ?? fallback?.summary,
    nextStep: normalizeText(record.next_step ?? record.nextStep) ?? fallback?.nextStep,
    blocker: normalizeText(record.blocker) ?? fallback?.blocker,
    verifiedResult: normalizeText(record.verified_result ?? record.verifiedResult) ?? fallback?.verifiedResult,
    decision: asRawString(record.decision) ?? fallback?.decision,
    teachingNote: normalizeText(record.teaching_note ?? record.teachingNote) ?? fallback?.teachingNote,
    confidence: asRawString(record.confidence) ?? fallback?.confidence,
    evidence: asRawStringArray(record.evidence) ?? fallback?.evidence,
    updatedAt: pickRawStr(record, "updatedAt", fallback?.updatedAt),
  };
}

export function mapMessageImagePreviews(value: unknown): ConversationMessage["imagePreviews"] {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const previews: NonNullable<ConversationMessage["imagePreviews"]> = [];
  for (const item of value) {
    const record = asRecord(item);
    const id = asRawString(record?.id);
    const mimeType = pickRawStr(record, "mimeType");
    const dataUrl = pickRawStr(record, "dataUrl");
    if (!id || !mimeType || !dataUrl) continue;
    if (!/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(dataUrl)) continue;
    const name = asRawString(record?.name);
    previews.push({ id, mimeType, dataUrl, ...(name ? { name } : {}) });
  }
  return previews.length > 0 ? previews : undefined;
}

export function mapMessageArtifacts(
  value: unknown,
  normalizeText: (v: unknown) => string | undefined = asRawString,
  options?: { maxBullets?: number; maxVerification?: number; omitEmptyArrays?: boolean },
): ConversationArtifact[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const sliceArr = (arr: string[] | undefined, max?: number) => {
    const out = max !== undefined ? arr?.slice(0, max) : arr;
    return options?.omitEmptyArrays ? out : out ?? [];
  };
  const artifacts: ConversationArtifact[] = value
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      kind: toArtifactKind(asRawString(item.kind)),
      title: asRawString(item.title) ?? "Artifact",
      summary: normalizeText(item.summary),
      content: asRawString(item.content),
      bullets: sliceArr(asRawStringArray(item.bullets), options?.maxBullets),
      teaser: asRawString(item.teaser),
      recommendedAction: toSuggestedAction(pickRawStr(item, "recommendedAction")),
      rationale: asRawString(item.rationale),
      focusArea: normalizeText(item.focus_area ?? item.focusArea),
      verification: sliceArr(asRawStringArray(item.verification), options?.maxVerification),
      metadata: asRecord(item.metadata),
    }));
  return artifacts.length > 0 ? artifacts : undefined;
}

function buildMessageSupport(
  metadata: Record<string, unknown> | undefined,
  normalizeText: (v: unknown) => string | undefined,
): ConversationMessage["support"] {
  if (!metadata) return undefined;
  const coachFocus = asRecord(metadata.coach_focus);
  if (!coachFocus) return undefined;
  const lines = [
    normalizeText(coachFocus.current_focus) ? `Current focus: ${normalizeText(coachFocus.current_focus)}` : undefined,
    normalizeText(coachFocus.next_step) ? `Next step: ${normalizeText(coachFocus.next_step)}` : undefined,
    normalizeText(coachFocus.review_rhythm) ? `Review rhythm: ${normalizeText(coachFocus.review_rhythm)}` : undefined,
  ].filter((line): line is string => Boolean(line));
  return lines.length > 0 ? { preview: lines[0], lines } : undefined;
}

export function mapConversationMessage(
  raw: unknown,
  index: number,
  options?: { previewMode?: boolean; normalizeText?: (v: unknown) => string | undefined },
): ConversationMessage {
  const record = asRecord(raw);
  const metadata = asRecord(record?.metadata);
  const roleRaw = asString(record?.role);
  const role: ConversationMessage["role"] =
    roleRaw === "user" || roleRaw === "system" ? roleRaw : "assistant";
  const body =
    (typeof record?.body === "string" ? record.body : undefined) ??
    asRawString(record?.content) ??
    "";
  const normalizeText = options?.normalizeText ?? asRawString;
  const createdAt = asRawString(record?.created_at);
  const rawTimestamp = asString(record?.timestamp);
  const timestamp = options?.previewMode
    ? formatTimestamp(createdAt ?? rawTimestamp)
    : rawTimestamp ?? createdAt ?? "";
  const sourceView = normalizeConversationSourceView(asRawString(metadata?.active_view));
  const durationMs = asNumber(metadata?.duration_ms ?? metadata?.durationMs);
  const truncated = metadata?.truncated === true ? true : undefined;
  const stoppedPartialReply =
    asRawString(metadata?.stopped_partial_reply) ??
    asRawString(metadata?.stoppedPartialReply);
  const parts = metadata ? normalizeTrainerMessageParts(metadata.parts) : undefined;
  const artifacts = mapMessageArtifacts(metadata?.artifacts, normalizeText);
  const imagePreviews = mapMessageImagePreviews(metadata?.image_previews);
  const researchPreparation = mapResearchPreparation(metadata?.research_preparation);
  const support = buildMessageSupport(metadata, normalizeText);
  return {
    id: asString(record?.id) ?? asString(record?.message_id) ?? `${options?.previewMode ? "message" : "msg"}-${index + 1}`,
    role,
    author:
      asString(record?.author) ??
      (role === "user" ? (options?.previewMode ? "" : "You") : role === "system" ? "System" : "Trainer"),
    body,
    timestamp,
    ...(sourceView ? { sourceView } : {}),
    sourceResourceIds: asStringArray(
      record?.sourceResourceIds ?? record?.source_resource_ids ?? metadata?.resource_ids,
    ),
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(truncated ? { truncated } : {}),
    ...(stoppedPartialReply ? { stoppedPartialReply } : {}),
    ...(researchPreparation ? { researchPreparation } : {}),
    ...(parts ? { parts } : {}),
    ...(imagePreviews ? { imagePreviews } : {}),
    ...(artifacts ? { artifacts } : {}),
    contextNote: asString(record?.contextNote ?? record?.context_note ?? metadata?.context_note),
    sourceNote: asString(record?.sourceNote ?? record?.source_note ?? metadata?.source_note),
    ...(support ? { support } : {}),
  };
}
