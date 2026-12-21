import { type TrainerToolActivity } from "../../../../shared/src/protocol";

function isTerminalAgentActivityStatus(status: TrainerToolActivity["status"]): boolean {
  return status === "succeeded" || status === "failed" || status === "skipped";
}

function hasNonEmptyActivityArgs(args: Record<string, unknown> | undefined): boolean {
  return Boolean(
    args && typeof args === "object" && !Array.isArray(args) && Object.keys(args).length > 0,
  );
}

function hasNonEmptyActivityResult(result: unknown): boolean {
  if (result === undefined || result === null) return false;
  if (typeof result === "string") return result.trim().length > 0;
  if (Array.isArray(result)) return result.length > 0;
  if (typeof result === "object") return Object.keys(result as Record<string, unknown>).length > 0;
  return true;
}

export function mergeAgentActivities(
  current: readonly TrainerToolActivity[] | undefined,
  incoming: readonly TrainerToolActivity[] | undefined,
): TrainerToolActivity[] {
  const result: TrainerToolActivity[] = [];
  const indexById = new Map<string, number>();
  for (const item of current ?? []) {
    if (!item?.id) continue;
    const existingIdx = indexById.get(item.id);
    if (existingIdx !== undefined) {
      result[existingIdx] = { ...item };
    } else {
      indexById.set(item.id, result.length);
      result.push({ ...item });
    }
  }
  for (const inc of incoming ?? []) {
    if (!inc?.id) continue;
    const existingIdx = indexById.get(inc.id);
    if (existingIdx === undefined) {
      indexById.set(inc.id, result.length);
      result.push({ ...inc });
      continue;
    }
    const cur = result[existingIdx];
    const curTerminal = isTerminalAgentActivityStatus(cur.status);
    const incTerminal = isTerminalAgentActivityStatus(inc.status);
    let status: TrainerToolActivity["status"] = cur.status;
    if (!curTerminal && incTerminal) {
      status = inc.status;
    } else if (curTerminal && incTerminal) {
      status =
        !hasNonEmptyActivityResult(cur.result) && hasNonEmptyActivityResult(inc.result)
          ? inc.status
          : cur.status;
    }
    const mergedArgs =
      hasNonEmptyActivityArgs(cur.args) && hasNonEmptyActivityArgs(inc.args)
        ? { ...inc.args, ...cur.args }
        : hasNonEmptyActivityArgs(cur.args)
          ? cur.args
          : hasNonEmptyActivityArgs(inc.args)
            ? inc.args
            : (cur.args ?? inc.args);
    const mergedResult =
      status === inc.status && hasNonEmptyActivityResult(inc.result)
        ? inc.result
        : hasNonEmptyActivityResult(cur.result)
          ? cur.result
          : hasNonEmptyActivityResult(inc.result)
            ? inc.result
            : (cur.result ?? inc.result);
    const mergedStep =
      typeof cur.step === "number" && typeof inc.step === "number"
        ? Math.max(cur.step, inc.step)
        : (cur.step ?? inc.step);
    result[existingIdx] = {
      id: cur.id,
      name: cur.name?.trim() ? cur.name : inc.name,
      status,
      ...(mergedArgs !== undefined ? { args: mergedArgs } : {}),
      ...(mergedResult !== undefined ? { result: mergedResult } : {}),
      ...(mergedStep !== undefined ? { step: mergedStep } : {}),
    };
  }
  return result;
}
