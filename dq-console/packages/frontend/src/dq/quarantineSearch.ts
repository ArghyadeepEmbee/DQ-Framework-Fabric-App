// Live search of the Quarantine list: keep the records that match what is typed, best matches first.

/** The text of one record that the search looks at, from the most to the least important field. */
export interface SearchFields {
  recordKey: string;
  ruleId: string;
  datasetId: string;
  /** reason, status, severity, assignee, suggestion */
  labels: string[];
  /** the record's values (record_json) */
  record: string;
}

// lower rank = better match
const EXACT_KEY = 0;
const KEY_STARTS = 1;
const KEY_HAS = 2;
const RULE_OR_DATASET = 3;
const LABEL = 4;
const VALUE = 5;

/** How well one word matches a record, or null when it does not match at all. */
function termRank(term: string, f: SearchFields): number | null {
  const key = f.recordKey.toLowerCase();
  if (key === term) return EXACT_KEY;
  if (key.startsWith(term)) return KEY_STARTS;
  if (key.includes(term)) return KEY_HAS;
  if (f.ruleId.toLowerCase().includes(term) || f.datasetId.toLowerCase().includes(term)) return RULE_OR_DATASET;
  if (f.labels.some((l) => l.toLowerCase().includes(term))) return LABEL;
  if (f.record.toLowerCase().includes(term)) return VALUE;
  return null;
}

/** The words of a search, lower case; empty when nothing is typed. */
export const searchTerms = (q: string) => q.toLowerCase().split(/\s+/).filter(Boolean);

/**
 * Keeps the items in which every typed word is found, ordered by how well they match
 * (record key first, then rule and dataset, then the other labels, then the record's values).
 * Items that match equally keep their order. With nothing typed the list is returned as it is.
 */
export function searchRank<T>(items: T[], q: string, fieldsOf: (item: T) => SearchFields): T[] {
  const terms = searchTerms(q);
  if (!terms.length) return items;
  const hits: { item: T; score: number; i: number }[] = [];
  items.forEach((item, i) => {
    const f = fieldsOf(item);
    let score = 0;
    for (const t of terms) {
      const r = termRank(t, f);
      if (r === null) return;
      score += r;
    }
    hits.push({ item, score, i });
  });
  return hits.sort((a, b) => a.score - b.score || a.i - b.i).map((h) => h.item);
}

/** Splits a text around the typed words, so the matching parts can be highlighted. */
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const terms = searchTerms(q).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!terms.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${terms.join('|')})`, 'gi');
  return text.split(re).filter((p) => p !== '').map((p) => ({ text: p, hit: terms.some((t) => new RegExp(`^${t}$`, 'i').test(p)) }));
}
