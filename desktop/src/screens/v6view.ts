// 6.0 本机视角：返回时恢复筛选、多选和滚动。只存界面状态，不进档案。
import { platform } from "../platform/platform";
import type { Store } from "../state/store";
import type { FilingFilters, QueueBucket } from "./v6ports";

/** 6.0 界面默认关闭：浏览器地址加 ?v6，或把本机偏好 v6Preview 设为 1 才启用。5.6.1 界面不受影响。 */
export function v6On(): boolean {
  try { return new URLSearchParams(location.search).has("v6") || platform().prefGet("v6Preview") === "1"; } catch { return false; }
}

export interface CalendarView { filters: FilingFilters; key: string | null; picked: string[]; scroll: number }
export type HomeChip = "" | Exclude<QueueBucket, "missingSource">;
export interface HomeView { chip: HomeChip; query: string; scroll: number }
const memory: { root?: string; calendar?: CalendarView; home?: HomeView } = {};
/** 换档案后不沿用上一份档案的视角。 */
export function viewMemory(store: Store) {
  if (memory.root !== store.folder.root) { memory.root = store.folder.root; memory.calendar = undefined; memory.home = undefined; }
  return memory;
}
