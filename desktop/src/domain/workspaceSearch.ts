import { searchForms } from "./search";

export type SearchKind = "company" | "person" | "party" | "document" | "filing";
const matchFields = ["title", "subtitle", "alias", "identifier", "context"] as const;
export type SearchMatchField = typeof matchFields[number];
const nameFields = ["title", "identifier", "alias"] as const;
export interface SearchEntry {
  kind: SearchKind;
  id: string;
  title: string;
  subtitle: string;
  aliases?: readonly string[];
  identifiers?: readonly string[];
  context?: readonly string[];
  /** 改期后的实际截止日，只用于同等相关的申报排序。 */
  filingDue?: string;
}

type Hit = Pick<SearchEntry, "id" | "title" | "subtitle"> &
  ({ kind: "filing"; key: string } | { kind: Exclude<SearchKind, "filing"> });
export type SearchHit = Hit & { matchedFields: SearchMatchField[] };
interface Row {
  hit: Hit;
  filingDue?: string;
  fields: Record<SearchMatchField, string[]>;
}

function forms(values: readonly string[], memo?: Map<string, string[]>) {
  if (!values.length) return [];
  const result = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string") continue;
    let variants = memo?.get(value);
    if (!variants) {
      variants = [...searchForms(value.replace(/\s+/g, " "))];
      memo?.set(value, variants);
    }
    if (values.length === 1) return variants;
    for (const form of variants) result.add(form);
  }
  return [...result];
}

// 数值越小越靠前。每个字段单独匹配，避免姓名和证件号码拼接出不存在的词。
function rank({ fields }: Row, variants: readonly string[]): number {
  let best = Infinity;
  for (const term of variants) {
    for (const field of nameFields) {
      for (const name of fields[field]) {
        if (name === term) {
          if (field !== "alias") return 0;
          best = 1;
        } else if (best > 2) {
          const pos = name.indexOf(term);
          if (pos >= 0) best = pos === 0 ? 2 : 3;
        }
      }
    }
    if (best > 4 && (fields.subtitle.some(v => v.includes(term)) || fields.context.some(v => v.includes(term)))) best = 4;
  }
  return best;
}

function score(row: Row, phrase: string[], tokens: string[][]) {
  const whole = rank(row, phrase);
  if (tokens.length === 1 || whole <= 2) return whole;
  // 允许分词命中不同字段。仅完整短语享有精确匹配优先级。
  let worst = 2;
  for (const token of tokens) {
    const part = rank(row, token);
    if (part === Infinity) return Infinity;
    worst = Math.max(worst, part);
  }
  return Math.min(whole, worst);
}

/** 只保留可展示字段及预计算的匹配词。索引的生命周期由工作区管理。 */
export function createWorkspaceIndex(entries: readonly SearchEntry[]) {
  const unique = new Map<string, SearchEntry | null>();
  for (const entry of entries) {
    if (typeof entry.id !== "string" || !entry.id.trim()) continue;
    const key = entry.kind + ":" + entry.id;
    unique.set(key, unique.has(key) ? null : entry);
  }
  const rows: Row[] = [];
  const memo = new Map<string, string[]>();
  for (const entry of unique.values()) {
    if (!entry || typeof entry.title !== "string" || !entry.title.trim()) continue;
    const { kind, id, title, subtitle, identifiers = [], aliases = [], context = [] } = entry;
    rows.push({
      hit: kind === "filing" ? { kind, id, key: id, title, subtitle } : { kind, id, title, subtitle },
      filingDue: entry.filingDue,
      fields: { title: forms([title], memo), subtitle: forms([subtitle], memo), alias: forms(aliases, memo),
        identifier: forms(identifiers, memo), context: forms(context, memo) },
    });
  }

  // 同分顺序只排一次。查询时按匹配等级收集有限条结果，同时统计全部命中。
  const byName = new Intl.Collator("zh", { numeric: true }).compare;
  const priority = (kind: SearchKind) => kind === "company" ? 0 : kind === "filing" ? 1 : 2;
  rows.sort(({ hit: a, filingDue: da }, { hit: b, filingDue: db }) =>
    priority(a.kind) - priority(b.kind) ||
    (a.kind === "filing" ? (da ?? "").localeCompare(db ?? "") : 0) || byName(a.title, b.title) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : a.kind.localeCompare(b.kind)));

  function search(query: string, options: { kinds?: readonly SearchKind[]; limit?: number } = {}) {
    const text = query.trim().replace(/\s+/g, " ");
    const hits: SearchHit[] = [];
    if (!text) return { total: 0, hits };
    const phrase = forms([text]);
    const tokens = text.includes(" ") ? text.split(" ").map(t => forms([t])) : [phrase];
    const limit = Math.min(100, Math.max(0, Math.trunc(options.limit ?? 30)));
    const buckets: Row[][] = [[], [], [], [], []];
    let total = 0;
    for (const row of rows) {
      if (options.kinds && !options.kinds.includes(row.hit.kind)) continue;
      const index = score(row, phrase, tokens);
      if (index === Infinity) continue;
      total++;
      if (buckets[index].length < limit) buckets[index].push(row);
    }
    // 只为实际返回的结果汇总各分词的命中字段，不返回别名、编号或关联信息原文。
    const terms = tokens.flat();
    for (const bucket of buckets) {
      for (const { hit, fields } of bucket) {
        if (hits.length === limit) return { total, hits };
        const matchedFields = matchFields.filter(key => fields[key].some(value => terms.some(term => value.includes(term))));
        hits.push({ ...hit, matchedFields });
      }
    }
    return { total, hits };
  }
  return { search };
}
