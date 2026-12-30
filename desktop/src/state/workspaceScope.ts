import { ungrouped, type Store } from "./store";

export interface WorkspaceRequest {
  session: string;
  /** 未指定、null 或空串为全部。沿用 Router 的未归入品牌标识。 */
  group?: string | null;
}

/** 已删除或有歧义的品牌不能静默扩大为全部公司。调用者只读使用 Store 缓存的成员集。 */
export function resolveWorkspaceScope(s: Store, request: WorkspaceRequest) {
  const { session } = request;
  if (!session || session !== s.filingSession) return { kind: "sessionMismatch" as const };
  if (s.isLoading || s.loadFailed || s.isImporting) return { kind: "unavailable" as const };
  const group = request.group === "" ? null : request.group ?? null;
  if (group !== null) {
    const matches = s.data.groups.filter(g => g.id === group).length;
    if (typeof group !== "string" || !group.trim() || matches !== (group === ungrouped ? 0 : 1))
      return { kind: "invalidScope" as const };
  }
  const companyIDs: ReadonlySet<string> | null = s.companyIDsForFilter(group);
  if (group && !companyIDs) return { kind: "invalidScope" as const };
  return { kind: "ready" as const, session, group, companyIDs };
}
