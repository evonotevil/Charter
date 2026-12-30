// 6.0 本机视角：返回时恢复筛选、多选和滚动。只存界面状态，不进档案。
import { platform } from "../platform/platform";
import type { Store } from "../state/store";
import type { FilingFilters, FilingTarget, QueueBucket, Range } from "./v6ports";

/** 6.0 界面默认关闭：浏览器地址加 ?v6，或把本机偏好 v6Preview 设为 1 才启用。5.6.1 界面不受影响。 */
export function v6On(): boolean {
  try { return new URLSearchParams(location.search).has("v6") || platform().prefGet("v6Preview") === "1"; } catch { return false; }
}

export type FilingStatus = "" | "todo" | "followUp" | "waiting";
/** 用户自己的筛选：范围加联系进度，返回、放宽和恢复时一起走。 */
export interface CalendarScope { filters: FilingFilters; status: FilingStatus }
export interface CalendarView extends CalendarScope { key: string | null; picked: string[]; scroll: number }
export type HomeChip = "" | Exclude<QueueBucket, "missingSource">;
export interface HomeView { chip: HomeChip; query: string; scroll: number }
const memory: { root?: string; calendar?: CalendarView; home?: HomeView } = {};
export const plainScope = (): CalendarScope => ({ filters: { group: "", company: "", party: "", range: 365 as Range }, status: "" });
/** 品牌、公司或中介已经不在时去掉那一项，不留下看不见也清不掉的条件。 */
export function liveScope(store: Store, s: CalendarScope): CalendarScope {
  const f = s.filters;
  return { status: s.status, filters: { ...f, group: f.group && store.companyIDsForFilter(f.group) ? f.group : "", company: store.company(f.company) ? f.company : "", party: store.party(f.party) ? f.party : "" } };
}
/** 从别处点开一件申报：能看见就不动筛选；看不见才放宽，并留着原来的以便恢复。 */
export function landOn(target: FilingTarget, own: CalendarScope, statusOf: (key: string) => FilingStatus): { scope: CalendarScope; key: string | null; back: CalendarScope | null; miss: FilingTarget | null } {
  if (target.kind !== "open") return { scope: own, key: null, back: null, miss: target };
  const key = target.obligation.key, hidden = !!own.status && statusOf(key) !== own.status;
  const back = target.adjusted.length || hidden ? own : null;
  return { scope: { filters: target.filters, status: hidden ? "" : own.status }, key, back, miss: null };
}
/** 换档案后不沿用上一份档案的视角。 */
export function viewMemory(store: Store) {
  if (memory.root !== store.folder.root) { memory.root = store.folder.root; memory.calendar = undefined; memory.home = undefined; }
  return memory;
}
