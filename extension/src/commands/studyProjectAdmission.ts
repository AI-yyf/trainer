import * as crypto from 'node:crypto';
import type { CommandContext } from '../core/commandContext';
import {
  normalizeStudyWorkspaceIdentity,
  type TrainerManagedProjectIdentity,
} from '../core/trainerWorkspaceService';
import { hostCommandCopy, resolveHostCommandLanguage } from './hostCommandCopy';

export const STUDY_SUBJECT_FAMILIES = [
  'general_study',
  'math_theory',
  'language_study',
  'research_paper',
  'literature',
  'code',
] as const;

type StudySubjectFamily = (typeof STUDY_SUBJECT_FAMILIES)[number];

export function normalizeStudySubjectFamily(value: unknown): StudySubjectFamily {
  const cleaned = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return (STUDY_SUBJECT_FAMILIES as readonly string[]).includes(cleaned)
    ? (cleaned as StudySubjectFamily)
    : 'general_study';
}

/** Convert a study topic or `study://` URI into a deterministic canonical `study://<slug>` URI. */
export function buildStudyProjectUri(topicOrUri: string): string {
  const trimmed = String(topicOrUri || '').trim();
  if (!trimmed) {
    throw new Error('A study topic or study:// URI is required.');
  }
  if (trimmed.toLowerCase().startsWith('study://')) {
    return normalizeStudyWorkspaceIdentity(trimmed);
  }
  const asciiSlug = trimmed
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '');
  if (asciiSlug && /^[a-z0-9]/.test(asciiSlug)) {
    return normalizeStudyWorkspaceIdentity(`study://${asciiSlug}`);
  }
  const digest = crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, 12);
  return normalizeStudyWorkspaceIdentity(`study://topic-${digest}`);
}

export async function provisionStudyProject(
  context: CommandContext,
  projectUri: string,
  root: { rootId?: string; canonicalRootPath: string },
  postAdmission: <T>(path: string, body: unknown) => Promise<T>,
  options?: {
    projectName?: string;
    subjectFamily?: string;
    responseLanguage?: string;
  },
): Promise<TrainerManagedProjectIdentity & { agentSessionId: string }> {
  const lang = resolveHostCommandLanguage(context);
  const canonicalUri = normalizeStudyWorkspaceIdentity(projectUri);
  const resolvedName =
    options?.projectName?.trim() || canonicalUri.slice('study://'.length) || 'Study Project';
  const subjectFamily = normalizeStudySubjectFamily(options?.subjectFamily);

  const response = await postAdmission<{
    project_identity?: TrainerManagedProjectIdentity;
    project_provisioning?: { agent_session_id?: string };
  }>('/v1/workspace/action', {
    op: 'study_adopt',
    workspace_id: canonicalUri,
    project_path: canonicalUri,
    project_name: resolvedName,
    study_topic: resolvedName,
    subject_family: subjectFamily,
    root_id: root.rootId,
    root_path: root.canonicalRootPath,
    ...(options?.responseLanguage ? { response_language: options.responseLanguage } : {}),
  });

  if (
    !response.project_identity ||
    !response.project_provisioning?.agent_session_id
  ) {
    throw new Error(hostCommandCopy(lang, 'backendNoDiscoveryRecord'));
  }

  return {
    ...response.project_identity,
    agentSessionId: response.project_provisioning.agent_session_id,
  };
}
