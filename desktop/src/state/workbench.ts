import { addDays } from "../domain/day";
import type { Freshness, Obligation } from "../domain/engine";
import { generatesObligations, inView, isMissing } from "../domain/models";
import { platform } from "../platform/platform";
import type { Store } from "./store";
import { resolveWorkspaceScope, type WorkspaceRequest } from "./workspaceScope";

function summary<T extends { companyID: string }>(rows: T[]) {
  return { count: rows.length, companyCount: new Set(rows.map(row => row.companyID)).size, rows };
}

const filingRow = (o: Obligation) => ({ companyID: o.company.id, key: o.key });

function filingSummary(s: Store, group: string | null, companyIDs: ReadonlySet<string> | null, horizon: number) {
  const end = addDays(s.today, horizon);
  const open = s.complianceOn ? s.openObligations.filter(o => !companyIDs || companyIDs.has(o.company.id)) : [];
  const overdue = open.filter(o => o.due < s.today).map(filingRow);
  const dueToday = open.filter(o => o.due === s.today).map(filingRow);
  const upcoming = open.filter(o => o.due > s.today && o.due <= end).map(filingRow);
  // 跟进按联系日计算，可能与截止日分组重叠，也可能落在窗口外。
  const followUps = s.complianceOn ? s.dueFollowUps(group).map(({ obligation }) => filingRow(obligation)) : [];
  const all = new Map([...overdue, ...dueToday, ...upcoming, ...followUps].map(row => [row.key, row]));
  return {
    overdue: summary(overdue), dueToday: summary(dueToday), upcoming: summary(upcoming),
    followUps: summary(followUps), all: summary([...all.values()]),
  };
}

type FileAlert = Exclude<Freshness["kind"], "valid" | "superseded">;
type ItemRow = { companyID: string; typeID: string };

function fileSummary(s: Store, companyIDs: ReadonlySet<string> | null) {
  const missing: ItemRow[] = [];
  const alerts: Record<FileAlert, (ItemRow & { documentID: string })[]> = {
    fileMissing: [], expired: [], expiring: [], needsUpdate: [], unknown: [],
  };
  for (const company of s.data.companies) {
    const companyID = company.id;
    if (!generatesObligations(company.status) || (companyIDs && !companyIDs.has(companyID))) continue;
    for (const item of s.archive(company)) {
      const { typeID, custody, state } = item;
      // 与 archiveCounts 一致，缺件按条目计。主文件缺源的条目也计入缺件。
      if (custody === "mine" && (isMissing(state) || state.kind === "fileMissing")) missing.push({ companyID, typeID });
      // 与 companyFileAlerts 一致，同类多份现行文件逐份计，不能与缺件直接相加。
      if (!item.document || !inView(custody)) continue;
      for (const doc of [item.document, ...item.others]) {
        const { kind } = s.freshness(doc);
        if (kind !== "valid" && kind !== "superseded") alerts[kind].push({ companyID, typeID, documentID: doc.id });
      }
    }
  }
  return {
    missing: summary(missing), fileMissing: summary(alerts.fileMissing), expired: summary(alerts.expired),
    expiring: summary(alerts.expiring), needsUpdate: summary(alerts.needsUpdate), unknown: summary(alerts.unknown),
  };
}

/** 整封联络草稿属于同一次编辑。跨品牌草稿只在能看到全部涉及公司的范围显示。 */
function draftHandles(s: Store, session: string, companyIDs: ReadonlySet<string> | null) {
  if (!s.complianceOn) return [];
  const list = s.filingDrafts.list(session);
  if (list.kind !== "listed") return [];
  const edited = list.requests.filter(r => r.edited).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  if (!companyIDs || !edited.length) return edited;
  const visible = new Set(s.allObligations.filter(o => companyIDs.has(o.company.id)).map(o => o.key));
  return edited.filter(r => r.keys.every(key => visible.has(key)));
}

/** 只读工作台。截止日窗口为从明天起的 0–365 天，文件有效期仍按档案规则判断。 */
export function getWorkbench(s: Store, request: WorkspaceRequest & { horizon?: number }) {
  const scope = resolveWorkspaceScope(s, request);
  if (scope.kind !== "ready") return scope;
  const { session, group, companyIDs } = scope;
  const days = request.horizon ?? 30;
  const horizon = Number.isFinite(days) ? Math.max(0, Math.min(365, Math.trunc(days))) : 30;
  const unverified = s.unverified
    .filter(({ item }) => (!companyIDs || companyIDs.has(item.companyID)) && s.company(item.companyID))
    .map(({ kind, item }) => ({ kind, id: item.id, companyID: item.companyID }));
  return {
    kind: "ready" as const, session, group, horizon,
    filings: filingSummary(s, group, companyIDs, horizon), files: fileSummary(s, companyIDs),
    unverified: summary(unverified), drafts: draftHandles(s, session, companyIDs),
  };
}

type FilingTask = ReturnType<typeof filingRow> & { due: Obligation["due"]; followUp?: ReturnType<Store["filingFollowUp"]> };
type FilingBucket = "overdue" | "followUp" | "dueSoon" | "waiting";

// 日期、标识均用固定顺序比较，不依赖系统语言或档案读入顺序。
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const byDue = (a: FilingTask, b: FilingTask) => compare(a.due, b.due) || compare(a.key, b.key);
const byFollowUp = (a: FilingTask, b: FilingTask) =>
  compare(a.followUp?.due ?? a.due, b.followUp?.due ?? b.due) || byDue(a, b);

function queueFilings(s: Store, companyIDs: ReadonlySet<string> | null) {
  const rows: { [K in FilingBucket]: (FilingTask & { kind: K })[] } = {
    overdue: [], followUp: [], dueSoon: [], waiting: [],
  };
  if (!s.complianceOn) return rows;
  const end = addDays(s.today, 30);
  // openObligations 已按完整事项键区分同日变更。每件只分一次，逾期优先于跟进和等待。
  for (const o of s.openObligations) {
    if (companyIDs && !companyIDs.has(o.company.id)) continue;
    const followUp = s.filingFollowUp(o);
    const task = { ...filingRow(o), due: o.due, ...(followUp && { followUp }) };
    if (o.due < s.today) rows.overdue.push({ ...task, kind: "overdue" });
    else if (followUp?.needsFollowUp) rows.followUp.push({ ...task, kind: "followUp" });
    else if (followUp) rows.waiting.push({ ...task, kind: "waiting" });
    else if (o.due <= end) rows.dueSoon.push({ ...task, kind: "dueSoon" });
  }
  rows.overdue.sort(byDue);
  rows.followUp.sort(byFollowUp);
  rows.waiting.sort(byFollowUp);
  rows.dueSoon.sort(byDue);
  return rows;
}

/** 总览待办只列当前可处理的任务。等待与缺件公司另有可打开的清单，预览不影响总数。 */
export function getWorkQueue(s: Store, request: WorkspaceRequest) {
  const scope = resolveWorkspaceScope(s, request);
  if (scope.kind !== "ready") return scope;
  const { session, group, companyIDs } = scope;
  const { overdue, followUp, dueSoon, waiting } = queueFilings(s, companyIDs);
  const files = fileSummary(s, companyIDs);
  const fileRows = <K extends "expiredFile" | "missingSource">(kind: K, rows: typeof files.expired.rows) =>
    rows.map(({ companyID, documentID }) => ({ kind, companyID, documentID }))
      .sort((a, b) => compare(a.companyID, b.companyID) || compare(a.documentID, b.documentID));
  const expiredFile = fileRows("expiredFile", files.expired.rows);
  const missingSource = fileRows("missingSource", files.fileMissing.rows);
  const missingCompanies = [...new Set(files.missing.rows.map(r => r.companyID))].sort().map(companyID => ({ companyID }));
  const rows = { overdue, expiredFile, followUp, dueSoon, missingSource, waiting, missingCompanies };
  const counts = {
    overdue: overdue.length, expiredFile: expiredFile.length, followUp: followUp.length, dueSoon: dueSoon.length,
    missingSource: missingSource.length, waiting: waiting.length, missingCompanies: missingCompanies.length,
  };
  const items = [...overdue, ...expiredFile, ...followUp, ...dueSoon, ...missingSource];
  let collapsed = false;
  try { collapsed = platform().prefGet("workQueueCollapsed:" + s.folder.root) === "1"; } catch { /* 默认展开 */ }
  return { kind: "ready" as const, session, group, items, preview: items.slice(0, 3), counts, rows, collapsed };
}

export function setWorkQueueCollapsed(s: Store, session: string, collapsed: boolean) {
  const scope = resolveWorkspaceScope(s, { session });
  if (scope.kind !== "ready") return scope;
  const key = "workQueueCollapsed:" + s.folder.root;
  try {
    const value = collapsed ? "1" : null;
    platform().prefSet(key, value);
    if (platform().prefGet(key) === value) return { kind: "saved" as const };
  } catch { /* 返回失败，不修改档案 */ }
  return { kind: "storageFailed" as const };
}
