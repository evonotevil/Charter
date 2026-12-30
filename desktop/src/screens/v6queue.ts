// 把待办队列的定位信息变成界面上的一行字。分类、排序和数量都由业务层给，这里不重算。
import * as D from "../domain/day";
import type { Obligation } from "../domain/engine";
import { documentLabel } from "../domain/models";
import type { Store } from "../state/store";
import type { QueueRow } from "./v6ports";

export interface QueueLine { id: string; badge: string; tone: "bad" | "warn"; title: string; sub: string; obligation?: Obligation; documentID?: string; canWrite: boolean; follow: boolean }

export function describe(store: Store, r: QueueRow): QueueLine | null {
  if (r.key === undefined) {
    const d = store.data.documents.find((x) => x.id === r.documentID); if (!d) return null;
    return { id: `d:${d.id}`, badge: r.kind === "expiredFile" ? "已过期" : "找不到文件", tone: r.kind === "expiredFile" ? "bad" : "warn", title: documentLabel(d, store.docType(d.typeID)?.name), sub: store.nameOf(d.owner), documentID: d.id, canWrite: false, follow: false };
  }
  const o = store.openObligations.find((x) => x.key === r.key); if (!o) return null;
  const left = D.daysBetween(store.today, r.due), who = store.responsibleParty(o)?.name ?? "未指定中介", f = r.followUp;
  const late = r.kind === "followUp" ? `，${left ? `${left} 天后截止` : "今天截止"}` : "";
  return { id: `o:${r.key}`, badge: left < 0 ? `逾期 ${-left} 天` : r.kind === "followUp" ? "该跟进" : left ? `${left} 天后` : "今天", tone: left < 0 ? "bad" : "warn", title: o.rule.name,
    sub: `${o.company.name} · ${f ? `${D.short(f.since)}已联系 ` : ""}${who}${late}`, obligation: o, canWrite: !f || f.needsFollowUp, follow: !!f };
}

/** 同一家中介有两件以上还没联系的，提示一起写。只含队列里的事项，不扩大范围。 */
export function batchHint(store: Store, rows: QueueRow[]): { partyID: string; name: string; keys: string[] } | null {
  const by = new Map<string, string[]>();
  for (const r of rows) { if (r.key === undefined || r.followUp) continue; const o = store.openObligations.find((x) => x.key === r.key), p = o && store.responsibleParty(o); if (p) by.set(p.id, [...(by.get(p.id) ?? []), r.key]); }
  const best = [...by].filter(([, k]) => k.length > 1).sort((a, b) => b[1].length - a[1].length)[0];
  return best ? { partyID: best[0], name: store.party(best[0])?.name ?? "", keys: best[1] } : null;
}
