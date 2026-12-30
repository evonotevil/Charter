import { daysLeft, type Obligation } from "../domain/engine";
import type { FilingFilters } from "../domain/filingTarget";
import { scopedOpenFilings } from "./filingScope";
import type { Store } from "./store";
import { resolveWorkspaceScope } from "./workspaceScope";

/** 只记录页面视角，避免把业务对象、发信正文或旧的申报状态塞进历史。 */
export interface CalendarView {
  filters: FilingFilters;
  key: string | null;
  picked: string[];
  scroll: number;
  status?: "" | "todo" | "followUp" | "waiting";
  /** 从搜索进入时可能临时放宽筛选。原视角单独保存，不能覆盖为放宽后的范围。 */
  originalFilters?: FilingFilters;
}

function scopeFor(s: Store, session: string, filters: FilingFilters) {
  const scope = resolveWorkspaceScope(s, { session, group: filters.group });
  if (scope.kind !== "ready") return scope;
  if (filters.company && (s.data.companies.filter(c => c.id === filters.company).length !== 1 ||
      (scope.companyIDs && !scope.companyIDs.has(filters.company)))) return { kind: "invalidScope" as const };
  if (filters.party && s.data.parties.filter(p => p.id === filters.party).length !== 1)
    return { kind: "invalidScope" as const };
  return scope;
}

function visible(s: Store, o: Obligation, filters: FilingFilters, status: CalendarView["status"]) {
  if (filters.company && o.company.id !== filters.company) return false;
  if (filters.party && s.responsibleParty(o)?.id !== filters.party) return false;
  if (filters.range && daysLeft(o, s.today) > filters.range) return false;
  if (!status) return true;
  const follow = s.filingFollowUp(o);
  return status === (!follow ? "todo" : follow.needsFollowUp ? "followUp" : "waiting");
}

/** 进退之前可能已办结、改期、跨日或换了中介。只恢复仍可见的完整键，绝不改选下一期。 */
export function restoreCalendarView(s: Store, { session, view }: { session: string; view: CalendarView }) {
  const scope = scopeFor(s, session, view.filters);
  if (scope.kind !== "ready") return scope;
  const original = view.originalFilters && scopeFor(s, session, view.originalFilters);
  if (original && original.kind !== "ready") return original;

  const wanted = new Set(view.picked);
  if (view.key) wanted.add(view.key);
  const candidates = scopedOpenFilings(s, null).filter(o => wanted.has(o.key));
  const allowed = (filters: FilingFilters, ids: ReadonlySet<string> | null) => new Set(candidates
    .filter(o => (!ids || ids.has(o.company.id)) && visible(s, o, filters, view.status))
    .map(o => o.key));
  let keys = allowed(view.filters, scope.companyIDs);
  const key = view.key && keys.has(view.key) ? view.key : null;
  // 临时打开的事项已消失时，退回用户原有的筛选。不要将过期的放宽条件留给其他事项。
  const revert = !key && view.originalFilters;
  if (revert && original) keys = allowed(revert, original.companyIDs);
  const picked = [...new Set(view.picked)];
  const restored: CalendarView = {
    filters: { ...(revert || view.filters) },
    key, picked: picked.filter(k => keys.has(k)), status: view.status ?? "",
    scroll: !revert && Number.isFinite(view.scroll) ? Math.max(0, view.scroll) : 0,
    ...(!revert && view.originalFilters && { originalFilters: { ...view.originalFilters } }),
  };
  return { kind: "ready" as const, view: restored, unavailableKey: key ? null : view.key,
    removedPicked: picked.filter(k => !keys.has(k)) };
}
