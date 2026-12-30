// 6.0 界面与业务层之间的唯一接口。类型与 v6/backend@bc6512a 一致，页面只认这里的形状。
// 合入后端后走 livePorts；v6/frontend 单独开发时走 v6mock.ts，联调完成后整份删除。
import type * as D from "../domain/day";
import type { Obligation } from "../domain/engine";
import type { ObligationRecord, Party } from "../domain/models";
import type { Store } from "../state/store";
import { mockPorts } from "./v6mock";

export type Purpose = "handoff" | "followUp";
export type Channel = "email" | "message";
export type Range = 90 | 365 | 0;
export interface FilingFilters { group: string; company: string; party: string; range: Range }
export type ScopeError = { kind: "sessionMismatch" | "unavailable" | "invalidScope" };

export type FilingTarget =
  | { kind: "sessionMismatch" } | { kind: "unavailable" }
  | { kind: "notFound"; companyID?: string }
  | { kind: "completed"; record: ObligationRecord; obligation?: Obligation }
  | { kind: "notCurrent"; obligation: Obligation; current?: Obligation }
  | { kind: "open"; obligation: Obligation; filters: FilingFilters; originalFilters: FilingFilters; adjusted: (keyof FilingFilters)[] };

// ---------- 联络草稿 ----------
export interface ContactGroup { party: Party; obligations: Obligation[]; purpose: Purpose }
export interface Grouped { groups: ContactGroup[]; excluded: { key: string; reason: "notOpen" | "unassigned" }[] }
export interface DraftRequest { session: string; keys: readonly string[]; purpose: Purpose; channel: Channel }
export interface DraftSource {
  recipient: { partyID: string; partyName: string; contactID?: string; contactName: string; email: string; phone: string };
  items: { key: string; company: string; rule: string; due: D.Day; contactedOn?: D.Day; confirmations: number }[];
  generatedText: string;
}
export interface DraftHandle extends DraftRequest { revision: string }
/** list 返回的索引：没有正文，打开前先 validate。 */
export interface DraftEntry extends DraftHandle { edited: boolean; updatedAt?: number }
export interface Draft extends DraftEntry { source: DraftSource; text: string }
export type DraftChange = "recipient" | "due" | "details" | "contacted" | "template";
export type DraftState =
  | { kind: "sessionMismatch" } | { kind: "unavailable" } | { kind: "conflict" }
  | { kind: "blocked"; reason: "empty" | "unassigned" | "notOpen" | "mixed" | "purposeChanged"; draft?: Draft }
  | { kind: "needsReview"; draft: Draft; current: DraftSource; changes: DraftChange[] }
  | { kind: "ready"; draft: Draft };
export type StorageStatus = "saved" | "saving" | "memoryOnly" | "saveFailed" | "readFailed";
export type CopyResult = Exclude<DraftState, { kind: "ready" }> | { kind: "emptyText" | "copyFailed" | "copiedPrevious" | "copied" };
export type UndoResult = { kind: "undone" | "stale" } | { kind: "conflict"; keys: string[] };
/** 都可省略：默认今天、默认对接人。只影响这次联系记录，不改正文和收件人。 */
export interface Confirmation { contactedOn?: D.Day; contactID?: string }
export type ConfirmResult = Exclude<DraftState, { kind: "ready" }> | { kind: "invalid"; reason: "date" | "contact" } | { kind: "saveFailed" | "recorded"; undo: () => UndoResult };
export interface FollowUp { since: D.Day; days: number; due: D.Day; needsFollowUp: boolean }
export interface DraftBox {
  open(r: DraftRequest): DraftState;
  validate(h: DraftHandle): DraftState;
  save(h: DraftHandle, text: string, reviewed?: DraftSource): DraftState;
  discard(h: DraftHandle): { kind: string };
  copy(h: DraftHandle): Promise<CopyResult>;
  list(session: string): { kind: "listed"; requests: DraftEntry[] } | { kind: "sessionMismatch" | "unavailable" };
  flush(session: string, retry?: boolean): Promise<{ kind: StorageStatus | "sessionMismatch" | "unavailable" | "conflict" }>;
}

// ---------- 工作台 ----------
export type FilingRow = { kind: "overdue" | "followUp" | "dueSoon" | "waiting"; companyID: string; key: string; due: D.Day; followUp?: FollowUp };
export type FileRow = { kind: "expiredFile" | "missingSource"; companyID: string; documentID: string; key?: undefined };
export type QueueRow = FilingRow | FileRow;
export type QueueBucket = "overdue" | "expiredFile" | "followUp" | "dueSoon" | "missingSource" | "waiting" | "missingCompanies";
export interface WorkQueue {
  kind: "ready"; items: QueueRow[]; preview: QueueRow[]; collapsed: boolean;
  counts: Record<QueueBucket, number>; rows: Record<QueueBucket, { companyID: string }[]>;
}
export interface Shortcuts { kind: "ready"; pinned: string[]; recent: string[] }
export type ShortcutAction = "visit" | "pin" | "unpin" | "forget";

// ---------- 搜索 ----------
export type SearchKind = "company" | "person" | "party" | "document";
export type SearchNavigation = "open" | "filings" | "missing" | "packet" | "structure";
export type SearchCopyField = "title" | "registrationNumber";
export interface SearchHit {
  session: string; group: string | null; kind: SearchKind; id: string; title: string; subtitle: string;
  matchedFields: ("title" | "subtitle" | "alias" | "identifier" | "context")[]; sameName: boolean; ownerKey?: string; actions: SearchNavigation[]; copyFields: SearchCopyField[];
}
export type SearchTarget = { kind: "ready"; target: { kind: SearchKind; id: string } | { kind: Exclude<SearchNavigation, "open">; companyID: string } } | { kind: string; target?: undefined };

export interface Ports {
  /** false 表示正在使用模拟实现。 */
  live: boolean;
  session: string;
  drafts: DraftBox;
  group(keys: readonly string[]): Grouped;
  confirm(h: DraftHandle, options?: Confirmation): Promise<ConfirmResult>;
  followUp(o: Obligation): FollowUp | undefined;
  resolve(key: string, filters: FilingFilters): FilingTarget;
  queue(group: string | null): WorkQueue | ScopeError;
  setCollapsed(collapsed: boolean): void;
  editedDrafts(group: string | null): DraftEntry[];
  shortcuts(group: string | null): Shortcuts | { kind: string };
  updateShortcut(companyID: string, action: ShortcutAction): void;
  search(r: { group: string | null; query: string; kinds?: SearchKind[]; limit?: number }): { kind: "ready"; total: number; hits: SearchHit[] } | ScopeError;
  prepareSearch(group: string | null): void;
  target(hit: SearchHit, action?: SearchNavigation): SearchTarget;
  copyHit(hit: SearchHit, field: SearchCopyField): Promise<{ kind: string }>;
}

// ---------- 真实实现 ----------
/** 这些模块只在后端分支上有。合入后改为直接 import，并删除这段探测。 */
const modules = import.meta.glob(["../domain/filingContacts.ts", "../state/workbench.ts", "../state/companyShortcuts.ts", "../state/globalSearch.ts"], { eager: true }) as Record<string, Record<string, unknown>>;
const found = Object.assign({}, ...Object.values(modules)) as Partial<LiveModules>;
type Req = { session: string; group?: string | null };
interface LiveModules {
  groupFilingContacts(ctx: Store, keys: readonly string[]): Grouped;
  getWorkQueue(s: Store, r: Req): WorkQueue | ScopeError;
  setWorkQueueCollapsed(s: Store, session: string, collapsed: boolean): { kind: string };
  getWorkbench(s: Store, r: Req): { kind: "ready"; drafts: DraftEntry[] } | ScopeError;
  getCompanyShortcuts(s: Store, r: Req): Shortcuts | { kind: string };
  updateCompanyShortcuts(s: Store, r: { session: string; companyID: string; action: ShortcutAction }): { kind: string };
  searchWorkspace: (s: Store, r: Req & { query: string; kinds?: readonly SearchKind[]; limit?: number }) => ReturnType<Ports["search"]>;
  prepareWorkspaceSearch(s: Store, r: Req): unknown;
  resolveSearchTarget(s: Store, hit: SearchHit, action?: SearchNavigation): SearchTarget;
  copySearchValue(s: Store, hit: SearchHit, field: SearchCopyField): Promise<{ kind: string }>;
}
interface LiveStore {
  filingSession: string; filingDrafts: DraftBox;
  confirmFilingContact(h: DraftHandle, options?: Confirmation): Promise<ConfirmResult>;
  filingFollowUp(o: Obligation): FollowUp | undefined;
  resolveFilingTarget(r: { session: string; key: string; filters: FilingFilters }): FilingTarget;
}

const cache = new WeakMap<Store, Ports>();
export function portsOf(store: Store): Ports {
  let p = cache.get(store);
  if (!p) { p = "filingDrafts" in store && found.searchWorkspace ? livePorts(store, store as unknown as LiveStore, found as LiveModules) : mockPorts(store); cache.set(store, p); }
  return p;
}

function livePorts(store: Store, s: LiveStore, m: LiveModules): Ports {
  const req = (group: string | null) => ({ session: s.filingSession, group });
  return {
    live: true, get session() { return s.filingSession; }, get drafts() { return s.filingDrafts; },
    group: (keys) => m.groupFilingContacts(store, keys), confirm: (h, options) => s.confirmFilingContact(h, options), followUp: (o) => s.filingFollowUp(o),
    resolve: (key, filters) => s.resolveFilingTarget({ session: s.filingSession, key, filters }),
    queue: (g) => m.getWorkQueue(store, req(g)), setCollapsed: (c) => void m.setWorkQueueCollapsed(store, s.filingSession, c),
    editedDrafts: (g) => { const w = m.getWorkbench(store, req(g)); return w.kind === "ready" ? w.drafts : []; },
    shortcuts: (g) => m.getCompanyShortcuts(store, req(g)), updateShortcut: (companyID, action) => void m.updateCompanyShortcuts(store, { session: s.filingSession, companyID, action }),
    search: ({ group, ...r }) => m.searchWorkspace(store, { ...req(group), ...r }), prepareSearch: (g) => void m.prepareWorkspaceSearch(store, req(g)),
    target: (hit, action) => m.resolveSearchTarget(store, hit, action), copyHit: (hit, field) => m.copySearchValue(store, hit, field),
  };
}

// ---------- 界面用的小工具 ----------
export const changeText: Record<DraftChange, string> = { recipient: "对接人", due: "截止日", details: "公司或事项名称", contacted: "联系记录", template: "模板内容" };
const viewers = new WeakMap<Ports, Map<string, Set<() => void>>>();
/** 同一份草稿可能同时开在详情和弹窗里。文字每一步都已存进草稿，另一处直接跟上，不算“在别处改过”；最后一处关掉才丢弃没改过的。 */
export function joinDraft(ports: Ports, id: string, follow: () => void) {
  let all = viewers.get(ports); if (!all) viewers.set(ports, (all = new Map()));
  const map = all, set = map.get(id) ?? new Set<() => void>(); map.set(id, set); set.add(follow);
  return {
    tell: () => [...set].forEach((f) => { if (f !== follow) f(); }),
    leave: (h: Draft | null) => {
      set.delete(follow); if (set.size) return;
      if (map.get(id) === set) map.delete(id);
      if (h && !h.edited && h.session === ports.session) ports.drafts.discard(h);
    },
  };
}
/** 真正没写完的草稿：发出过的留作“上次写的”，不再当作待续。打开前都重新核对，丢弃过的不会被重建。 */
export function unfinished(ports: Ports, group: string | null): Draft[] {
  return ports.editedDrafts(group).flatMap((h) => { const s = ports.drafts.validate(h); return s.kind === "ready" || (s.kind === "needsReview" && !s.changes.includes("contacted")) ? [s.draft] : []; });
}
/** 这件事项以前写过、已经发出的内容，留到用户删除或业务层到期清理。 */
export function pastDrafts(ports: Ports, key: string): Draft[] {
  const l = ports.drafts.list(ports.session); if (l.kind !== "listed") return [];
  return l.requests.filter((r) => r.edited && r.keys.includes(key)).flatMap((h) => { const s = ports.drafts.validate(h); return s.kind === "blocked" && s.reason === "purposeChanged" && s.draft ? [s.draft] : []; }).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
}
/** 撤销的结果由界面说明；有冲突时带用户去看是哪一件。 */
export function sayUndo(store: Store, r: UndoResult | void, see: (key: string) => void) {
  if (r?.kind === "conflict") store.showToast(`没有撤销：${r.keys.length > 1 ? `${r.keys.length} 件` : "这件"}刚被改过。`, () => see(r.keys[0]), "看这件", "failure");
  else if (r?.kind === "stale") store.showToast("档案已经换过或还在读取，没有撤销。", undefined, "", "failure");
}
