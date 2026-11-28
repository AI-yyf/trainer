export const CANONICAL_ASSISTANCE_LEVELS = [
  'independent',
  'hint',
  'guided',
  'demonstrated',
  'unknown',
] as const;

export type AssistanceLevel = (typeof CANONICAL_ASSISTANCE_LEVELS)[number];

const ALIAS_MAP: Record<string, AssistanceLevel> = {
  independent: 'independent',
  none: 'independent',
  unassisted: 'independent',
  self: 'independent',
  hint: 'hint',
  light_hint: 'hint',
  minor_hint: 'hint',
  hint_level_1: 'hint',
  hint_level_2: 'hint',
  hint_level_3: 'hint',
  guided: 'guided',
  assisted: 'guided',
  scaffold: 'guided',
  scaffolded: 'guided',
  walkthrough: 'guided',
  partial_solution: 'guided',
  code_help: 'guided',
  demonstrated: 'demonstrated',
  solution: 'demonstrated',
  direct_answer: 'demonstrated',
  full_answer: 'demonstrated',
  revealed: 'demonstrated',
  worked_example: 'demonstrated',
  unknown: 'unknown',
};

export function normalizeAssistanceLevel(raw: unknown): AssistanceLevel {
  const key = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, '_');
  if (!key) {
    return 'unknown';
  }
  return ALIAS_MAP[key] ?? 'unknown';
}

export function isIndependentAssistance(raw: unknown): boolean {
  return normalizeAssistanceLevel(raw) === 'independent';
}

export function isAssistedLevel(raw: unknown): boolean {
  const level = normalizeAssistanceLevel(raw);
  return level === 'hint' || level === 'guided' || level === 'demonstrated';
}
