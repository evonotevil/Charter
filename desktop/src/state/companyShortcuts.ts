import { platform } from "../platform/platform";
import type { Store } from "./store";
import { resolveWorkspaceScope, type WorkspaceRequest } from "./workspaceScope";

const recentLimit = 5;
const prefKey = (s: Store) => "companyShortcuts:" + s.folder.root;
type Shortcuts = { pinned: string[]; recent: string[] };
export interface CompanyShortcutUpdate {
  session: string;
  companyID: string;
  action: "visit" | "pin" | "unpin" | "forget";
}

// 旧档案可能有缺失或重复的 ID，不能将快捷入口指向碰巧排在前面的公司。
function companyIDCounts(s: Store) {
  const counts = new Map<string, number>();
  for (const { id } of s.data.companies) {
    if (typeof id === "string" && id.trim()) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

function decode(raw: string | null, counts: ReadonlyMap<string, number>): Shortcuts {
  const empty = { pinned: [], recent: [] };
  if (!raw) return empty;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return empty; }
  if (!value || typeof value !== "object") return empty;
  const ids = (list: unknown) => Array.isArray(list)
    ? [...new Set(list.filter((id): id is string => typeof id === "string" && counts.get(id) === 1))]
    : [];
  return {
    pinned: ids("pinned" in value ? value.pinned : null),
    recent: ids("recent" in value ? value.recent : null).slice(0, recentLimit),
  };
}

/** 只读本机当前档案的快捷入口。旧版 recentCompanies 未区分档案，不能推断其归属。 */
export function getCompanyShortcuts(s: Store, request: WorkspaceRequest) {
  const scope = resolveWorkspaceScope(s, request);
  if (scope.kind !== "ready") return scope;
  const { group, session, companyIDs } = scope;
  let raw: string | null;
  try { raw = platform().prefGet(prefKey(s)); } catch { return { kind: "storageFailed" as const }; }
  const { pinned, recent } = decode(raw, companyIDCounts(s));
  const visible = (id: string) => !companyIDs || companyIDs.has(id);
  return { kind: "ready" as const, session, group, pinned: pinned.filter(visible), recent: recent.filter(visible) };
}

/** 最近和固定各自独立。品牌只影响展示，写入时保留其他品牌的入口。 */
export function updateCompanyShortcuts(s: Store, request: CompanyShortcutUpdate) {
  const scope = resolveWorkspaceScope(s, { session: request.session });
  if (scope.kind !== "ready") return scope;
  const counts = companyIDCounts(s);
  const { companyID, action } = request;
  if (counts.get(companyID) !== 1) return { kind: "invalidCompany" as const };

  const p = platform(), key = prefKey(s);
  try {
    const raw = p.prefGet(key);
    const next = decode(raw, counts);
    const other = (id: string) => id !== companyID;
    switch (action) {
      case "visit": next.recent = [companyID, ...next.recent.filter(other)].slice(0, recentLimit); break;
      case "forget": next.recent = next.recent.filter(other); break;
      case "pin": if (!next.pinned.includes(companyID)) next.pinned.unshift(companyID); break;
      case "unpin": next.pinned = next.pinned.filter(other); break;
    }
    const value = next.recent.length || next.pinned.length ? JSON.stringify(next) : null;
    if (raw !== value) {
      p.prefSet(key, value);
      // 桌面适配器会吞掉 localStorage 异常，回读成功后才能确认保存。
      if (p.prefGet(key) !== value) return { kind: "storageFailed" as const };
    }
    return { kind: "saved" as const };
  } catch { return { kind: "storageFailed" as const }; }
}
