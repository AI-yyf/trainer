export interface RubricItemPayload {
  statement: string;
  anchor: string;
  criteria?: string[];
}

export interface CardRubricPayload {
  subjectFamily?: string;
  anchorText?: string;
  rubricItems?: RubricItemPayload[];
  cardConfig?: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function normalizeRubricItems(raw: unknown): RubricItemPayload[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const items: RubricItemPayload[] = [];
  for (const entry of raw) {
    const rec = asRecord(entry);
    if (!rec) continue;
    const statement = typeof rec.statement === 'string'
      ? rec.statement.trim()
      : typeof rec.text === 'string'
        ? rec.text.trim()
        : '';
    const anchor = typeof rec.anchor === 'string' ? rec.anchor.trim() : '';
    if (!statement || !anchor) continue;
    const criteria = Array.isArray(rec.criteria)
      ? rec.criteria.filter((c): c is string => typeof c === 'string' && c.trim().length > 0).map((c) => c.trim()).slice(0, 3)
      : undefined;
    items.push({ statement, anchor, ...(criteria && criteria.length > 0 ? { criteria } : {}) });
  }
  return items.length > 0 ? items : undefined;
}

export function extractCardRubricPayload(raw: unknown): CardRubricPayload {
  const rec = asRecord(raw);
  if (!rec) return {};
  const cardConfig = asRecord(rec.card_config ?? rec.cardConfig);
  const rawFamily = rec.subject_family ?? rec.subjectFamily ?? cardConfig?.subject_family;
  const subjectFamily = typeof rawFamily === 'string' && rawFamily.trim() ? rawFamily.trim().toLowerCase() : undefined;
  const rawAnchor = rec.anchor_text ?? rec.anchorText;
  const anchorText = typeof rawAnchor === 'string' && rawAnchor.trim() ? rawAnchor : undefined;
  const rubricItems = normalizeRubricItems(rec.rubric_items ?? rec.rubricItems);
  return {
    ...(subjectFamily ? { subjectFamily } : {}),
    ...(anchorText ? { anchorText } : {}),
    ...(rubricItems ? { rubricItems } : {}),
    ...(cardConfig ? { cardConfig } : {}),
  };
}
