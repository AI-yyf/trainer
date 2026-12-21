import type { TrainerProjectListEntry, TrainerProjectsList, TrainerWorkspaceAdmission } from "../models";
import {
  asRawString,
  asRecord,
  pickBool,
  pickEnum,
  pickRawStr,
  pickRawStrings,
} from "../snapshotMapperPrimitives";

export function mapTrainerWorkspaceAdmission(
  value: unknown,
  fallback: TrainerWorkspaceAdmission | undefined,
): TrainerWorkspaceAdmission | undefined {
  const record = asRecord(value);
  const status = pickEnum(asRawString(record?.status), [
    "root-missing", "project-found", "managed", "browse", "ignored",
  ] as const);
  if (!record || !status) return fallback;
  const reconciliation = asRecord(record.reconciliation);
  const recState = pickEnum(asRawString(reconciliation?.state), ["waiting", "retry-required"] as const);
  return {
    status,
    ...pickRawStrings(record, ["rootPath", "projectId", "projectName", "projectPath", "updatedAt"] as const, fallback),
    reconciliation: reconciliation && recState
      ? {
          reason: asRawString(reconciliation.reason) ?? "Workspace admission needs reconciliation.",
          jobId: pickRawStr(reconciliation, "jobId"),
          updatedAt: pickRawStr(reconciliation, "updatedAt") ?? new Date(0).toISOString(),
          state: recState,
          availableActions: Array.isArray(reconciliation.available_actions)
            ? reconciliation.available_actions.filter(
                (action): action is "continue-waiting" | "retry" | "abandon" =>
                  action === "continue-waiting" || action === "retry" || action === "abandon",
              )
            : [],
        }
      : fallback?.reconciliation,
  };
}

export function mapTrainerProjectsList(
  value: unknown,
  fallback: TrainerProjectsList | undefined,
): TrainerProjectsList | undefined {
  const record = asRecord(value);
  if (!record) return fallback;
  const rawProjects = Array.isArray(record.projects) ? record.projects : [];
  const projects = rawProjects
    .map((entry) => {
      const project = asRecord(entry);
      const projectPath = pickRawStr(project, "projectPath");
      if (!project || !projectPath?.trim()) return undefined;
      return {
        projectPath,
        projectName: pickRawStr(project, "projectName") ?? projectPath,
        adoptionMode: (pickEnum(pickRawStr(project, "adoptionMode"), ["managed", "browse", "ignored"] as const) ??
          "managed") as TrainerProjectListEntry["adoptionMode"],
        identityStatus: pickEnum(
          pickRawStr(project, "identityStatus"),
          ["pending", "verified", "reconcile-required"] as const,
        ) as TrainerProjectListEntry["identityStatus"],
        isCurrent: pickBool(project, "isCurrent") ?? false,
        updatedAt: pickRawStr(project, "updatedAt"),
      };
    })
    .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));
  const rootPath = pickRawStr(record, "rootPath");
  if (projects.length === 0 && !rootPath) return fallback;
  return {
    rootPath: rootPath ?? fallback?.rootPath,
    projects: projects.length > 0 ? projects : fallback?.projects ?? [],
  };
}
