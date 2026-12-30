// 搜索结果的分组。公司、人员、中介、文件由业务层检索；申报暂由界面补一组，后端支持 filing 后删除。
import * as D from "../domain/day";
import type { Obligation } from "../domain/engine";
import { matchesSearch, searchForms } from "../domain/search";
import type { Store } from "../state/store";
import type { Ports, SearchHit, SearchKind } from "./v6ports";

export type Scope = "all" | "filing" | SearchKind;
export const scopeLabel: Record<Scope, string> = { all: "全部", company: "公司", filing: "申报", document: "文件", person: "人员", party: "中介" };
export const scopeOrder: Scope[] = ["all", "company", "filing", "document", "person", "party"];
export type Hit = { id: string; title: string; sub: string } & ({ kind: "found"; hit: SearchHit } | { kind: "filing"; o: Obligation });
export interface Section { scope: Exclude<Scope, "all">; hits: Hit[]; total: number }

export function searchSections(store: Store, ports: Ports, raw: string, scope: Scope, group: string | null = null): Section[] {
  const q = raw.trim(); if (!q) return [];
  const limit = scope === "all" ? 5 : 60, out: Section[] = [];
  for (const s of scopeOrder) {
    if (s === "all" || (scope !== "all" && scope !== s)) continue;
    if (s === "filing") {
      const words = q.normalize("NFKC").split(/\s+/).filter(Boolean).map(searchForms);
      const inScope = store.companyIDsForFilter(group);
      const all = store.openObligations.filter((o) => { if (inScope && !inScope.has(o.company.id)) return false; const f = [o.rule.name, o.rule.localName ?? "", o.company.name, ...o.company.aliases].filter(Boolean); return words.every((w) => matchesSearch(w, f)); }).sort((a, b) => a.due.localeCompare(b.due));
      if (all.length) out.push({ scope: s, total: all.length, hits: all.slice(0, limit).map((o) => ({ kind: "filing", id: `filing:${o.key}`, o, title: `${o.rule.name} · ${o.company.name}`, sub: `${D.long(o.due)}截止` })) });
      continue;
    }
    const r = ports.search({ group, query: q, kinds: [s], limit });
    if (r.kind === "ready" && r.total) out.push({ scope: s, total: r.total, hits: r.hits.map((hit) => ({ kind: "found", id: `${hit.kind}:${hit.id}`, hit, title: hit.title, sub: hit.subtitle })) });
  }
  return out;
}
