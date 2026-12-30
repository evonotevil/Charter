// 应用状态与全部业务操作。移植自 Swift 版 AppStore 及其扩展。
// 数据是不可变快照（immer），每次修改比较集合引用，只写回改动过的集合；撤销直接保存前后两份快照。

import { setBadgeSource } from "../ui/badge";
import { produce, type Draft } from "immer";
import * as D from "../domain/day";
import type { Day } from "../domain/day";
import {
  type Appointment, type ArchiveItem, type ArchiveState, type ChangeKind, type ChangeRecord, type Company, type CorporateGroup,
  type Document, type DocumentRequest, type InboxItem, type TrashEntry, type SendRecord, type DocumentType, type GroupRow, type HandoffAction, type Holding, type ItemMark,
  type Jurisdiction, type NodeRef, type ObligationRecord, type Party, type Person, type RuleTemplate, type RuleTrust,
  type RuleVerification, type Schedule, type Evidence, type Provenance, type SharedSettings, type TemplateLibrary,
  archiveCounts, type Custody, type EvidenceLink, custodyFromMark, custodyLabel, changeKindLabel, companyStatusLabel, emptyArchive, hasFile, inView, isActiveOn, isNotApplicable, itemMarkLabel,
  latinPad, newPerson, normalizedStatus, pendingTypeIDs, ref, refKey, sameRef, typeAppliesTo, uuid, latinPadStart, brandPalette } from "../domain/models";
import {
  type Chain, type Freshness, type Obligation, type OwnershipBreakdown, eventDeadlines, breakdown, chainPaths, computeObligations,
  explainObligation, freshnessNeedsAttention, freshnessOf, freshnessRank, obligationStatus, openObligations as openOf,
  percentLabel, portfolio, ruleTrust, scheduleSummary, validateHoldings,
} from "../domain/engine";
import { type GroupMembership, excludedSet, groupRows, isMember, legacyGroups, membershipOf } from "../domain/groups";
import {
  type DataSnapshot, CollectionSaveError, FolderStore, listSnapshots, makeSnapshot, needsDailySnapshot, restoreSnapshot, snapshotTitle,
} from "../domain/folder";
import {
  normAppointment, flagLostDates, normChange, normCompany, normDocument, normGroup, normHolding, normParty, normPerson, normRecord, normRequest, normSettings,
} from "../domain/normalize";
import { platform, type CalendarSyncResult, type CloudKind } from "../platform/platform";
import { sha256File } from "../services/hash";
import { safeEntryName } from "../services/backup";
import { previewAddressChange, undoAddressChange, type AddressChangeRequest, type UndoAddressChangeRequest, type AddressWrite, type AddressWriteResult } from "./addressChanges";
import { filingFollowUp, lastConfirmedContact } from "../domain/filingFollowUp";
import { resolveFilingConfirmation, type FilingConfirmation } from "../domain/filingConfirmation";
import { FilingDrafts, type FilingDraftHandle } from "./filingDrafts";
import { resolveFilingTarget, type FilingTargetRequest, type FilingTargetResult } from "../domain/filingTarget";
import { roleByID } from "../domain/roles";

// MARK: - 数据

export interface Data {
  companies: Company[];
  people: Person[];
  holdings: Holding[];
  appointments: Appointment[];
  parties: Party[];
  documents: Document[];
  records: ObligationRecord[];
  changes: ChangeRecord[];
  groups: CorporateGroup[];
  settings: SharedSettings;
  library: TemplateLibrary;
  requests: DocumentRequest[];
  inbox: InboxItem[];
  trash: TrashEntry[];
  /** 5.5：文件包发送记录 */
  sends: SendRecord[];
}
export type Part = keyof Data;
const partLabel: Partial<Record<Part, string>> = { companies: "公司", people: "人员", holdings: "持股", appointments: "任职", parties: "中介", documents: "文件", records: "事项", changes: "变更记录", groups: "品牌", settings: "设置", library: "模板库", requests: "补件请求", inbox: "待整理", trash: "废纸篓", sends: "文件包导出记录" };
const parts: Part[] = ["companies", "people", "holdings", "appointments", "parties", "documents", "records", "changes", "groups", "settings", "library", "requests", "inbox", "trash", "sends"];
const fileOf: Record<Exclude<Part, "library">, string> = {
  companies: "companies", people: "people", holdings: "holdings", appointments: "appointments", parties: "parties",
  documents: "documents", records: "obligations", changes: "changes", groups: "groups", settings: "settings", requests: "requests",
  inbox: "inbox", trash: "trash", sends: "sends",
};

const emptyData = (): Data => ({
  companies: [], people: [], holdings: [], appointments: [], parties: [], documents: [], records: [], changes: [], groups: [],
  settings: { reminderDays: [30, 7, 1], calendarEnabled: true, calendarName: "Charter", notificationHour: 9, notificationMinute: 0 },
  library: { version: 1, jurisdictions: [], documentTypes: [], rules: [], packets: [] }, requests: [], inbox: [], trash: [], sends: [],
});

export interface Toast { id: string; text: string; action?: () => void; kind: "success" | "failure" | "calendar-error" | "overdue" | "missing" | "duplicate"; actionTitle: string; leaving?: boolean }
export interface UndoEntry { id: string; label: string; before: Data; after: Data; parts: Part[]; createdFiles: string[] }
export type FilingUndoResult = { kind: "undone" } | { kind: "conflict"; keys: string[] } | { kind: "stale" };
export interface CompletionResult { text: string; undo: (options?: { silent?: boolean }) => FilingUndoResult }

export const ungrouped = "__ungrouped__";
export const nonArchiveTypeIDs = new Set(["common.receipt", "common.confirmation"]);
export const defaultFollowUpDays = 7;

export class ArchiveError extends Error {}
export const unavailableError = () => new ArchiveError("数据正在读取、归档或处于保护状态，请完成或修复后再试。");
export const invalidTargetError = () => new ArchiveError("材料类别与归属不匹配，请重新选择公司或人员及材料类别。");

export interface ArchiveRequest {
  path: string; typeID: string; owner: NodeRef; issued?: Day; expiry?: Day; form?: string; note?: string; keepBoth?: boolean;
  /** 5.3：原始位置（记录用）与证据关联。 */
  source?: string; originalFileName?: string; links?: EvidenceLink[]; sha256?: string;
}

export class ImportCommitError extends ArchiveError {
  constructor(readonly code: "conflict" | "externalChange" | "sourceChanged" | "draftSaveFailed") { super("导入未完成，请重新核对材料和档案。"); }
}

interface ReviewedImport {
  current: (deep?: boolean) => boolean;
  remaining: PendingImport | null;
  documentIDs: string[];
  groupID?: string;
}

export interface ArchiveBatchOptions {
  /** 仅用于经 prepareImportBatch 复核的选择，旧向导仍由调用者处理品牌和补件。 */
  review?: ReviewedImport;
  /** 与归档记录同批落盘移除的待整理行；文件副本暂留，供同会话撤销恢复。 */
  removeInboxIDs?: string[];
}

/** 导入列表的一行。 */
export interface ImportItem {
  /** 仅在本机草稿中为本行预留文档 ID，以便核对重试。 */
  archiveID?: string;
  id: string; path: string; folderHint?: string; recognized: boolean; usedModel?: boolean;
  typeID?: string; owner?: NodeRef; newCompanyKey?: string; issueDate?: Day; expiryDate?: Day; include: boolean;
  evidence: string[]; confidence: number; needsReview: boolean; typeUncertain: boolean; ownerUncertain: boolean; confirmed: boolean; typeConfirmed?: boolean; ownerConfirmed?: boolean;
  companyNameGuess?: string; jurisdiction?: string; registrationNumber?: string; incorporationDate?: Day; missing?: boolean; keepBoth?: boolean;
}
export interface CompanyDraft { key: string; name: string; jurisdiction: string; incorporationDate?: Day; registrationNumber: string; create: boolean }
export interface PendingImport {
  batchID?: string; archiveCreatedAt?: string;
  deviceID: string; savedAt: number; context: { kind: "company" | "group"; id: string } | null; rows: ImportItem[]; drafts: CompanyDraft[];
}
export const pendingRemaining = (p: PendingImport) => p.rows.filter((r) => r.include).length;

export type ShareholderStatus =
  | { kind: "missing" } | { kind: "partial"; total: number } | { kind: "pending"; reasons: string[]; short: string[] } | { kind: "complete" };

// MARK: - Store

/** 5.5.6：关闭共用后这台电脑使用的日历名，避免和其他电脑的“Charter”日历互相覆盖。 */
export const localCalendarName = "Charter（本机）";

/** 5.6：文件范围只剩“需要 / 不适用”。旧的不在范围、不适用 → 不适用；我负责、中介保管、待确认 → 需要。读取时换算，不改写原数据。 */
export const simpleCustody = (c?: Custody): Custody | undefined => (c === undefined ? undefined : c === "outOfScope" || c === "na" ? "na" : "mine");

export class Store {
  private _badgeHook = setBadgeSource(() => this.data?.library?.jurisdictions ?? []);
  data: Data = emptyData();
  folder: FolderStore;
  today: Day = D.today();
  errorMessage: string | null = null;
  calendarAction: { phase: "authorizing" | "checking" | "syncing" | "clearing" } | null = null;
  calendarConnectionIssue: Extract<CalendarSyncResult, { error: string }> | null = null;
  toast: Toast | null = null;
  loadFailed = false;
  isLoading = false;
  isImporting = false;
  undoStack: UndoEntry[] = [];
  redoStack: UndoEntry[] = [];
  snapshots: DataSnapshot[] = [];
  deviceName = "这台电脑";
  /** 5.5.6：数据文件夹所在的同步盘；null = 只在这台电脑上（多台电脑共用关闭）。 */
  cloud: CloudKind = null;
  get shared() { return this.cloud !== null; }
  /** 每次变化递增，界面据此重新渲染。 */
  version = 0;
  private listeners = new Set<() => void>();
  private lastLoaded: Record<string, number | null> = {};
  private writeQueue: Promise<void> = Promise.resolve();
  /** 补偿回滚失败后，禁止排队中的旧任务继续写盘，直到明确重新载入档案。 */
  private recoveryRequired = false;
  private restoringBackup = false;
  /** 快照串行执行，避免启动时每日快照和用户操作在同一秒写进同一目录。 */
  private snapshotQueue: Promise<void> = Promise.resolve();
  private loadGeneration = 0;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  /** 派生数据缓存，按数据引用失效。 */
  private memo = new Map<string, { deps: unknown[]; value: unknown }>();
  sideEffects: ((s: Store) => void) | null = null;
  /** 每次写入成功后调用（刷新同步状态）。 */
  onSaved: (() => void) | null = null;
  private sideEffectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(root: string) {
    this.folder = new FolderStore(root);
  }

  // MARK: 订阅

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  emit() { this.version++; for (const l of this.listeners) l(); if (this.data.documents !== this.fileCheckDocs && !this.isLoading) void this.checkFiles(); }

  /** 5.4：现行文件中，数据文件夹里找不到原文件的（文档 id）。变化时换新对象，供缓存失效。 */
  missingFiles: Set<string> = new Set();
  private fileCheckDocs: unknown = null;
  private fileCheckRun?: Promise<void>;
  private pendingFileCheck?: { force: boolean };

  /** 回到前台时再检查外部变化。多个请求共享工作队列，后来的刷新取代未完成的旧检查。 */
  async checkFiles(force = false) {
    if (!force && this.data.documents === this.fileCheckDocs) return this.fileCheckRun;
    this.fileCheckDocs = this.data.documents;
    this.pendingFileCheck = { force };
    this.fileCheckRun ??= this.drainFileChecks();
    return this.fileCheckRun;
  }

  private async drainFileChecks() {
    try {
      while (this.pendingFileCheck) {
        const { force } = this.pendingFileCheck;
        this.pendingFileCheck = undefined;
        await this.scanFiles(force);
      }
    } finally {
      this.fileCheckRun = undefined;
    }
  }

  private async scanFiles(force: boolean) {
    const docs = this.data.documents, folder = this.folder;
    const current = () => !this.pendingFileCheck && docs === this.data.documents && folder === this.folder;
    const p = platform();
    const miss = new Set<string>();
    let next = 0, unreadable = 0, why = "";
    const worker = async () => {
      while (current() && next < docs.length) {
        const d = docs[next++];
        if (d.supersededBy || !d.filePath) continue;
        try {
          const st = await p.stat(folder.abs(d.filePath));
          if (st.error) { unreadable++; why = st.error; } else if (!st.exists) miss.add(d.id);
        } catch { miss.add(d.id); }
      }
    };
    // 限制同时发给桌面进程的 stat 数量，避免大档案或慢速同步盘占满 IPC。
    await Promise.all(Array.from({ length: Math.min(8, docs.length) }, worker));
    if (!current()) return;
    if (unreadable && force) this.setError(`有 ${unreadable} 份文件读不到（${why}），可能是权限或磁盘问题，不是文件丢失。请检查数据文件夹的访问权限。`);
    const same = miss.size === this.missingFiles.size && [...miss].every((x) => this.missingFiles.has(x));
    if (!same) { this.missingFiles = miss; this.emit(); }
  }
  fileMissing = (d: Document) => this.missingFiles.has(d.id);

  private cached<T>(key: string, deps: unknown[], compute: () => T): T {
    const hit = this.memo.get(key);
    if (hit && hit.deps.length === deps.length && hit.deps.every((d, i) => d === deps[i])) return hit.value as T;
    const value = compute();
    this.memo.set(key, { deps, value });
    return value;
  }

  // MARK: 设备

  get deviceID(): string {
    const p = platform();
    let id = p.prefGet("deviceID");
    if (!id) { id = uuid(); p.prefSet("deviceID", id); }
    return id;
  }
  /** 只在这台电脑使用时，提醒总由这台电脑发出（5.5.6）。 */
  get isPrimaryDevice() { return !this.shared || !this.data.settings.primaryDeviceID || this.data.settings.primaryDeviceID === this.deviceID; }
  /** Charter 4：到期永远开着。 */
  get complianceOn() { return true; }

  // MARK: 读写

  async changeDataRoot(root: string) {
    if (this.restoringBackup) { this.setError("正在恢复备份，请完成后再切换数据文件夹。"); return; }
    if (this.isImporting) { this.setError("文件正在归档，请完成后再切换数据文件夹。"); return; }
    // 5.5.5：先把排队中的修改写回旧文件夹；写不成就不切换，免得写进新文件夹
    if (!(await this.ensureSaved("更换数据文件夹"))) return;
    if (this.restoringBackup || this.isImporting) return;
    platform().prefSet("dataRoot", root);
    this.pendingImport = null;
    this.folder = new FolderStore(root);
    await this.load();
  }

  // MARK: 多台电脑共用（5.5.6）

  /**
   * 关闭共用：把同步盘里的数据文件夹复制到这台电脑并改用副本，原文件夹原样保留。
   * 先写完待保存的修改；这台电脑原来负责发提醒的，先在同步盘那份里清掉，让其他电脑接手；本机改用“Charter（本机）”日历。
   */
  async leaveShared(dest: string, onProgress?: (done: number, total: number) => void) {
    const p = platform();
    if (!p.copyTree) throw new Error("这个版本不支持复制数据文件夹。");
    if (this.isImporting) throw new Error("文件正在归档，请完成后再关闭共用。");
    if ((await p.cloudKind?.(dest)) ?? null) throw new Error("这个位置也在同步盘里，复制过去仍会同步。请选择这台电脑上的其他位置。");
    if (!(await this.ensureSaved("关闭多台电脑共用"))) throw new Error("还有修改没能保存，暂时不能关闭共用。");
    const src = this.folder.root;
    const wasPrimary = this.data.settings.primaryDeviceID === this.deviceID;
    if (wasPrimary) {
      this.saveSettings((s) => { s.primaryDeviceID = undefined; s.primaryDeviceName = undefined; });
      if (!(await this.ensureSaved("交接提醒"))) throw new Error("没能把提醒交给其他电脑，暂时不能关闭共用。");
    }
    try { await p.copyTree(src, dest, onProgress); }
    catch (e) {
      if (wasPrimary) { this.saveSettings((s) => { s.primaryDeviceID = this.deviceID; s.primaryDeviceName = this.deviceName; }); await this.flushWrites(); }
      throw e;
    }
    p.prefSet("calendarAutoSyncId", null);
    await this.changeDataRoot(dest);
    if (this.loadFailed) throw new Error("复制完成，但读取新文件夹失败。原来的档案没有改动。");
    this.saveSettings((s) => { s.calendarName = localCalendarName; s.primaryDeviceID = this.deviceID; s.primaryDeviceName = this.deviceName; });
    await this.flushWrites();
  }

  /** 开启共用：copy = 把这台电脑的档案复制到同步盘；existing = 改用同步盘里已有的 Charter 文件夹（这台电脑的修改不会带过去）。 */
  async joinShared(mode: "copy" | "existing", dest: string, onProgress?: (done: number, total: number) => void) {
    const p = platform();
    if (this.isImporting) throw new Error("文件正在归档，请完成后再开启共用。");
    if (!((await p.cloudKind?.(dest)) ?? null)) throw new Error("这个位置不在 iCloud 云盘或 OneDrive 里，其他电脑用不到。请选择同步盘里的位置。");
    if (mode === "existing") {
      if (!(await p.stat(p.join(dest, "charter.json"))).exists) throw new Error("这个文件夹里没有 Charter 档案。请选择另一台电脑正在使用的 Charter 文件夹。");
    } else {
      if (!p.copyTree) throw new Error("这个版本不支持复制数据文件夹。");
      if (!(await this.ensureSaved("开启多台电脑共用"))) throw new Error("还有修改没能保存，暂时不能开启共用。");
      await p.copyTree(this.folder.root, dest, onProgress);
    }
    p.prefSet("calendarAutoSyncId", null);
    await this.changeDataRoot(dest);
    if (this.loadFailed) throw new Error("读取同步盘里的档案失败。这台电脑上的档案没有改动，可以在“更换文件夹…”里换回去。");
    if (mode === "copy" && this.data.settings.calendarName === localCalendarName) { this.saveSettings((s) => { s.calendarName = "Charter"; }); await this.flushWrites(); }
  }

  async load(replaced: boolean | "rollback" = false) {
    if (this.restoringBackup && !replaced) return;
    // 先使旧句柄失效。确认目录和创建标记后，才允许已编辑的草稿进入新会话。
    this._filingSession = uuid();
    const gen = ++this.loadGeneration;
    this.isLoading = true;
    this.loadFailed = true;
    this.emit();
    try {
      // 不在多集合写入或回滚中途读取半份档案。
      await this.flushWrites();
      this.deviceName = await platform().deviceName();
      const f = this.folder;
      try { this.cloud = (await platform().cloudKind?.(f.root)) ?? null; } catch { this.cloud = null; }
      await f.checkFormat();
      await f.prepare();
      const library = await f.loadTemplates();
      const load = async <T>(name: string, norm: (r: any) => T): Promise<T[]> => ((await f.load<any[]>(name)) ?? []).map(norm);
      const companies = await load("companies", normCompany);
      const holdings = await load("holdings", normHolding);
      const rawGroups = await f.load<any[]>("groups");
      const next: Data = {
        library, companies, holdings,
        people: await load("people", normPerson),
        appointments: await load("appointments", normAppointment),
        parties: await load("parties", normParty),
        documents: await load("documents", normDocument),
        records: await load("obligations", normRecord),
        changes: await load("changes", normChange),
        requests: await load("requests", normRequest),
        inbox: await load("inbox", (r: any) => r as InboxItem),
        trash: await load("trash", (r: any) => r as TrashEntry),
        sends: await load("sends", (r: any) => r as SendRecord),
        settings: normSettings(await f.load<any>("settings")),
        groups: rawGroups ? rawGroups.map(normGroup) : legacyGroups(companies, holdings, this.today, uuid),
      };
      // rc.10（P0）：旧版本弄丢的日期只标记“日期缺失 · 请补填”，不自动补
      next.appointments = flagLostDates(next.appointments);
      next.holdings = flagLostDates(next.holdings);
      const modified = await f.modificationDates();
      if (gen !== this.loadGeneration) return;
      this.data = next;
      await this.filingDrafts.reload(this.filingSession, !!replaced);
      if (gen !== this.loadGeneration) return;
      this.lastLoaded = modified;
      this.undoStack = []; this.redoStack = [];
      this.recoveryRequired = false;
      this.loadFailed = false;
      this.isLoading = false;
      this.errorMessage = null;
      if (!next.settings.primaryDeviceID) {
        this.data = { ...this.data, settings: { ...next.settings, primaryDeviceID: this.deviceID, primaryDeviceName: this.deviceName } };
        await this.persist(["settings"]);
      }
      if (!rawGroups && next.groups.length) await this.persist(["groups"]);
      this.applyDuePendingChanges();
      if (gen !== this.loadGeneration) return;
      if (replaced === true) this.savePendingImport(null);
      else this.readPendingImport();
      this.afterChange();
      void this.afterLoad();
    } catch (e) {
      if (gen !== this.loadGeneration) return;
      // 整包恢复由外层先回滚，再报告最终状态。期间保持加载保护。
      if (this.restoringBackup) {
        this.errorMessage = `备份写入后读取失败：${e instanceof Error ? e.message : String(e)}`;
        return;
      }
      this.isLoading = false;
      this.setError(`读取数据失败，现有档案已保留并暂停保存。请检查数据文件夹是否可访问，修复后重新载入：${(e instanceof Error ? e.message : String(e))}`);
    }
  }

  private async afterLoad() {
    try {
      await this.pruneUndoArea();
      if (await needsDailySnapshot(this.folder)) { try { await this.createSnapshot("每日自动备份"); } catch { /* 忽略 */ } }
      this.snapshots = await listSnapshots(this.folder);
      this.emit();
    } catch { /* 忽略 */ }
  }

  /** 回到前台或文件夹有变化时：另一台设备改过数据就重新载入。 */
  async reloadIfChangedElsewhere() {
    if (this.isLoading || this.isImporting || this.recoveryRequired || this.restoringBackup) return;
    // 5.5.5：先等本机排队中的保存写完，免得读到写了一半的文件，或载入后又被旧的保存覆盖
    await this.flushWrites();
    if (this.isLoading || this.isImporting || this.recoveryRequired) return;
    const now = await this.folder.modificationDates();
    if (this.recoveryRequired || this.restoringBackup) return;
    const today = D.today();
    const dayChanged = today !== this.today;
    this.today = today;
    const changed = Object.keys(now).some((k) => now[k] !== this.lastLoaded[k]);
    if (changed) await this.load();
    else if (dayChanged) { this.filingDrafts.prune(); this.applyDuePendingChanges(); this.afterChange(); }
  }

  /** 把这些集合写回文件夹（按顺序排队，不会交错写入）。 */
  persist(ps: Part[], opts: { inlineRuleSaveID?: string } = {}): Promise<void> {
    if (this.restoringBackup && this.isLoading) return Promise.resolve();
    if (this.loadFailed) {
      this.setError("数据读取曾失败，已暂停保存以免覆盖原文件。请检查数据文件夹后重新载入。");
      return Promise.resolve();
    }
    const snapshot = this.data;
    // 5.5.5：写入目标在排队时就固定；文件夹切换后，旧任务不会写进新文件夹
    const folder = this.folder;
    const job = async () => {
      if (this.recoveryRequired) return;
      for (const p of ps) {
        try {
          if (p === "library") { await folder.saveTemplates(snapshot.library); if (folder === this.folder) this.lastLoaded.templates = (await folder.modificationDates()).templates; }
          else {
            const name = fileOf[p];
            await folder.save(snapshot[p], name);
            if (folder === this.folder) this.lastLoaded[name] = await folder.modificationDate(name);
          }
          if (folder === this.folder) this.unsaved.delete(p);
        } catch (e) {
          if (folder === this.folder) this.unsaved.add(p);
          if (p === "library" && opts.inlineRuleSaveID) {
            this.failedRuleSaves.add(opts.inlineRuleSaveID);
            this.emit();
          } else this.setError(`保存失败：${(e instanceof Error ? e.message : String(e))}`);
        }
      }
      this.onSaved?.();
    };
    this.writeQueue = this.writeQueue.then(job, job);
    return this.writeQueue;
  }

  /** 等排队中的保存全部写完。备份、快照读的是磁盘上的文件，先调用它，免得漏掉刚做的修改。 */
  async flushWrites() { try { await this.writeQueue; } catch { /* 错误已在保存时报告 */ } }

  /** 5.5.5：保存失败、还没写进数据文件夹的集合。导出备份、切换文件夹等依赖磁盘数据的操作前要先处理。 */
  unsaved = new Set<Part>();
  /** 规则编辑器最近一次等待落盘失败的规则；切换规则后仍保留就地重试入口。 */
  private failedRuleSaves = new Set<string>();
  ruleSaveFailed = (id: string) => this.failedRuleSaves.has(id);
  get unsavedLabels(): string[] { return [...this.unsaved].map((p) => partLabel[p] ?? p); }
  /** 等排队的保存写完；有失败的就重试一次。仍失败时报错并返回 false。 */
  async ensureSaved(action: string): Promise<boolean> {
    await this.flushWrites();
    if (this.unsaved.size) { await this.persist([...this.unsaved]); }
    if (!this.unsaved.size) return true;
    this.setError(`有修改还没保存到数据文件夹（${this.unsavedLabels.join("、")}），暂不能${action}。请检查数据文件夹是否可写入，然后在“备份与恢复”里点“重试保存”。`);
    this.emit();
    return false;
  }
  async retrySave() { await this.ensureSaved("继续"); this.emit(); }

  /** 把整个事务排进保存队列，包括失败时的回滚。后续保存、切换和备份均等它结束。 */
  private enqueueWrite<T>(job: () => Promise<T>): Promise<T> {
    const result = this.writeQueue.then(job, job);
    this.writeQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** 多个集合作为一次事务写入：失败时回滚已写的集合，并保持内存里的旧数据。 */
  async persistCollections(next: Partial<Data>) {
    if (this.loadFailed || this.isLoading) throw unavailableError();
    const writes: [string, unknown][] = [];
    for (const [k, v] of Object.entries(next) as [Part, unknown][]) if (k !== "library") writes.push([fileOf[k as Exclude<Part, "library">], v]);
    const folder = this.folder;
    const before = this.data;
    return this.enqueueWrite(async () => {
      if (folder !== this.folder || this.loadFailed || this.isLoading ||
        (Object.keys(next) as Part[]).some(k => before[k] !== this.data[k])) throw unavailableError();
      try { await folder.saveCollections(writes); }
      catch (e) {
        if (e instanceof CollectionSaveError && e.rollbackFailures.length) this.recoveryRequired = this.loadFailed = true;
        throw e;
      }
      for (const [name] of writes) this.lastLoaded[name] = await folder.modificationDate(name);
      if (next.library) { await folder.saveTemplates(next.library); this.lastLoaded.templates = (await folder.modificationDates()).templates; }
      this.onSaved?.();
    });
  }

  /** 修改数据。返回改动过的集合。label 不为空时登记一步撤销。 */
  commit(fn: (d: Draft<Data>) => void, opts: { label?: string; toast?: string; createdFiles?: string[]; inlineRuleSaveID?: string } = {}): { parts: Part[]; undoID?: string } {
    if (this.restoringBackup && this.isLoading) return { parts: [] };
    const before = this.data;
    const after = produce(before, fn);
    const changed = parts.filter((p) => before[p] !== after[p]);
    if (!changed.length) return { parts: [] };
    this.data = after;
    void this.persist(changed, { inlineRuleSaveID: opts.inlineRuleSaveID });
    let undoID: string | undefined;
    if (opts.label) undoID = this.pushUndo(opts.label, before, changed, opts.createdFiles ?? []);
    this.afterChange();
    if (opts.toast) this.showToast(opts.toast, undoID ? () => this.undoID(undoID!) : undefined);
    return { parts: changed, undoID };
  }

  /** 数据已经写好（事务式保存）后直接替换内存。 */
  replace(next: Partial<Data>, undo?: { label: string; before: Data; createdFiles?: string[] }): string | undefined {
    this.data = { ...this.data, ...next };
    let id: string | undefined;
    if (undo) {
      const changed = parts.filter((p) => undo.before[p] !== this.data[p]);
      if (changed.length || undo.createdFiles?.length) id = this.pushUndo(undo.label, undo.before, changed, undo.createdFiles ?? []);
    }
    this.afterChange();
    return id;
  }

  afterChange() {
    this.emit();
    if (this.sideEffectTimer) clearTimeout(this.sideEffectTimer);
    this.sideEffectTimer = setTimeout(() => { if (this.isPrimaryDevice) this.sideEffects?.(this); }, 1500);
  }

  // MARK: 撤销

  static undoLimit = 20;

  private pushUndo(label: string, before: Data, changed: Part[], createdFiles: string[]): string {
    const entry: UndoEntry = { id: uuid(), label, before, after: this.data, parts: changed, createdFiles };
    this.undoStack.push(entry);
    if (this.undoStack.length > Store.undoLimit) this.undoStack.splice(0, this.undoStack.length - Store.undoLimit);
    this.redoStack = [];
    return entry.id;
  }

  /** 以 before 为起点登记一步撤销（数据已经写好）。 */
  recordUndo(label: string, before: Data, createdFiles: string[] = []): string | undefined {
    return this.replace({}, { label, before, createdFiles });
  }

  // MARK: 未完成的导入（仅保存在本机）

  pendingImport: PendingImport | null = null;
  private get pendingImportKey() { return "pendingImport:" + this.folder.root; }
  private importRaw: string | null = null;
  private importInMemory = false;

  private normalizeImport(draft: PendingImport, prior?: PendingImport | null): PendingImport {
    // 旧版没有批次和预留文档标识。旧向导每次提交全表时也不携带这些字段。
    const ids = new Map(prior?.rows.map(r => [r.id, r.archiveID]));
    const continuing = prior && draft.rows.some(r => ids.has(r.id));
    return {
      ...draft, context: draft.context ?? null, drafts: draft.drafts ?? [],
      batchID: draft.batchID || (continuing && prior.batchID) || uuid(),
      archiveCreatedAt: this.folder.createdAt,
      rows: draft.rows.map(row => ({ ...row, archiveID: ids.get(row.id) || row.archiveID || uuid() })),
    };
  }

  private readPendingImport() {
    if (this.importInMemory && this.pendingImport && this.pendingImport.archiveCreatedAt === this.folder.createdAt) return;
    this.pendingImport = null;
    this.importInMemory = false;
    this.importRaw = null;
    try {
      this.importRaw = platform().prefGet(this.pendingImportKey);
      if (!this.importRaw) return;
      const draft = JSON.parse(this.importRaw) as PendingImport;
      if (!Array.isArray(draft?.rows) || !draft.rows.length || draft.rows.some(r => !r || typeof r !== "object")) return;
      if (draft.drafts != null && (!Array.isArray(draft.drafts) || draft.drafts.some(d => !d || typeof d !== "object"))) return;
      if (draft.archiveCreatedAt && draft.archiveCreatedAt !== this.folder.createdAt) return;
      if (draft.deviceID && draft.deviceID !== this.deviceID) return;
      this.pendingImport = this.normalizeImport(draft);
    } catch { /* 无法读取时不改动本机原文 */ }
  }

  async loadPendingImport() { this.readPendingImport(); this.emit(); }

  /** Electron 可能吞掉本机偏好写入错误。读回一致才认为剩余行已保存。 */
  private persistImport(draft: PendingImport | null): boolean {
    const p = platform(), key = this.pendingImportKey;
    const previous = this.importRaw;
    const text = draft && JSON.stringify(draft);
    try {
      p.prefSet(key, text);
      if (p.prefGet(key) !== text) return false;
      this.importRaw = text;
      return true;
    } catch {
      // 写入后才报错时，只撤回本次写入，保留其他窗口的新草稿。
      try { if (p.prefGet(key) === text) p.prefSet(key, previous); } catch { /* 保留内存草稿 */ }
      return false;
    }
  }

  savePendingImport(draft: PendingImport | null) {
    if (draft?.archiveCreatedAt && draft.archiveCreatedAt !== this.folder.createdAt) return false;
    if (draft?.deviceID && draft.deviceID !== this.deviceID) return false;
    this.pendingImport = draft?.rows.length ? this.normalizeImport(structuredClone(draft), this.pendingImport) : null;
    this.importInMemory = !this.persistImport(this.pendingImport);
    this.emit();
    return !this.importInMemory;
  }

  discardPendingImport() {
    const draft = this.pendingImport, session = this.filingSession;
    if (!draft) return;
    if (!this.savePendingImport(null)) {
      this.pendingImport = draft;
      this.setError("未能清除本机导入草稿，请检查本机存储后重试。");
      return;
    }
    this.showToast("已放弃上次的导入，原文件没有改动。", () => {
      if (!this.pendingImport && session === this.filingSession) this.savePendingImport(draft);
    });
  }

  /** 把多次 commit 合成一步撤销。返回撤销编号。 */
  undoable(label: string, fn: () => void): string | undefined {
    const before = this.data;
    const depth = this.undoStack.length;
    fn();
    // fn 里登记过的撤销步骤合并掉
    if (this.undoStack.length > depth) this.undoStack.splice(depth);
    const changed = parts.filter((p) => before[p] !== this.data[p]);
    return changed.length ? this.pushUndo(label, before, changed, []) : undefined;
  }

  /** 执行一段修改并登记撤销，带“撤销”提示条。 */
  performUndoable(label: string, toast: string, fn: (d: Draft<Data>) => void) {
    this.commit(fn, { label, toast });
  }

  get canUndo() { return this.undoStack.length > 0; }
  get canRedo() { return this.redoStack.length > 0; }
  hasUndoID(id: string) { return this.undoStack.some((entry) => entry.id === id); }

  private applyState(state: Data, ps: Part[]) {
    const next = { ...this.data };
    for (const p of ps) (next as any)[p] = state[p];
    this.data = next;
    void this.persist(ps);
    this.afterChange();
  }

  undo() {
    if (this.isImporting || this.isLoading) return;
    const entry = this.undoStack.pop();
    if (!entry) return;
    this.applyState(entry.before, entry.parts);
    void this.moveCreatedFiles(entry, true);
    this.redoStack.push(entry);
    this.showToast(`已撤销${entry.label}。`, () => this.redo(), "重做");
  }

  redo() {
    if (this.isImporting || this.isLoading) return;
    const entry = this.redoStack.pop();
    if (!entry) return;
    void this.moveCreatedFiles(entry, false);
    this.applyState(entry.after, entry.parts);
    this.undoStack.push(entry);
    this.showToast(`已重做${entry.label}。`);
  }

  /** 提示条上的“撤销”：只撤销那一步；之后有改动碰过同样的数据时，请用户逐步撤销。 */
  undoID(id: string): boolean {
    if (this.isImporting || this.isLoading) return false;
    const index = this.undoStack.findIndex((e) => e.id === id);
    if (index < 0) { this.showToast("这一步已经无法撤销。", undefined, "撤销", "failure"); return false; }
    if (index === this.undoStack.length - 1) { this.undo(); return true; }
    const entry = this.undoStack[index];
    const later = this.undoStack.slice(index + 1);
    if (!later.every((e) => e.parts.every((p) => !entry.parts.includes(p)))) {
      this.showToast("之后还有相关改动，请用 Ctrl/⌘+Z 逐步撤销。", undefined, "撤销", "failure");
      return false;
    }
    this.undoStack.splice(index, 1);
    this.applyState(entry.before, entry.parts);
    void this.moveCreatedFiles(entry, true);
    this.showToast(`已撤销${entry.label}。`);
    return true;
  }

  private async moveCreatedFiles(entry: UndoEntry, toTrash: boolean) {
    if (!entry.createdFiles.length) return;
    const p = platform();
    let failed = 0;
    for (const rel of entry.createdFiles) {
      const live = this.folder.abs(rel);
      const parked = p.join(this.folder.undoDir, entry.id, ...rel.split("/"));
      const [from, to] = toTrash ? [live, parked] : [parked, live];
      try {
        if (!(await p.stat(from)).exists || (await p.stat(to)).exists) continue;
        await p.mkdirs(to.slice(0, Math.max(to.lastIndexOf("/"), to.lastIndexOf("\\"))));
        await p.moveFile(from, to);
      } catch { failed++; }
    }
    if (failed) this.setError(`有 ${failed} 个文件没能移动，档案记录已${toTrash ? "撤销" : "恢复"}。可以在文件夹中检查数据文件夹。`);
  }

  private async pruneUndoArea() {
    const p = platform();
    const dir = this.folder.undoDir;
    if (!(await p.stat(dir)).exists) return;
    const cutoff = Date.now() - 30 * 86400000;
    for (const e of await p.listDir(dir)) if ((e.mtime ?? 0) < cutoff) { try { await p.removeDir(p.join(dir, e.name)); } catch { /* 忽略 */ } }
  }

  // MARK: 提示

  setError(msg: string | null) { this.errorMessage = msg; this.emit(); }

  showToast(text: string, action?: () => void, actionTitle = "撤销", kind: Toast["kind"] = "success") {
    const t: Toast = { id: uuid(), text, action, kind, actionTitle };
    this.toast = t;
    this.toastRemaining = action ? 6000 : 4000;
    this.startToastTimer();
    this.emit();
  }
  private toastRemaining = 0;
  private toastStarted = 0;
  private startToastTimer() {
    if (this.toastTimer) clearTimeout(this.toastTimer);
    const id = this.toast?.id;
    this.toastStarted = Date.now();
    this.toastTimer = setTimeout(() => { if (this.toast?.id === id) this.dismissToast(); }, this.toastRemaining);
  }
  /** 鼠标停在提示条上时暂停计时。 */
  pauseToast() { if (this.toastTimer) { clearTimeout(this.toastTimer); this.toastTimer = null; this.toastRemaining = Math.max(1200, this.toastRemaining - (Date.now() - this.toastStarted)); } }
  resumeToast() { if (this.toast && !this.toastTimer && !this.toast.leaving) this.startToastTimer(); }
  /** 提示条退场：下沉淡出（fast），再移除。 */
  dismissToast() {
    const t = this.toast;
    if (!t || t.leaving) return;
    this.toast = { ...t, leaving: true };
    this.emit();
    setTimeout(() => { if (this.toast?.id === t.id) { this.toast = null; this.emit(); } }, 120);
  }

  // MARK: 查询

  // 5.6.0 RC（性能）：按 id 查找走缓存索引，避免每个节点都线性扫描整张表
  private index<T extends { id: string }>(key: string, list: T[]): Map<string, T> { return this.cached(`idx:${key}`, [list], () => new Map(list.map((x) => [x.id, x]))); }
  company = (id?: string | null) => (id ? this.index("companies", this.data.companies).get(id) : undefined);
  person = (id?: string | null) => (id ? this.index("people", this.data.people).get(id) : undefined);
  party = (id?: string | null) => (id ? this.index("parties", this.data.parties).get(id) : undefined);
  docType = (id?: string | null): DocumentType | undefined => (id ? this.typeIndex().get(id) : undefined);
  jurisdiction = (code: string): Jurisdiction | undefined => this.data.library.jurisdictions.find((j) => j.code === code);
  jurisdictionName = (code: string) => this.jurisdiction(code)?.name ?? code;
  group = (id?: string | null) => (id ? this.index("groups", this.data.groups).get(id) : undefined);

  private typeIndex() {
    return this.cached("types", [this.data.library.documentTypes], () => new Map(this.data.library.documentTypes.map((t) => [t.id, t])));
  }

  nameOf = (r: NodeRef): string => {
    if (r.kind === "person") return this.person(r.id)?.name ?? "未知";
    const current = this.company(r.id);
    if (current) return current.name;
    if (r.formerCompanyName) return `${r.formerCompanyName}（已删除）`;
    // 旧档案没有保留注册名。历史目录名只能作为查找文件的线索。
    const doc = this.data.documents.find((x) => sameRef(x.owner, r));
    if (doc?.owner.formerCompanyName) return `${doc.owner.formerCompanyName}（已删除）`;
    const folder = doc?.filePath.replaceAll("\\", "/").match(/^files\/([^/]+)\/[^/]+$/)?.[1];
    return folder ? `已删除公司（原件目录：${folder}）` : `已删除公司（${r.id.slice(0, 8)}）`;
  };

  freshness = (d: Document): Freshness => (this.missingFiles.has(d.id) && !d.supersededBy ? { kind: "fileMissing" } : freshnessOf(d, this.docType(d.typeID), this.today));

  get allObligations(): Obligation[] {
    const d = this.data;
    return this.cached("obligations", [d.companies, d.library.rules, d.documents, d.records, d.changes, this.today], () =>
      computeObligations({ companies: d.companies, rules: d.library.rules, documents: d.documents, records: d.records, changes: d.changes, today: this.today }));
  }
  get openObligations(): Obligation[] {
    return this.cached("open", [this.allObligations], () => openOf(this.allObligations));
  }
  obligationsFor = (companyID: string) => this.allObligations.filter((o) => o.company.id === companyID);

  responsibleParty = (o: Obligation) =>
    this.party(o.record?.partyID ?? o.company.rulePartyIDs[o.rule.id] ?? o.company.defaultPartyID);

  ownedDocuments(owner: NodeRef, includeSuperseded = false) {
    return this.data.documents.filter((d) => sameRef(d.owner, owner) && (includeSuperseded || !d.supersededBy))
      .sort((a, b) => {
        const fa = freshnessRank(this.freshness(a)), fb = freshnessRank(this.freshness(b));
        return fa !== fb ? fa - fb : a.addedOn < b.addedOn ? -1 : a.addedOn > b.addedOn ? 1 : 0;
      });
  }

  /** 5.3.3：文件索引——同一归属下同类现行文件、每份文件替代了几份旧版。一次遍历建好，数据变了才重建。 */
  get docIndex(): { siblings: Map<string, Document[]>; olderCount: Map<string, number> } {
    return this.cached("docIndex", [this.data.documents], () => {
      const siblings = new Map<string, Document[]>(), olderCount = new Map<string, number>();
      for (const d of this.data.documents) {
        if (d.supersededBy) olderCount.set(d.supersededBy, (olderCount.get(d.supersededBy) ?? 0) + 1);
        else { const k = `${d.owner.kind}:${d.owner.id}|${d.typeID}`; const l = siblings.get(k); if (l) l.push(d); else siblings.set(k, [d]); }
      }
      return { siblings, olderCount };
    });
  }
  siblingsOf = (d: Document) => this.docIndex.siblings.get(`${d.owner.kind}:${d.owner.id}|${d.typeID}`) ?? [d];
  olderCountOf = (d: Document) => this.docIndex.olderCount.get(d.id) ?? 0;

  get documentsNeedingAttention(): Document[] {
    return this.cached("attention", [this.data.documents, this.data.library.documentTypes, this.today, this.missingFiles], () =>
      this.data.documents.filter((d) => !d.supersededBy && freshnessNeedsAttention(this.freshness(d)))
        .sort((a, b) => freshnessRank(this.freshness(a)) - freshnessRank(this.freshness(b))));
  }

  directors(companyID: string) {
    return this.data.appointments.filter((a) => a.companyID === companyID && isActiveOn(a, this.today) && a.title.includes("董事"))
      .map((a) => this.person(a.personID)).filter((p): p is Person => !!p);
  }

  // MARK: 规则

  trust = (o: Obligation): RuleTrust => ruleTrust(o.rule, o.company, this.today);
  trustOf(ruleID: string, company: Company): RuleTrust {
    const r = this.data.library.rules.find((x) => x.id === ruleID);
    return r ? ruleTrust(r, company, this.today) : { kind: "draft" };
  }
  verification(ruleID: string, company?: Company): RuleVerification | undefined {
    const v = company?.ruleOverrides?.[ruleID]?.verification;
    if (v && v.status === "confirmed") return v;
    return this.data.library.rules.find((r) => r.id === ruleID)?.verification;
  }
  explain = (o: Obligation) => explainObligation(o, (id) => this.docType(id)?.name ?? "文件");
  scheduleText = (s: Schedule) => scheduleSummary(s, (k) => changeKindLabel[k as ChangeKind]);

  confirmRule(ruleID: string, companyID: string | null, v: RuleVerification, schedule?: Schedule) {
    const word = v.status === "confirmed" ? "确认" : "改回待核对";
    this.commit((d) => {
      const ri = d.library.rules.findIndex((r) => r.id === ruleID);
      if (companyID) {
        const c = d.companies.find((x) => x.id === companyID);
        if (!c) return;
        c.ruleOverrides = { ...(c.ruleOverrides ?? {}), [ruleID]: { schedule, verification: v } };
        if (ri >= 0) this.appendRevision(d, ri, `${c.name} 单独${word}${schedule ? `，算法改为“${this.scheduleText(schedule)}”` : ""}（${v.confirmedBy}）`);
      } else if (ri >= 0) {
        d.library.rules[ri].verification = v;
        d.library.rules[ri].needsReview = v.status !== "confirmed";
        this.appendRevision(d, ri, `通用规则${word}（${v.confirmedBy}，${v.sourceKind}）`);
      }
    });
    this.showToast(v.status === "confirmed" ? "已记录核对信息。" : "已改回待核对。");
  }

  private ruleEditorValues(r: RuleTemplate) {
    return {
      name: r.name, localName: r.localName, jurisdictions: r.jurisdictions, entityForms: r.entityForms,
      schedule: r.schedule, adjust: r.adjust, responsibleHint: r.responsibleHint, penalty: r.penalty,
      notes: r.notes, enabled: r.enabled,
    };
  }
  ruleDraftChanged(next: RuleTemplate) {
    const current = this.data.library.rules.find((r) => r.id === next.id);
    return !!current && JSON.stringify(this.ruleEditorValues(current)) !== JSON.stringify(this.ruleEditorValues(next));
  }

  updateRule(next: RuleTemplate, inlineSave = false) {
    this.commit((d) => {
      const i = d.library.rules.findIndex((r) => r.id === next.id);
      if (i < 0) return;
      const old = d.library.rules[i];
      const changed = JSON.stringify(old.schedule) !== JSON.stringify(next.schedule) || old.adjust !== next.adjust;
      const oldText = this.scheduleText(old.schedule);
      d.library.rules[i] = {
        ...old,
        name: next.name,
        localName: next.localName,
        jurisdictions: next.jurisdictions,
        entityForms: next.entityForms,
        schedule: next.schedule,
        adjust: next.adjust,
        responsibleHint: next.responsibleHint,
        penalty: next.penalty,
        notes: next.notes,
        enabled: next.enabled,
      } as any;
      if (changed) {
        this.appendRevision(d, i, `算法由“${oldText}”改为“${this.scheduleText(next.schedule)}”`);
        const v = d.library.rules[i].verification;
        if (v?.status === "confirmed") { v.status = "draft"; d.library.rules[i].needsReview = true; }
      }
    }, { inlineRuleSaveID: inlineSave ? next.id : undefined });
  }

  /** 设置里的规则编辑器需要等模板库真正落盘，才能显示“已保存”或提供就地重试。 */
  async saveRuleAndWait(next: RuleTemplate, retry = false): Promise<boolean> {
    if (this.ruleDraftChanged(next)) this.updateRule(next, true);
    await this.flushWrites();
    if (retry && this.unsaved.has("library")) await this.persist(["library"], { inlineRuleSaveID: next.id });
    const saved = !this.unsaved.has("library");
    const changed = saved ? this.failedRuleSaves.delete(next.id) : !this.failedRuleSaves.has(next.id);
    if (!saved) this.failedRuleSaves.add(next.id);
    if (changed) this.emit();
    return saved;
  }

  private appendRevision(d: Draft<Data>, i: number, summary: string) {
    const revs = d.library.rules[i].revisions ?? [];
    const last = revs[revs.length - 1];
    if (last && last.on === this.today && last.summary.startsWith("算法由") && summary.startsWith("算法由")) revs[revs.length - 1] = { on: this.today, summary };
    else revs.push({ on: this.today, summary });
    d.library.rules[i].revisions = revs;
  }

  // MARK: 事项

  // 临时会话标识不写入档案。相同路径恢复或重载后，旧操作也要重新核对。
  private _filingSession = uuid();
  get filingSession(): string { return this._filingSession; }
  readonly filingDrafts = new FilingDrafts(() => this);
  resetFilingSession(replaced = false) {
    this._filingSession = uuid();
    this.filingDrafts.reset(replaced);
    if (replaced) this.savePendingImport(null);
  }

  resolveFilingTarget(request: FilingTargetRequest): FilingTargetResult {
    const store = this;
    return resolveFilingTarget({
      session: this.filingSession, unavailable: this.isLoading || this.loadFailed, today: this.today,
      get allObligations() { return store.allObligations; },
      get openObligations() { return store.openObligations; },
      records: this.data.records,
      hasCompany: id => this.data.companies.filter(c => c.id === id).length === 1,
      companyIDsForFilter: group => this.companyIDsForFilter(group), responsibleParty: this.responsibleParty,
    }, request);
  }

  private upsertRecord(d: Draft<Data>, o: Obligation, change: (r: ObligationRecord) => void) {
    let r = d.records.find((x) => x.key === o.key) as ObligationRecord | undefined;
    if (!r) {
      const base: ObligationRecord = o.record ? structuredClone(o.record) : { key: o.key, ruleID: o.rule.id, companyID: o.company.id, dueDate: o.originalDue, status: "pending", note: "" };
      d.records.push(base);
      r = d.records[d.records.length - 1] as ObligationRecord;
    }
    change(r);
  }

  private log(r: ObligationRecord, action: HandoffAction, partyID?: string, channel?: string) {
    r.log = [...(r.log ?? []), { action, at: D.nowStamp(), partyID: partyID ?? r.partyID, channel }];
  }

  /** 提示条的撤销只涉及本批事项。以提交时的实际记录为准，避免旧页面快照覆盖后续编辑。 */
  private editFilingRecords(os: readonly Obligation[], change: (r: ObligationRecord) => void) {
    const session = this.filingSession;
    const targets = new Map(os.map(o => [o.key, o]));
    const snapshot = () => new Map(this.data.records.filter(r => targets.has(r.key)).map(r => [r.key, r]));
    const before = snapshot();
    this.commit(d => {
      for (const o of targets.values()) this.upsertRecord(d, o, change);
    });
    // Immer 保留未修改的对象引用。只要一条记录被替换或移除，就整批停止撤销。
    const after = snapshot();
    return (options?: { silent?: boolean }): FilingUndoResult => {
      if (session !== this.filingSession || this.isLoading || this.loadFailed || this.isImporting) {
        if (!options?.silent) this.showToast("档案已切换或暂不可用，无法撤销这次操作。", undefined, "撤销", "failure");
        return { kind: "stale" };
      }
      const current = snapshot();
      const keys = [...after.keys()].filter(key => current.get(key) !== after.get(key));
      if (keys.length) {
        if (!options?.silent) this.showToast("相关申报已有新改动，无法撤销这次操作。", undefined, "撤销", "failure");
        return { kind: "conflict", keys };
      }
      this.commit(d => {
        for (let i = d.records.length - 1; i >= 0; i--) {
          const key = d.records[i].key;
          if (!after.has(key)) continue;
          const previous = before.get(key);
          if (previous) d.records[i] = previous;
          else d.records.splice(i, 1);
        }
      });
      return { kind: "undone" };
    };
  }

  complete(o: Obligation, receipt?: Document, opts: { toast?: boolean } = {}): CompletionResult {
    const undo = this.editFilingRecords([o], r => {
      r.status = "done"; r.completedOn = this.today;
      if (receipt) r.receiptDocumentID = receipt.id;
      this.log(r, "completed");
    });
    const next = this.openObligations.find((x) => x.rule.id === o.rule.id && x.company.id === o.company.id);
    const tail = next ? `下一次截止日 ${D.display(next.due, this.today)} 已排好。` : "";
    const result: CompletionResult = {
      text: (receipt ? "已完成，回执已存档。" : "已完成。") + tail,
      undo,
    };
    if (opts.toast !== false) this.showToast(result.text, result.undo);
    return result;
  }

  attachReceipt(doc: Document, o: Obligation) {
    this.commit((d) => this.upsertRecord(d, o, (r) => { r.receiptDocumentID = doc.id; }));
    this.showToast("回执已存档。");
  }

  draft(os: Obligation[], party: Party, channel: string) {
    const undo = this.editFilingRecords(os, r => {
      r.status = "drafted"; r.partyID = party.id; r.draftedOn = this.today;
      this.log(r, channel === "邮件" ? "drafted" : "copied", party.id, channel);
    });
    const what = "交办文字已复制";
    this.showToast(`${what}，粘贴发给${latinPad(party.name)}后点“确认已发送”${os.length > 1 ? ` ${os.length} 件` : ""}。`, undo);
  }

  private recordFilingContact(
    os: Obligation[], partyID?: string, channel?: string, { contactedOn = this.today, contactID }: FilingConfirmation = {},
  ) {
    const at = D.nowStamp();
    return this.editFilingRecords(os, r => {
      const previous = lastConfirmedContact(r);
      if (partyID) r.partyID = partyID;
      r.status = "handedOff";
      // 补录按实际日期留痕，跟进仍从本轮最近一次联系起算。
      r.handedOffOn = previous && previous > contactedOn ? previous : contactedOn;
      r.log = [...(r.log ?? []), { action: "sent", at, contactedOn, contactID, partyID: r.partyID, channel }];
    });
  }

  /** 仅由用户明确确认联系后调用。校验和本批写入之间不让出执行权，防止重复提交。 */
  async confirmFilingContact(handle: FilingDraftHandle, options: FilingConfirmation = {}) {
    if (this.isImporting) return { kind: "unavailable" as const };
    const state = this.filingDrafts.validate(handle);
    if (state.kind !== "ready") return state;
    const { draft } = state;
    const { partyID } = draft.source.recipient;
    const confirmation = resolveFilingConfirmation(this.data.parties, partyID, this.today, options);
    if (confirmation.kind === "invalid") return confirmation;
    const keys = new Set(draft.keys);
    const items = this.openObligations.filter(o => keys.has(o.key));
    const revert = this.recordFilingContact(items, partyID, draft.channel === "email" ? "邮件" : "消息", confirmation);
    const undo = () => revert({ silent: true });
    await this.flushWrites();
    if (draft.session !== this.filingSession) return { kind: "sessionMismatch" as const };
    // 保留内存改动供 retrySave 重试，避免再次追加联系日志。
    if (this.loadFailed || this.unsaved.has("records")) return { kind: "saveFailed" as const, undo };
    return { kind: "recorded" as const, undo };
  }

  confirmSent(os: Obligation[], party?: Party, channel?: string) {
    const undo = this.recordFilingContact(os, party?.id, channel);
    const p = party ?? (os[0] && this.responsibleParty(os[0]));
    const who = p ? `交给${latinPad(p.name)}` : "交办";
    this.showToast(os.length > 1 ? `已确认${who} ${os.length} 件，开始等回件。` : `已确认${who}，开始等回件。`, undo);
  }

  nudge(o: Obligation, channel: string) {
    this.commit((d) => this.upsertRecord(d, o, (r) => this.log(r, "copied", undefined, channel)));
    this.showToast("催办文字已复制，粘贴发给中介即可。");
  }

  revertToPending(o: Obligation) {
    const undo = this.editFilingRecords([o], r => {
      r.status = "pending"; r.completedOn = undefined; r.handedOffOn = undefined; r.draftedOn = undefined;
      this.log(r, "reverted");
    });
    this.showToast("已退回待交办。", undo);
  }

  lastContact(o: Obligation) { return lastConfirmedContact(o.record); }

  filingFollowUp(o: Obligation) { return filingFollowUp(o, this.responsibleParty(o), this.today); }

  /** 工作台和跟进清单复用同一批事项，不用再次计算日期或经办方。 */
  dueFollowUps(group: string | null = null) {
    if (this.isLoading || this.loadFailed) return [];
    const scope = this.companyIDsForFilter(group);
    if (group && !scope) return [];
    return this.openObligations.flatMap(obligation => {
      if (scope && !scope.has(obligation.company.id)) return [];
      const follow = this.filingFollowUp(obligation);
      return follow?.needsFollowUp ? [{ obligation, ...follow }] : [];
    }).sort((a, b) => a.due.localeCompare(b.due));
  }

  receipt = (o: Obligation) => (o.record?.receiptDocumentID ? this.data.documents.find((d) => d.id === o.record!.receiptDocumentID) : undefined);

  needsMe(o: Obligation) {
    const s = normalizedStatus(obligationStatus(o));
    if (s === "pending" || s === "drafted") return true;
    if (s === "handedOff") return this.waitingTooLong(o);
    return false;
  }

  setObligationParty(o: Obligation, partyID: string) { this.commit((d) => this.upsertRecord(d, o, (r) => { r.partyID = partyID; })); }
  /** 改回公司默认中介（去掉单独指定），可撤销。 */
  resetObligationParty(o: Obligation) { this.commit((d) => this.upsertRecord(d, o, (r) => { delete (r as any).partyID; }), { label: "改回默认中介", toast: "已改回公司默认中介。" }); }
  reschedule(o: Obligation, day?: Day) { this.commit((d) => this.upsertRecord(d, o, (r) => { r.overrideDue = day; })); }
  setObligationNote(o: Obligation, note: string) { this.commit((d) => this.upsertRecord(d, o, (r) => { r.note = note; })); }

  waitingTooLong(o: Obligation) { return this.filingFollowUp(o)?.needsFollowUp ?? false; }

  // MARK: 公司、人、关系

  upsertCompany(c: Company) {
    this.commit((d) => {
      const i = d.companies.findIndex((x) => x.id === c.id);
      if (i >= 0) d.companies[i] = c as any; else d.companies.push(c as any);
    });
  }

  companyRemovalDocuments(id: string) {
    const owner = ref("company", id);
    return [
      ...this.data.documents.filter((doc) => sameRef(doc.owner, owner)),
      ...this.data.trash.flatMap((entry) => entry.document && sameRef(entry.document.owner, owner) ? [entry.document] : []),
    ];
  }

  companyTransferError(sourceID: string, targetID: string) {
    const target = this.company(targetID);
    if (!target || sourceID === targetID) return "请选择另一家现有公司。";
    const activeTypes = new Set(this.data.documents.filter((doc) => !doc.supersededBy && sameRef(doc.owner, ref("company", targetID))).map((doc) => doc.typeID));
    for (const doc of this.companyRemovalDocuments(sourceID)) {
      const type = this.docType(doc.typeID);
      if (!type || !typeAppliesTo(type, target.jurisdiction)) return `“${type?.name ?? doc.originalFileName}”不适用于接收公司的法域。请选择其他公司，或保留原归属。`;
      if (!doc.supersededBy && activeTypes.has(doc.typeID)) return `接收公司已有“${type.name}”。请先核对版本，或保留原归属。`;
    }
    return null;
  }

  deleteCompany(c: Company, transferTo?: string) {
    if (!this.company(c.id)) return;
    if (transferTo) {
      const error = this.companyTransferError(c.id, transferTo);
      if (error) throw new Error(error);
    }
    const source = ref("company", c.id);
    const newOwner: NodeRef = transferTo ? ref("company", transferTo) : { ...source, formerCompanyName: c.name };
    this.performUndoable("删除公司", `已删除“${c.name}”。`, (d) => {
      for (const doc of d.documents) if (sameRef(doc.owner, source)) doc.owner = { ...newOwner };
      for (const entry of d.trash) if (entry.document && sameRef(entry.document.owner, source)) entry.document.owner = { ...newOwner };
      for (const group of d.groups) {
        group.tops = group.tops.filter((r) => !sameRef(r, source));
        group.extraCompanyIDs = group.extraCompanyIDs.filter((id) => id !== c.id);
        if (group.excludedCompanyIDs) group.excludedCompanyIDs = group.excludedCompanyIDs.filter((id) => id !== c.id);
      }
      d.companies = d.companies.filter((x) => x.id !== c.id);
      d.holdings = d.holdings.filter((h) => h.companyID !== c.id && !sameRef(h.holder, ref("company", c.id)));
      d.appointments = d.appointments.filter((a) => a.companyID !== c.id);
      d.sends = d.sends.filter((r) => r.companyID !== c.id);
    });
  }

  upsertPerson(p: Person) {
    this.commit((d) => { const i = d.people.findIndex((x) => x.id === p.id); if (i >= 0) d.people[i] = p as any; else d.people.push(p as any); });
  }
  upsertAppointment(a: Appointment) {
    if (a.from && a.fromNeedsReview) { a = { ...a }; delete a.fromNeedsReview; }
    this.commit((d) => { const i = d.appointments.findIndex((x) => x.id === a.id); if (i >= 0) d.appointments[i] = a as any; else d.appointments.push(a as any); });
  }
  upsertParty(p: Party) {
    this.commit((d) => { const i = d.parties.findIndex((x) => x.id === p.id); if (i >= 0) d.parties[i] = p as any; else d.parties.push(p as any); });
  }

  /** 记录一次变更，并把受影响的文件标为需要更新。 */
  recordChange(change: ChangeRecord) {
    this.commit((d) => {
      d.changes.push(change as any);
      if (change.companyID) {
        const affected = this.affectedCategories(change.kind);
        for (const doc of d.documents) {
          if (sameRef(doc.owner, ref("company", change.companyID)) && !doc.supersededBy) {
            const t = this.docType(doc.typeID);
            if (t && affected.includes(t.category)) doc.needsUpdate = true;
          }
        }
      }
    });
  }

  fileURL = (d: Document) => this.folder.abs(d.filePath);
  revealDocument = (d: Document) => platform().reveal(this.fileURL(d));
  /** 5.4：打开失败不再静默——给出原因和下一步。 */
  openDocument = async (d: Document) => {
    if (this.missingFiles.has(d.id)) { this.setError("这份文件的源文件不在数据文件夹里（可能还没同步下来，或被移动、删除）。可以在文件详情里“重新定位”，或“归档新版”。"); return; }
    try { await platform().openPath(this.fileURL(d)); }
    catch (e) {
      await this.checkFiles(true);
      this.setError(this.missingFiles.has(d.id)
        ? "找不到这份文件的源文件。可以在文件详情里“重新定位”，或“归档新版”。"
        : `打不开这份文件：${e instanceof Error ? e.message : String(e)}。可以在访达或资源管理器中显示后手动打开。`);
    }
  };
  /** 5.4：源文件丢失时，从别处选回来——复制进数据文件夹原来的位置，原件不动。 */
  async relocateDocument(d: Document): Promise<boolean> {
    const p = platform();
    const ext = (d.filePath.split(".").pop() || "pdf").toLowerCase();
    const picked = await p.pickFiles({ multiple: false, extensions: [ext], title: "选择这份文件现在的位置" });
    if (!picked.length) return false;
    const target = this.fileURL(d);
    try {
      await p.mkdirs(target.slice(0, Math.max(target.lastIndexOf("/"), target.lastIndexOf("\\"))));
      await p.copyFile(picked[0], target);
    } catch (e) { this.setError(`复制失败：${e instanceof Error ? e.message : String(e)}`); return false; }
    await this.checkFiles(true);
    this.showToast("已找回源文件，复制进了数据文件夹；你选的原件没有改动。");
    return true;
  }


  // MARK: 档案清单

  templateItems(jurisdiction: string): string[] {
    const custom = this.data.library.archiveItems?.[jurisdiction];
    if (custom) return custom.filter((id) => this.docType(id));
    return this.data.library.documentTypes
      .filter((t) => t.builtIn && t.owner === "company" && t.jurisdictions.length === 1 && t.jurisdictions[0] === jurisdiction)
      .map((t) => t.id);
  }

  setTemplateItems(ids: string[], jurisdiction: string) {
    this.commit((d) => { d.library.archiveItems = { ...(d.library.archiveItems ?? {}), [jurisdiction]: ids }; });
  }

  createItem(args: { name: string; category: string; jurisdiction?: string; validity: DocumentType["validity"]; months?: number; scope?: string; owner?: "company" | "person" }): DocumentType {
    const j = args.scope ?? args.jurisdiction;
    const t: DocumentType = {
      id: `custom.${uuid().slice(0, 8).toLowerCase()}`, name: args.name, category: args.category || args.name, localNames: [],
      jurisdictions: j ? [j] : [], owner: args.owner ?? "company", validity: args.validity, validityMonths: args.months, hints: [], builtIn: false,
    };
    this.commit((d) => {
      d.library.documentTypes.push(t as any);
      if (args.jurisdiction) {
        const ids = [...this.templateItems(args.jurisdiction), t.id];
        d.library.archiveItems = { ...(d.library.archiveItems ?? {}), [args.jurisdiction]: ids };
      }
    });
    return t;
  }

  itemApplies(t: DocumentType, c: Company): boolean {
    if (!t.entityForms?.length || !c.entityForm) return true;
    const local = new Set([...(this.jurisdiction(c.jurisdiction)?.entityForms ?? []), c.entityForm]);
    const relevant = t.entityForms.filter((f) => local.has(f));
    return !relevant.length || relevant.includes(c.entityForm);
  }

  itemIDs(c: Company): string[] {
    const a = c.archive ?? emptyArchive();
    const ids = this.templateItems(c.jurisdiction).filter((id) => {
      if (a.removed.includes(id)) return false;
      const t = this.docType(id);
      return t ? this.itemApplies(t, c) : true;
    });
    for (const id of a.added) if (!ids.includes(id) && this.docType(id)) ids.push(id);
    return ids;
  }

  hiddenByEntityForm(c: Company): DocumentType[] {
    return this.templateItems(c.jurisdiction).map((id) => this.docType(id)).filter((t): t is DocumentType => !!t && !this.itemApplies(t, c));
  }

  archive(c: Company): ArchiveItem[] {
    const d = this.data;
    return this.cached(`archive:${c.id}`, [c, d.documents, d.library, this.today, this.missingFiles], () => this.computeArchive(c));
  }

  private computeArchive(c: Company): ArchiveItem[] {
    const r = ref("company", c.id);
    const mine = this.data.documents.filter((d) => sameRef(d.owner, r));
    const a = c.archive ?? emptyArchive();
    const templ = new Set(this.templateItems(c.jurisdiction));
    const ids = this.itemIDs(c);
    for (const d of mine) if (!d.supersededBy && !ids.includes(d.typeID) && !nonArchiveTypeIDs.has(d.typeID)) ids.push(d.typeID);
    for (const id of Object.keys(a.custody ?? {})) if (!ids.includes(id) && this.docType(id)) ids.push(id);
    return ids.map((id) => {
      const it = this.itemFrom(id, mine);
      const set = a.custody?.[id] ?? (a.marks[id] ? custodyFromMark(a.marks[id]) : undefined);
      return { ...it, note: a.notes[id] ?? "", isExtra: !templ.has(id), suggested: templ.has(id),
        custody: simpleCustody(set) ?? "mine", explicit: !!set };
    });
  }

  private itemFrom(id: string, docs: Document[]) {
    const versions = docs.filter((d) => d.typeID === id);
    const currents = versions.filter((d) => !d.supersededBy);
    const current = currents.reduce<Document | undefined>((m, d) => (!m || (d.issueDate ?? d.addedOn) > (m.issueDate ?? m.addedOn) ? d : m), undefined);
    let state: ArchiveState = { kind: "missing" };
    if (current) {
      const f = this.freshness(current);
      state = f.kind === "valid" ? { kind: "valid" } : f.kind === "expiring" ? { kind: "expiring", days: f.days }
        : f.kind === "expired" ? { kind: "expired", days: f.days } : f.kind === "needsUpdate" ? { kind: "needsUpdate" } : f.kind === "fileMissing" ? { kind: "fileMissing" } : { kind: "noDate" };
    }
    const others = currents.filter((d) => d !== current);
    return { typeID: id, type: this.docType(id), document: current, olderVersions: versions.filter((d) => !!d.supersededBy).length, copies: others.length, others, state };
  }

  /** 是否设置过文件范围（含 4.x 旧标记）。没设置过时界面显示“未设置文件范围”，不显示百分比。 */
  scopeConfigured(_owner: NodeRef): boolean {
    // 5.6：常备文件按法域默认生效，不再需要先“设置范围”。
    return true;
  }
  /** 公司“档案 x/y”与完整度：只算“我负责”。 */
  companyCounts(c: Company) { return archiveCounts(this.archive(c), this.scopeConfigured(ref("company", c.id))); }
  companyFileAlerts(c: Company) {
    const archive = this.archive(c);
    return this.cached(`fileAlerts:${c.id}`, [archive], () => {
      const counts = { expired: 0, expiring: 0, needsUpdate: 0, unknown: 0, fileMissing: 0 };
      for (const item of archive) {
        if (!item.document || !inView(item.custody)) continue;
        for (const doc of [item.document, ...item.others]) {
          const { kind } = this.freshness(doc);
          if (kind !== "valid" && kind !== "superseded") counts[kind]++;
        }
      }
      return counts;
    });
  }
  personCounts(personID: string) { return archiveCounts(this.personArchive(personID), this.scopeConfigured(ref("person", personID))); }

  /** 法定应有的个人材料（建议）：护照或身份证件、住址证明；在任董事加董事同意书。 */
  private personSuggested(personID: string): Set<string> {
    const director = this.data.appointments.some((a) => a.personID === personID && isActiveOn(a, this.today) && a.title.includes("董事"));
    return new Set(["common.passport", "common.address", ...(director ? ["person.consent"] : [])]);
  }

  /** 个人档案：保管范围由用户设置；“我负责”的就是必备。没设置时：有文件 = 我负责，没文件 = 待确认。 */
  personArchive(personID: string): (ArchiveItem & { required: boolean })[] {
    const d = this.data;
    return this.cached(`parchive:${personID}`, [d.documents, d.library, d.appointments, d.people, this.today, this.missingFiles], () => {
      const r = ref("person", personID);
      const mine = d.documents.filter((x) => sameRef(x.owner, r));
      const p = this.person(personID);
      const sug = this.personSuggested(personID);
      const ids = d.library.documentTypes.filter((t) => t.owner === "person").map((t) => t.id);
      for (const x of mine) if (!ids.includes(x.typeID)) ids.push(x.typeID);
      return ids.map((id) => {
        const it = this.itemFrom(id, mine);
        const set = p?.archive?.custody?.[id];
        const custody: Custody = simpleCustody(set) ?? (it.document || sug.has(id) ? "mine" : "na");
        return { ...it, note: p?.archive?.notes?.[id] ?? "", isExtra: false, suggested: sug.has(id), custody, explicit: !!set, required: custody === "mine" };
      });
    });
  }

  /** 批量设置保管范围。custody = null 表示清除（回到默认）。可撤销。 */
  setCustody(owners: NodeRef[], typeIDs: string[], custody: Custody | null) {
    if (!owners.length || !typeIDs.length) return;
    // rc.10：提示文字只用“需要 / 不适用或不归我保管”
    const n = `${owners.length > 1 ? `${owners.length} 个对象的` : ""}${typeIDs.length > 1 ? `${typeIDs.length} 项` : ""}`;
    const msg = !custody || custody === "mine" ? `已恢复为需要${n ? `（${n}）` : ""}。` : custody === "na" ? `已设为不适用或不归我保管${n ? `（${n}）` : ""}。` : `已把 ${n || "1 项"}设为“${custodyLabel[custody]}”。`;
    return this.performUndoable("设置文件范围", msg, (d) => {
      for (const o of owners) {
        if (o.kind === "company") {
          const c = d.companies.find((x) => x.id === o.id); if (!c) continue;
          if (!c.archive) c.archive = emptyArchive();
          const m = { ...(c.archive.custody ?? {}) };
          for (const t of typeIDs) { if (custody) m[t] = custody; else delete m[t]; delete c.archive.marks[t]; }
          c.archive.custody = m;
        } else {
          const p = d.people.find((x) => x.id === o.id); if (!p) continue;
          const a = p.archive ?? { custody: {}, notes: {} };
          const m = { ...(a.custody ?? {}) };
          for (const t of typeIDs) { if (custody) m[t] = custody; else delete m[t]; }
          p.archive = { custody: m, notes: a.notes ?? {} };
        }
      }
    });
  }

  /** 批量应用一个范围方案：plan = 条目 → 范围。返回将要改动的条目数（预览用 dryRun）。 */
  scopeChanges(owners: NodeRef[], plan: Record<string, Custody>): { owner: NodeRef; typeID: string; from: Custody; to: Custody }[] {
    const out: { owner: NodeRef; typeID: string; from: Custody; to: Custody }[] = [];
    for (const o of owners) {
      const items = o.kind === "company" ? (this.company(o.id) ? this.archive(this.company(o.id)!) : []) : this.personArchive(o.id);
      for (const [t, to] of Object.entries(plan)) {
        const it = items.find((i) => i.typeID === t);
        const from: Custody = it?.custody ?? "pending";
        if (from !== to || !it?.explicit) out.push({ owner: o, typeID: t, from, to });
      }
    }
    return out;
  }
  applyScope(owners: NodeRef[], plan: Record<string, Custody>) {
    const ch = this.scopeChanges(owners, plan);
    if (!ch.length) return;
    return this.performUndoable("应用文件范围", `已更新 ${new Set(ch.map((x) => refKey(x.owner))).size} 个对象的 ${ch.length} 处文件范围。`, (d) => {
      for (const x of ch) {
        if (x.owner.kind === "company") {
          const c = d.companies.find((y) => y.id === x.owner.id); if (!c) continue;
          if (!c.archive) c.archive = emptyArchive();
          c.archive.custody = { ...(c.archive.custody ?? {}), [x.typeID]: x.to }; delete c.archive.marks[x.typeID];
        } else {
          const p = d.people.find((y) => y.id === x.owner.id); if (!p) continue;
          const a = p.archive ?? { custody: {}, notes: {} };
          p.archive = { custody: { ...(a.custody ?? {}), [x.typeID]: x.to }, notes: a.notes ?? {} };
        }
      }
    });
  }

  /**
   * 证据链：这份文件关联到哪些公司、人、任职、持股（不含主人 owner）。
   * 合并三处来源：文件上的 links、5.1 的 relatedCompanyID、股权与任职上的“核实依据”。
   */
  linksOf(doc: Document): EvidenceLink[] {
    const out: EvidenceLink[] = [...(doc.links ?? [])];
    const has = (t: EvidenceLink["target"], id: string) => out.some((l) => l.target === t && l.id === id);
    if (doc.relatedCompanyID && !has("company", doc.relatedCompanyID)) out.push({ target: "company", id: doc.relatedCompanyID, kind: "other" });
    for (const h of this.data.holdings) if (h.evidence?.documentID === doc.id && !has("holding", h.id)) out.push({ target: "holding", id: h.id, kind: "shareholding", page: h.evidence.page, note: h.evidence.note });
    for (const a of this.data.appointments) if (a.evidence?.documentID === doc.id && !has("appointment", a.id)) out.push({ target: "appointment", id: a.id, kind: "appointment", page: a.evidence.page, note: a.evidence.note });
    return out;
  }
  /** 某个对象（公司、人、任职、持股）的全部证据文件，含它作为主人的文件之外、经证据链关联过来的。 */
  evidenceFor(target: EvidenceLink["target"], id: string): { doc: Document; link: EvidenceLink }[] {
    const out: { doc: Document; link: EvidenceLink }[] = [];
    const appts = target === "company" ? new Set(this.data.appointments.filter((a) => a.companyID === id).map((a) => a.id)) : target === "person" ? new Set(this.data.appointments.filter((a) => a.personID === id).map((a) => a.id)) : new Set<string>();
    const holds = target === "company" ? new Set(this.data.holdings.filter((h) => h.companyID === id).map((h) => h.id)) : target === "person" ? new Set(this.data.holdings.filter((h) => h.holder.kind === "person" && h.holder.id === id).map((h) => h.id)) : new Set<string>();
    for (const doc of this.data.documents) {
      for (const l of this.linksOf(doc)) {
        // 5.5.5：旧版文件只在它仍是任职或持股的核实依据时列出（标“旧版”），免得依据“消失”
        if (doc.supersededBy && !(l.target === "appointment" || l.target === "holding")) continue;
        if ((l.target === target && l.id === id) || (l.target === "appointment" && appts.has(l.id)) || (l.target === "holding" && holds.has(l.id))) {
          if (sameRef(doc.owner, ref(target === "company" ? "company" : "person", id)) && l.target === target) continue;
          out.push({ doc, link: l }); }
      }
    }
    return out;
  }
  /** 一份文件的最新版本（沿 supersededBy 往下找）。 */
  latestVersion(doc: Document): Document {
    let d = doc; const seen = new Set<string>();
    while (d.supersededBy && !seen.has(d.id)) { seen.add(d.id); const n = this.data.documents.find((x) => x.id === d.supersededBy); if (!n) break; d = n; }
    return d;
  }
  /** 5.5.5：把旧版作为依据的任职、持股和证据关联改到最新版本上，保持“已核实”。 */
  useLatestAsEvidence(old: Document) {
    const latest = this.latestVersion(old);
    if (latest.id === old.id) return;
    this.commit((d) => {
      for (const h of d.holdings) if (h.evidence?.documentID === old.id) h.evidence = { ...h.evidence, documentID: latest.id };
      for (const a of d.appointments) if (a.evidence?.documentID === old.id) a.evidence = { ...a.evidence, documentID: latest.id };
      const o = d.documents.find((x) => x.id === old.id), n = d.documents.find((x) => x.id === latest.id);
      if (o && n && o.links?.length) {
        const keep = (o.links ?? []).filter((l) => l.target === "appointment" || l.target === "holding");
        n.links = [...(n.links ?? []), ...keep.filter((l) => !(n.links ?? []).some((x) => x.target === l.target && x.id === l.id))] as any;
        o.links = (o.links ?? []).filter((l) => !keep.includes(l)) as any;
      }
    }, { label: "改用新版作为依据" });
    this.showToast("已改用新版作为依据。");
  }
  setLinks(docID: string, links: EvidenceLink[]) {
    this.commit((d) => { const x = d.documents.find((y) => y.id === docID); if (!x) return; x.links = links as any; delete x.relatedCompanyID; }, { label: "证据关联" });
  }
  evidenceTargetName(l: EvidenceLink): string {
    if (l.target === "company") return this.company(l.id)?.name ?? "已删除的公司";
    if (l.target === "person") return this.person(l.id)?.name ?? "已删除的人员";
    if (l.target === "appointment") { const a = this.data.appointments.find((x) => x.id === l.id); return a ? `${this.person(a.personID)?.name ?? ""} · ${a.title} · ${this.company(a.companyID)?.name ?? ""}` : "已删除的任职"; }
    const h = this.data.holdings.find((x) => x.id === l.id); return h ? `${this.nameOf(h.holder)} 持有 ${this.company(h.companyID)?.name ?? ""} ${Number(h.percent.toFixed(2))}%` : "已删除的持股";
  }

  /** 关联到某家公司的个人文件（现行版本）：5.3 起读证据链。 */
  relatedPersonDocuments(companyID: string): Document[] {
    return this.data.documents.filter((x) => x.owner.kind === "person" && !x.supersededBy && this.linksOf(x).some((l) => l.target === "company" && l.id === companyID));
  }

  setDocumentCompany(docID: string, companyID: string | undefined) {
    this.commit((d) => { const x = d.documents.find((y) => y.id === docID); if (!x) return;
      const links = (x.links ?? []).filter((l) => l.target !== "company");
      if (companyID) links.push({ target: "company", id: companyID, kind: x.typeID === "person.consent" || x.typeID === "person.appointment" || x.typeID === "person.resignation" ? "appointment" : "other" });
      x.links = links; delete x.relatedCompanyID; }, { label: "关联公司" });
  }

  archiveProgress(c: Company): { have: number; total: number } {
    if (c.status === "forming") return { have: 0, total: 0 };
    const n = this.companyCounts(c);
    return { have: n.held, total: n.total };
  }

  private editArchive(d: Draft<Data>, companyID: string, change: (a: Draft<NonNullable<Company["archive"]>>) => void) {
    const c = d.companies.find((x) => x.id === companyID);
    if (!c) return;
    if (!c.archive) c.archive = emptyArchive();
    change(c.archive);
  }

  setMark(mark: ItemMark | null, item: string, company: string) {
    const name = this.docType(item)?.name ?? "条目";
    this.performUndoable(mark ? "标记原因" : "清除标记", mark ? `已把“${name}”标记为${itemMarkLabel[mark]}` : `已清除“${name}”的标记`,
      (d) => this.editArchive(d, company, (a) => { if (mark) a.marks[item] = mark; else delete a.marks[item]; }));
  }

  setItemNote(note: string, item: string, company: string) {
    this.commit((d) => this.editArchive(d, company, (a) => { if (note) a.notes[item] = note; else delete a.notes[item]; }));
  }

  addItem(typeID: string, company: string) {
    this.commit((d) => this.editArchive(d, company, (a) => {
      a.removed = a.removed.filter((x) => x !== typeID);
      if (!a.added.includes(typeID)) a.added.push(typeID);
    }));
  }

  removeItem(typeID: string, company: string) {
    this.commit((d) => this.editArchive(d, company, (a) => {
      a.added = a.added.filter((x) => x !== typeID);
      if (!a.removed.includes(typeID)) a.removed.push(typeID);
    }));
  }

  dropItem(typeID: string, company: string) {
    const name = this.docType(typeID)?.name ?? "条目";
    this.performUndoable("移除条目", `已从这家公司的清单移除“${name}”`, (d) => this.editArchive(d, company, (a) => {
      a.added = a.added.filter((x) => x !== typeID);
      if (!a.removed.includes(typeID)) a.removed.push(typeID);
    }));
  }

  overviewCategories(list: Company[]): string[] {
    const count = new Map<string, number>(), first = new Map<string, number>();
    let n = 0;
    for (const c of list) for (const id of this.itemIDs(c)) {
      const cat = this.docType(id)?.category ?? "其他";
      count.set(cat, (count.get(cat) ?? 0) + 1);
      if (!first.has(cat)) first.set(cat, n++);
    }
    return [...count.keys()].sort((a, b) => count.get(b)! - count.get(a)! || first.get(a)! - first.get(b)!);
  }

  // MARK: 品牌

  rowsOf(g: CorporateGroup, day?: Day): GroupRow[] {
    const dd = day ?? this.today;
    return this.cached(`rows:${g.id}:${dd}`, [g, this.data.holdings, this.data.companies], () => groupRows(g, this.data.holdings, this.data.companies, dd));
  }
  companyIDsIn = (g: CorporateGroup, day?: Day): Set<string> => { const rows = this.rowsOf(g, day); return this.cached(`ids:${g.id}:${day ?? this.today}`, [rows], () => new Set(rows.map((r) => r.companyID))); };
  groupsContaining = (companyID: string) => this.data.groups.filter((g) => this.companyIDsIn(g).has(companyID));
  get ungroupedCompanies(): Company[] {
    return this.cached("ungrouped", [this.data.groups, this.data.companies, this.data.holdings, this.today], () => {
      const inAny = new Set<string>();
      for (const g of this.data.groups) for (const id of this.companyIDsIn(g)) inAny.add(id);
      return this.data.companies.filter((c) => !inAny.has(c.id)).sort((a, b) => a.name.localeCompare(b.name));
    });
  }
  companyIDsForFilter(filter: string | null, day?: Day): Set<string> | null {
    if (!filter) return null;
    if (filter === ungrouped) return new Set(this.ungroupedCompanies.map((c) => c.id));
    const g = this.group(filter);
    return g ? this.companyIDsIn(g, day) : null;
  }
  attentionCompanyDocuments(filter: string | null) {
    const scope = this.companyIDsForFilter(filter);
    return this.documentsNeedingAttention.filter((d) => d.owner.kind === "company" && (!scope || scope.has(d.owner.id)));
  }
  attentionCount = (filter: string | null) => this.attentionCompanyDocuments(filter).length;
  /** 缺件统计（与公司页“档案 x/y”同一口径）：范围内缺件的公司数和条目数。 */
  missingSummary(filter: string | null, companyID?: string) {
    const scope = this.companyIDsForFilter(filter);
    let companies = 0, items = 0;
    for (const c of this.data.companies) {
      if (companyID !== undefined && c.id !== companyID) continue;
      if (scope && !scope.has(c.id)) continue;
      if (c.status === "dissolved" || c.status === "redomiciled" || c.status === "forming") continue;
      const m = this.companyCounts(c).missing;
      if (m) { companies++; items += m; }
    }
    return { companies, items };
  }
  /** 有文件需要处理的公司数（侧栏“公司”的角标）。 */
  attentionCompanyCount = (filter: string | null) => new Set(this.attentionCompanyDocuments(filter).map((d) => d.owner.id)).size;
  get attentionPersonalCount() { return this.documentsNeedingAttention.filter((d) => d.owner.kind === "person").length; }
  filterName(filter: string | null) {
    if (!filter) return "全部公司";
    if (filter === ungrouped) return "未归入品牌";
    return this.group(filter)?.name ?? "全部公司";
  }
  topLabel = (g: CorporateGroup) => g.tops.map((t) => this.nameOf(t)).join("、");

  createGroup(name: string, top: NodeRef): CorporateGroup {
    const g: CorporateGroup = { id: uuid(), name, tops: [top], extraCompanyIDs: [], notes: "" };
    this.commit((d) => { d.groups.push(g as any); });
    return g;
  }
  updateGroup(g: CorporateGroup) {
    this.commit((d) => { const i = d.groups.findIndex((x) => x.id === g.id); if (i >= 0) d.groups[i] = g as any; else d.groups.push(g as any); });
  }
  deleteGroup(g: CorporateGroup) { this.commit((d) => { d.groups = d.groups.filter((x) => x.id !== g.id); }); }

  addToGroup(companyID: string, groupID: string) {
    this.commit((d) => {
      const g = d.groups.find((x) => x.id === groupID);
      if (!g) return;
      if (g.excludedCompanyIDs) g.excludedCompanyIDs = g.excludedCompanyIDs.filter((x) => x !== companyID);
      const reach = groupRows(g as CorporateGroup, this.data.holdings, this.data.companies, this.today).map((r) => r.companyID);
      if (!reach.includes(companyID)) g.extraCompanyIDs.push(companyID);
    });
  }

  membership(companyID: string, g: CorporateGroup): GroupMembership { return membershipOf(companyID, g, this.rowsOf(g)); }

  /** 移出品牌：手动加入的直接去掉；股权推导出来的记为“已排除”。返回结果说明。 */
  moveOut(companyID: string, groupID: string): string {
    const g0 = this.group(groupID);
    if (!g0) return "";
    const m = this.membership(companyID, g0);
    this.commit((d) => {
      const g = d.groups.find((x) => x.id === groupID)!;
      g.extraCompanyIDs = g.extraCompanyIDs.filter((x) => x !== companyID);
      if (m.kind === "top") g.tops = g.tops.filter((t) => !sameRef(t, ref("company", companyID)));
      const reach = groupRows({ ...(g as CorporateGroup), extraCompanyIDs: [] }, this.data.holdings, this.data.companies, this.today).map((r) => r.companyID);
      if (reach.includes(companyID) || m.kind === "excluded") g.excludedCompanyIDs = [...new Set([...(g.excludedCompanyIDs ?? []), companyID])].sort();
    });
    const rest = this.groupsContaining(companyID).map((x) => x.name);
    const base = `已从${latinPad(g0.name)}移出`;
    return rest.length ? base + "，仍属于" + rest.join("、") : base + "，现在不属于任何品牌";
  }

  restoreToGroup(companyID: string, groupID: string) {
    this.commit((d) => {
      const g = d.groups.find((x) => x.id === groupID);
      if (g?.excludedCompanyIDs) g.excludedCompanyIDs = g.excludedCompanyIDs.filter((x) => x !== companyID);
    });
  }

  membershipExplanation(companyID: string, g: CorporateGroup): string {
    const m = this.membership(companyID, g);
    switch (m.kind) {
      case "top": return `你把它设为${latinPad(g.name)}的顶层`;
      case "manual": return "你手动加入，还没连上品牌里的持股关系";
      case "excluded": return `股权能推导到，但你把它排除在${latinPad(g.name)}之外`;
      case "none": return `不在${latinPadStart(g.name)}`;
      case "derived":
        return m.path.slice(0, -1).map((n, k) => `${this.nameOf(n)} 持有 ${percentLabel(m.percents[k])}`).join(" → ") + " → 这家公司";
    }
  }

  tidyGroups(d: Draft<Data>) {
    for (const g of d.groups) {
      const reach = new Set(groupRows({ ...(g as CorporateGroup), extraCompanyIDs: [] }, d.holdings as Holding[], d.companies as Company[], this.today).map((r) => r.companyID));
      const next = g.extraCompanyIDs.filter((id) => !reach.has(id) && d.companies.some((c) => c.id === id));
      if (next.length !== g.extraCompanyIDs.length) g.extraCompanyIDs = next;
    }
  }

  /** 新公司的默认资料（不保存）。实体类型取该法域的第一种。 */
  newCompanyDraft(name: string, jurisdiction: string): Company {
    return {
      id: uuid(), name, formerNames: [], aliases: [], jurisdiction, entityForm: this.jurisdiction(jurisdiction)?.entityForms?.[0] ?? "", registrationNumber: "", fiscalYearEnd: "12-31",
      status: "active", group: "", registeredAddress: "", rulePartyIDs: {}, disabledRuleIDs: [], trackingSince: this.today, notes: "",
    };
  }

  createCompany(name: string, jurisdiction: string): Company {
    const c: Company = { ...this.newCompanyDraft(name, jurisdiction), entityForm: "" };
    this.commit((d) => { d.companies.push(c as any); });
    return c;
  }

  // MARK: Charter 4

  /** 公司所属品牌（第一个包含它的品牌）；共用公司返回 undefined。 */
  brandOf = (companyID: string): CorporateGroup | undefined => this.groupsContaining(companyID)[0];
  brandColor = (g?: CorporateGroup | null): string => {
    if (!g) return "#9A9AA3";
    // 5.3.1：显示用户选的原色，不再映射；状态色在设置里提示更换
    if (g.color) return g.color;
    const i = [...this.data.groups].sort((a, b) => a.name.localeCompare(b.name)).findIndex((x) => x.id === g.id);
    return brandPalette[(i < 0 ? 0 : i) % brandPalette.length];
  };

  /** 一张表新建公司：股东（已有或新建）、董事（已有的人自动关联）、品牌、默认中介，一次提交、一次撤销。 */
  createCompanyFull(args: {
    name: string; jurisdiction: string; groupID?: string; partyID?: string; percent: number;
    holder: { kind: "existing"; ref: NodeRef } | { kind: "newCompany"; name: string; jurisdiction: string; entityForm?: string } | { kind: "newPerson"; name: string } | null;
    extraHolders?: { ref?: NodeRef; newPersonName?: string; percent: number }[];
    directors: string[]; incorporationDate?: Day; registrationNumber?: string; entityForm?: string;
    /** rc.8（P1-1）：董事 / 股东的起始日，与成立日分开；未提供 = 未知（不再自动取成立日） */ directorsFrom?: Day; holdersFrom?: Day;
    /** 5.6：每个人可以同时担任多个职务；没有时按董事处理。 */
    roles?: Record<string, string[]>;
  }): Company {
    const draft = this.newCompanyDraft(args.name.trim(), args.jurisdiction);
    const c: Company = { ...draft, entityForm: args.entityForm ?? draft.entityForm, defaultPartyID: args.partyID,
      incorporationDate: args.incorporationDate, registrationNumber: args.registrationNumber ?? "" };
    this.commit((d) => {
      d.companies.push(c as any);
      let holder: NodeRef | null = null;
      const h = args.holder;
      if (h?.kind === "existing") holder = h.ref;
      else if (h?.kind === "newCompany") {
        const pc: Company = { ...this.newCompanyDraft(h.name.trim(), h.jurisdiction), ...(h.entityForm !== undefined ? { entityForm: h.entityForm } : {}) };
        d.companies.push(pc as any); holder = ref("company", pc.id);
      } else if (h?.kind === "newPerson") {
        const pp = newPerson(h.name.trim()); d.people.push(pp as any); holder = ref("person", pp.id);
      }
      if (holder) d.holdings.push({ id: uuid(), holder, companyID: c.id, percent: args.percent, shares: "", shareClass: "", isNominee: false, from: args.holdersFrom, recordedOn: this.today, verified: false } as any);
      for (const x of args.extraHolders ?? []) {
        let r = x.ref ?? null;
        if (!r && x.newPersonName?.trim()) { const pp = newPerson(x.newPersonName.trim()); d.people.push(pp as any); r = ref("person", pp.id); }
        if (r && x.percent > 0) d.holdings.push({ id: uuid(), holder: r, companyID: c.id, percent: x.percent, shares: "", shareClass: "", isNominee: false, from: args.holdersFrom, recordedOn: this.today, verified: false } as any);
      }
      for (const raw of args.directors) {
        const name = raw.trim(); if (!name) continue;
        let p = d.people.find((x) => x.name === name || x.aliases.includes(name));
        if (!p) { const np = newPerson(name); d.people.push(np as any); p = d.people[d.people.length - 1]; }
        const titles = args.roles?.[name]?.length ? args.roles[name] : ["董事"];
        for (const title of titles)
          d.appointments.push({ id: uuid(), personID: p.id, companyID: c.id, title, ...(title === "董事" ? { roleID: "common.director" } : {}), from: args.directorsFrom, recordedOn: this.today, verified: false } as any);
      }
      if (args.groupID) {
        const g = d.groups.find((x) => x.id === args.groupID);
        if (g) {
          const reach = groupRows(g as CorporateGroup, d.holdings as Holding[], d.companies as Company[], this.today).map((r) => r.companyID);
          if (!reach.includes(c.id)) g.extraCompanyIDs.push(c.id);
        }
      }
      // rc.8（P1-1）：“在 Charter 中建立”记在录入当天；成立日单独一条“公司成立”
      d.changes.push({ id: uuid(), companyID: c.id, kind: "other", effectiveOn: this.today, recordedOn: this.today, summary: "在 Charter 中建立" } as any);
      if (args.incorporationDate) d.changes.push({ id: uuid(), companyID: c.id, kind: "other", effectiveOn: args.incorporationDate, recordedOn: this.today, summary: "公司成立", backfill: true } as any);
    }, { label: `新建 ${c.name}` });
    return c;
  }

  // MARK: Charter 4 就地编辑：直接改，自动记入变更历史（事件型申报会按变更自动出现在到期里）

  previewAddressChange(input: AddressChangeRequest) {
    return previewAddressChange(this, input, this.writeAddressChange);
  }

  undoAddressChange(input: UndoAddressChangeRequest) {
    return undoAddressChange(this, input, this.writeAddressChange);
  }

  private writeAddressChange: AddressWrite = (session, prepare, evidenceID) => this.enqueueWrite(async (): Promise<AddressWriteResult> => {
    const available = () => !this.isLoading && !this.loadFailed && !this.isImporting && !this.unsaved.size;
    if (session !== this.filingSession) return { kind: "sessionMismatch" };
    if (!available()) return { kind: "unavailable" };
    const folder = this.folder, before = this.data, today = this.today;
    const current = () => available() && folder === this.folder && session === this.filingSession &&
      before === this.data && today === this.today;
    let patch;
    try {
      if (evidenceID) {
        const doc = before.documents.find(d => d.id === evidenceID);
        if (!doc?.filePath.startsWith("files/") || !safeEntryName(doc.filePath, platform().os)) return { kind: "conflict" };
        const stat = await platform().stat(folder.abs(doc.filePath));
        if (!stat.exists || stat.isDir || stat.error) return { kind: "conflict" };
      }
      patch = await prepare();
      const dates = await folder.modificationDates();
      if (["companies", "changes", "documents", "obligations", "templates"].some(k => dates[k] !== this.lastLoaded[k]))
        return { kind: "externalChange" };
    } catch { return { kind: "unavailable" }; }
    if (!current() || !patch) return { kind: "conflict" };
    if ("kind" in patch) return patch;
    const writes = Object.entries(patch);
    const conflict = new Error("变更保存期间档案已改变");
    let result: AddressWriteResult = { kind: "saved" };
    try {
      await folder.saveCollections(writes, () => {
        if (!current()) throw conflict;
        // 旧的全集合快照会把地址、变更及文件标记分开恢复。保留不相交的撤销步骤。
        this.undoStack = this.undoStack.filter(entry => !entry.parts.some(part => part in patch));
        this.redoStack = [];
        this.data = { ...before, ...patch };
      });
    } catch (e) {
      if (!(e instanceof CollectionSaveError)) return { kind: "saveFailed" };
      if (e.rollbackFailures.length) {
        this.recoveryRequired = this.loadFailed = true;
        this.setError("地址变更未能完整回滚，已暂停写入。请先检查档案和备份。");
        return { kind: "recoveryRequired" };
      }
      result = { kind: e.cause === conflict ? "conflict" : "saveFailed" };
    }
    // 写回原件也会改变修改时间，成功回滚后可重试原预览。
    for (const [name] of writes) {
      try { this.lastLoaded[name] = await folder.modificationDate(name); }
      catch { delete this.lastLoaded[name]; }
    }
    if (result.kind === "saved") { this.afterChange(); this.onSaved?.(); }
    return result;
  });

  private editWithHistory(label: string, companyID: string, kind: ChangeKind, summary: string, fn: (d: Draft<Data>) => void, opts: EntryNature = {}) {
    const effectiveOn = opts.effectiveOn ?? (opts.effectiveUnknown ? (opts.asOf ?? this.today) : this.today);
    const change: ChangeRecord = { id: uuid(), companyID, kind, effectiveOn, recordedOn: this.today, summary,
      ...(opts.backfill ? { backfill: true } : {}), ...(opts.effectiveUnknown ? { effectiveUnknown: true } : {}), ...(opts.asOf ? { asOf: opts.asOf } : {}),
      ...(opts.evidence ? { evidenceDocumentID: opts.evidence.documentID } : {}),
      ...(opts.correction ? { correction: true } : {}), ...(opts.pending ? { pending: opts.pending } : {}) };
    const beforeH = new Map(this.data.holdings.map((h) => [h.id, `${h.from}|${h.to}`]));
    const beforeA = new Map(this.data.appointments.map((a) => [a.id, `${a.from}|${a.to}`]));
    const { undoID } = this.commit((d) => {
      fn(d);
      const hs = d.holdings.filter((h) => beforeH.get(h.id) !== `${h.from}|${h.to}`).map((h) => h.id);
      const as = d.appointments.filter((a) => beforeA.get(a.id) !== `${a.from}|${a.to}`).map((a) => a.id);
      if (hs.length || as.length) change.links = { holdings: hs, appointments: as };
      d.changes.push(change as any);
      const affected = opts.backfill || opts.correction ? [] : this.affectedCategories(kind);
      for (const doc of d.documents) {
        if (sameRef(doc.owner, ref("company", companyID)) && !doc.supersededBy) {
          const t = this.docType(doc.typeID);
          if (t && affected.includes(t.category)) doc.needsUpdate = true;
        }
      }
    }, { label });
    const events = this.company(companyID) && !opts.backfill && !opts.correction && !opts.effectiveUnknown ? this.eventRules(kind, this.company(companyID)!, effectiveOn) : [];
    const tail = opts.backfill ? "，按补录处理，不生成提醒" : events.length ? `，并加入到期：${events.map(([r]) => r.name).join("、")}` : "";
    const future = opts.pending ? `，${effectiveOn} 生效，之前公司页仍显示现状` : "";
    const msg = opts.correction ? `已更正：${summary}。不生成申报；如果这是一次正式变更，请用“记一次变更”。` : `${summary}。已记入变更历史${future}${tail}。`;
    this.showToast(msg, undoID ? () => this.undoID(undoID) : undefined);
    return change.id;
  }

  /** 5.6 记一次变更：一次写入数据、变更历史、需更新的文件与申报事项。可撤销。 */
  recordStructuredChange(companyID: string, kind: ChangeKind, effectiveOn: Day, summary: string, fn: (d: Draft<Data>) => void, evidence?: Evidence, pending?: ChangeRecord["pending"]) {
    return this.editWithHistory("记一次变更", companyID, kind, summary, fn, { effectiveOn, ...(evidence ? { evidence } : {}), ...(pending ? { pending } : {}) });
  }
  /** beta.10：把已到生效日的未来变更写入公司。载入和跨日时调用。返回写入的条数。 */
  applyDuePendingChanges(): number {
    // 长时间未打开档案时可能跨过多个生效日。同一天保留录入顺序。
    const due = this.data.changes.filter((ch) => ch.pending && !ch.appliedOn && ch.effectiveOn <= this.today)
      .sort((a, b) => a.effectiveOn.localeCompare(b.effectiveOn));
    if (!due.length) return 0;
    this.commit((d) => {
      for (const ch of due) {
        const x = d.companies.find((y) => y.id === ch.companyID); const rec = d.changes.find((y) => y.id === ch.id);
        if (!x || !rec || !ch.pending) continue;
        const { field, value } = ch.pending;
        // 同一天可能补生效多笔预约，必须逐笔记下此刻的前值。
        if (field === "registeredAddress" && rec.addressUndo?.version === 1) {
          rec.addressUndo.applied = { on: this.today, before: x.registeredAddress };
        }
        if (field === "name" && x.name !== value) { if (!x.formerNames.includes(x.name)) x.formerNames.push(x.name); x.name = String(value); }
        else if (field === "defaultPartyID") x.defaultPartyID = (value as string) || undefined;
        else (x as any)[field] = value;
        rec.appliedOn = this.today;
      }
    }, { label: "未来变更生效" });
    return due.length;
  }
  /** 只读检查。同步盘变动后须重载再审阅，不能用旧快照写回外发记录或用途模板。 */
  async packetDataCurrent() {
    const folder = this.folder, session = this.filingSession;
    await this.flushWrites();
    const files = ["companies", "people", "appointments", "documents", "templates", "sends"];
    try {
      const dates = await folder.modificationDates();
      return folder === this.folder && session === this.filingSession && !this.loadFailed && !this.isLoading && !this.isImporting
        && !this.unsaved.size && files.every(name => dates[name] === this.lastLoaded[name]);
    } catch { return false; }
  }

  /** beta.10：文件包导出后，用户确认已经发出去。 */
  markPacketSent(id: string, day: Day = this.today) {
    this.commit((d) => { const r = d.sends.find((x) => x.id === id); if (r) r.sentOn = day; }, { label: "标为已发送" });
    this.showToast("已标为已发送。");
  }
  /** 还没生效的未来变更（公司页用来提示“X 月 X 日起改为…”）。 */
  pendingChanges(companyID: string) { return this.data.changes.filter((ch) => ch.companyID === companyID && ch.pending && !ch.appliedOn); }
  /** 预览这次变更会生成的申报事项。 */
  previewChangeEvents(kind: ChangeKind, companyID: string, effectiveOn: Day): { name: string; due: Day }[] {
    const c = this.company(companyID);
    return c ? this.eventRules(kind, c, effectiveOn).map(([r, due]) => ({ name: r.name, due })) : [];
  }

  /** 改基本信息。只有名称、地址、编号、状态等有法律意义的字段记入历史。 */
  editCompanyField<K extends keyof Company>(c: Company, key: K, value: Company[K], label: string) {
    const old = c[key];
    if (old === value) return;
    const kind: ChangeKind = key === "registeredAddress" ? "addressChange" : key === "name" ? "nameChange" : key === "status" ? "statusChange" : "other";
    const show = (v: unknown) => (v === undefined || v === "" ? "空" : key === "status" ? companyStatusLabel[v as keyof typeof companyStatusLabel] : String(v));
    this.editWithHistory(`修改${label}`, c.id, kind, (old === undefined || old === "" ? `${label}填写为“${show(value)}”` : `${label}由“${show(old)}”改为“${show(value)}”`), (d) => {
      const x = d.companies.find((y) => y.id === c.id);
      if (!x) return;
      if (key === "name" && old) x.formerNames = [...x.formerNames, old as string];
      (x as any)[key] = value;
    }, { correction: true });
  }

  addShareholderInline(companyID: string, holder: { kind: "existing"; ref: NodeRef } | { kind: "newPerson"; name: string } | { kind: "newCompany"; name: string; jurisdiction: string }, percent: number) {
    let r: NodeRef | null = holder.kind === "existing" ? holder.ref : null;
    const created: { person?: Person; company?: Company } = {};
    if (holder.kind === "newPerson") { created.person = newPerson(holder.name.trim()); r = ref("person", created.person.id); }
    if (holder.kind === "newCompany") { created.company = this.newCompanyDraft(holder.name.trim(), holder.jurisdiction); r = ref("company", created.company.id); }
    const h: Holding = { id: uuid(), holder: r!, companyID, percent, shares: "", shareClass: "", isNominee: false, from: this.today };
    try {
      validateHoldings([...this.data.holdings, h], new Set([...this.data.companies.map((c) => c.id), ...(created.company ? [created.company.id] : [])]),
        new Set([...this.data.people.map((p) => p.id), ...(created.person ? [created.person.id] : [])]), new Set([companyID]));
    } catch (e) { this.setError(`无法添加股东：${(e instanceof Error ? e.message : String(e))}`); return; }
    const name = created.person?.name ?? created.company?.name ?? this.nameOf(r!);
    this.editWithHistory("添加股东", companyID, "shareholderChange", `新增股东 ${name} ${percentLabel(percent)}`, (d) => {
      if (created.person) d.people.push(created.person as any);
      if (created.company) d.companies.push(created.company as any);
      d.holdings.push(h as any);
      this.tidyGroups(d);
    });
  }

  endHolding(h: Holding) {
    this.editWithHistory("移除股东", h.companyID, "shareholderChange", `${this.nameOf(h.holder)} 不再持股（原 ${percentLabel(h.percent)}）`, (d) => {
      const x = d.holdings.find((y) => y.id === h.id);
      if (!x) return;
      if (x.from && x.from >= this.today) d.holdings = d.holdings.filter((y) => y.id !== h.id); else x.to = this.today;
      this.tidyGroups(d);
    });
  }

  /**
   * 5.5.5：修改持股比例。mode = "change" 是实际股权变更：原记录截止到生效日，从生效日起新建一段，历史结构保持原样；
   * mode = "correct" 是更正录入错误：直接改原记录。可一次改多位股东（成组调整）。
   */
  applyHoldingChanges(companyID: string, changes: { h: Holding; percent: number }[], mode: "change" | "correct", effective?: Day): boolean {
    const list = changes.filter((x) => x.percent !== x.h.percent);
    if (!list.length) return true;
    if (list.some((x) => !(x.percent > 0 && x.percent <= 100))) { this.setError("持股比例应在 0 到 100 之间。"); return false; }
    const on = effective ?? this.today;
    if (mode === "change" && list.some((x) => x.h.from && on <= x.h.from)) { this.setError(`生效日要晚于原持股的起始日期。如果是录错了，请选“更正录入错误”。`); return false; }
    const summary = list.map((x) => `${this.nameOf(x.h.holder)} ${percentLabel(x.h.percent)} → ${percentLabel(x.percent)}`).join("；");
    this.editWithHistory(mode === "change" ? "股权变更" : "更正持股比例", companyID, "shareholderChange", mode === "change" ? `股权变更：${summary}` : `更正录入：${summary}`, (d) => {
      for (const { h, percent } of list) {
        const x = d.holdings.find((y) => y.id === h.id);
        if (!x) continue;
        if (mode === "correct") { x.percent = percent; continue; }
        x.to = on;
        d.holdings.push({ ...structuredClone(h), id: uuid(), percent, from: on, to: h.to, verified: false, evidence: undefined, recordedOn: this.today } as any);
      }
    }, mode === "change" ? { effectiveOn: on } : { backfill: true });
    return true;
  }

  setHoldingPercent(h: Holding, percent: number) {
    if (percent === h.percent || !(percent > 0 && percent <= 100)) return;
    this.editWithHistory("修改持股比例", h.companyID, "shareholderChange", `${this.nameOf(h.holder)} 持股由 ${percentLabel(h.percent)} 改为 ${percentLabel(percent)}`, (d) => {
      const x = d.holdings.find((y) => y.id === h.id);
      if (x) x.percent = percent;
    });
  }

  addOfficer(companyID: string, name: string, title: string) {
    const n = name.trim();
    if (!n) return;
    const existing = this.data.people.find((p) => p.name === n || p.aliases.includes(n));
    const person = existing ?? newPerson(n);
    this.editWithHistory("添加董事或高管", companyID, "directorChange", `${n} 就任${title}`, (d) => {
      if (!existing) d.people.push(person as any);
      d.appointments.push({ id: uuid(), personID: person.id, companyID, title, from: this.today, recordedOn: this.today, verified: false } as any);
    });
  }

  /** 5.6：就地更正任职（写法、职务、日期），不记为变更、不生成申报。 */
  editAppointment(a: Appointment, patch: Partial<Pick<Appointment, "title" | "roleID" | "from" | "to">>) {
    const keys = Object.keys(patch) as (keyof typeof patch)[];
    if (!keys.some((k) => (a as any)[k] !== patch[k])) return;
    this.commit((d) => { const x = d.appointments.find((y) => y.id === a.id); if (x) Object.assign(x, patch); }, { label: "更正任职", toast: "已更新任职。" });
  }

  endAppointment(a: Appointment) {
    this.editWithHistory("移除董事或高管", a.companyID, "directorChange", `${this.person(a.personID)?.name ?? ""} 卸任${a.title}`, (d) => {
      const x = d.appointments.find((y) => y.id === a.id);
      if (!x) return;
      if (x.from && x.from >= this.today) d.appointments = d.appointments.filter((y) => y.id !== a.id); else x.to = this.today;
    });
  }

  /** 补生效日期：变更记录与对应的持股、任职一起改。 */
  setChangeDate(changeID: string, day: Day) {
    const c = this.data.changes.find((x) => x.id === changeID);
    if (!c || c.effectiveOn === day) return;
    const old = c.effectiveOn;
    this.commit((d) => {
      const x = d.changes.find((y) => y.id === changeID);
      if (x) x.effectiveOn = day;
      if (!c.companyID) return;
      // beta.10：只改这笔变更实际关联的记录。旧数据没有关联时，只按变更类型找同一天录入的记录。
      const hIDs = c.links ? new Set(c.links.holdings) : null, aIDs = c.links ? new Set(c.links.appointments) : null;
      const legacyH = !c.links && c.kind === "shareholderChange" && c.recordedOn === old;
      const legacyA = !c.links && c.kind === "directorChange" && c.recordedOn === old;
      for (const h of d.holdings) if (h.companyID === c.companyID && (hIDs ? hIDs.has(h.id) : legacyH)) { if (h.from === old) h.from = day; if (h.to === old) h.to = day; }
      for (const a of d.appointments) if (a.companyID === c.companyID && (aIDs ? aIDs.has(a.id) : legacyA)) { if (a.from === old) a.from = day; if (a.to === old) a.to = day; }
    }, { label: "修改生效日期" });
  }

  // MARK: 4.4 可信台账：带出处的录入、核实、依据

  /** 默认的录入性质：生效日期早于 30 天或未知 → 补录。 */
  defaultBackfill = (effectiveOn?: Day) => !effectiveOn || D.daysBetween(effectiveOn, this.today) > 30;

  /** 新建公司（内联或表单）：法域必须明确给出；可指定实体类型和品牌（空 = 不分组）。 */
  private draftCompany(n: NewEntity): Company {
    const c = this.newCompanyDraft(n.name.trim(), n.jurisdiction);
    if (n.entityForm !== undefined) c.entityForm = n.entityForm;
    return c;
  }
  private placeInGroup(d: Draft<Data>, companyID: string, groupID?: string) {
    if (!groupID) return;
    const g = d.groups.find((x) => x.id === groupID);
    if (g && !g.extraCompanyIDs.includes(companyID)) g.extraCompanyIDs.push(companyID);
  }

  /** 录入一条股权（新发生的变更或补录）。返回是否成功。 */
  recordHolding(a: HoldingEntry): boolean {
    let r: NodeRef | null = a.holder.kind === "existing" ? a.holder.ref : null;
    const created: { person?: Person; company?: Company } = {};
    if (a.holder.kind === "newPerson") { created.person = newPerson(a.holder.name.trim()); r = ref("person", created.person.id); }
    if (a.holder.kind === "newCompany") { created.company = this.draftCompany(a.holder.entity); r = ref("company", created.company.id); }
    const verified = !!a.evidence && a.verified;
    const h: Holding = { id: uuid(), holder: r!, companyID: a.companyID, percent: a.percent, shares: "", shareClass: "", isNominee: !!a.isNominee,
      from: a.effectiveOn, asOf: a.asOf, recordedOn: this.today, verified, ...(a.evidence ? { evidence: a.evidence } : {}), ...(a.roleID ? { roleID: a.roleID } : {}) };
    try {
      validateHoldings([...this.data.holdings, h], new Set([...this.data.companies.map((c) => c.id), ...(created.company ? [created.company.id] : [])]),
        new Set([...this.data.people.map((p) => p.id), ...(created.person ? [created.person.id] : [])]), new Set([a.companyID]));
    } catch (e) { this.setError(`无法添加股东：${(e instanceof Error ? e.message : String(e))}`); return false; }
    const name = created.person?.name ?? created.company?.name ?? this.nameOf(r!);
    const role = roleByID(a.roleID);
    this.editWithHistory("添加股东", a.companyID, "shareholderChange", `${a.backfill ? "补录" : "新增"}${role ? role.name : "股东"} ${name} ${percentLabel(a.percent)}`, (d) => {
      if (created.person) d.people.push(created.person as any);
      if (created.company) { d.companies.push(created.company as any); if (a.holder.kind === "newCompany") this.placeInGroup(d, created.company.id, a.holder.entity.groupID); }
      d.holdings.push(h as any);
      this.tidyGroups(d);
    }, { backfill: a.backfill, effectiveOn: a.effectiveOn, effectiveUnknown: !a.effectiveOn, asOf: a.asOf, evidence: a.evidence });
    return true;
  }

  /** 录入一条任职（新发生的变更或补录）。 */
  recordAppointment(a: AppointmentEntry): boolean {
    const n = a.personName.trim();
    if (!n) return false;
    const existing = a.personID ? this.person(a.personID) : this.data.people.find((p) => p.name === n || p.aliases.includes(n));
    const person = existing ?? newPerson(n);
    const role = roleByID(a.roleID);
    const title = a.title.trim() || role?.name || "董事";
    const appt: Appointment = { id: uuid(), personID: person.id, companyID: a.companyID, title, from: a.effectiveOn, asOf: a.asOf, recordedOn: this.today,
      verified: !!a.evidence && a.verified, ...(a.evidence ? { evidence: a.evidence } : {}), ...(a.roleID ? { roleID: a.roleID } : {}) };
    this.editWithHistory("添加董事或高管", a.companyID, "directorChange", `${a.backfill ? "补录" : ""}${person.name} ${a.backfill ? "任" : "就任"}${title}`, (d) => {
      if (!existing) d.people.push(person as any);
      d.appointments.push(appt as any);
    }, { backfill: a.backfill, effectiveOn: a.effectiveOn, effectiveUnknown: !a.effectiveOn, asOf: a.asOf, evidence: a.evidence });
    return true;
  }

  /** 改一条股权或任职的出处：核实状态、依据、资料截至日期、生效日期、角色。可撤销，不进变更历史。 */
  setProvenance(kind: "holding" | "appointment", id: string, patch: Partial<Provenance> & { from?: Day | null; roleID?: string | null }, label = "修改依据") {
    const list = kind === "holding" ? this.data.holdings : this.data.appointments;
    const cur = list.find((x) => x.id === id);
    if (!cur) return;
    if (patch.verified && !(patch.evidence ?? cur.evidence)) { this.showToast("先关联依据文件。", undefined, "", "failure"); return; }
    this.commit((d) => {
      const x = (kind === "holding" ? d.holdings : d.appointments).find((y) => y.id === id) as any;
      if (!x) return;
      for (const [k, v] of Object.entries(patch)) { if (v === null) delete x[k]; else if (v !== undefined) x[k] = v; }
      if (patch.evidence === null) x.verified = false;
      if (patch.verified !== undefined || patch.evidence !== undefined) delete x.migrated;
      if ((patch as { from?: unknown }).from !== undefined) delete x.fromNeedsReview;
    }, { label, toast: `${label}。` });
  }

  /** 改职务的角色（法域角色表）。职务名跟着变，可撤销。 */
  setAppointmentRole(a: Appointment, roleID: string) {
    const r = roleByID(roleID);
    if (!r || a.roleID === roleID) return;
    this.commit((d) => { const x = d.appointments.find((y) => y.id === a.id); if (x) { x.roleID = roleID; x.title = r.name; } }, { label: "修改职务", toast: `职务改为${r.name}。` });
  }

  /** 缺依据的股权和任职（当前有效的）。 */
  /** rc.11：依据有效 = 关联的文件现在仍在档案里（编号失效、已删除的不算） */
  hasEvidence(p: { evidence?: { documentID: string } }): boolean {
    const id = p.evidence?.documentID;
    return !!id && this.index("documents", this.data.documents).has(id);
  }
  get unverified(): { kind: "holding" | "appointment"; item: Holding | Appointment }[] {
    return this.cached("unverified", [this.data.holdings, this.data.appointments, this.data.documents, this.today], () => [
      ...this.data.holdings.filter((h) => !this.hasEvidence(h) && isActiveOn(h, this.today)).map((item) => ({ kind: "holding" as const, item })),
      ...this.data.appointments.filter((a) => !this.hasEvidence(a) && isActiveOn(a, this.today)).map((item) => ({ kind: "appointment" as const, item })),
    ]);
  }

  /** 公司所属品牌的增减（点标签就地改）。 */
  toggleCompanyGroup(companyID: string, groupID: string | null) {
    const name = this.company(companyID)?.name ?? "";
    if (groupID === null) {
      const gs = this.groupsContaining(companyID);
      if (!gs.length) return;
      const u = this.undoable("移出所有品牌", () => { for (const g of gs) this.moveOut(companyID, g.id); });
      this.showToast(`${name} 现在不属于任何品牌。`, u ? () => this.undoID(u) : undefined);
      return;
    }
    const g = this.group(groupID);
    if (!g) return;
    const inside = this.companyIDsIn(g).has(companyID);
    let msg = "";
    const u = this.undoable(inside ? "移出品牌" : "加入品牌", () => { if (inside) msg = this.moveOut(companyID, groupID); else { this.addToGroup(companyID, groupID); msg = `已加入${latinPad(g.name)}`; } });
    this.showToast(msg + "。", u ? () => this.undoID(u) : undefined);
  }

  /** 按名称后缀建议法域（只做建议，不自动填）。 */
  suggestJurisdiction(name: string): { code: string; why: string } | null {
    const n = name.trim();
    const rules: [RegExp, string, string][] = [
      [/(株式会社|合同会社|有限会社)/, "JP", "名称含“株式会社/合同会社”"],
      [/(股份有限公司|有限公司)$/, "", ""],
      [/Pte\.? ?Ltd\.?$/i, "SG", "名称以“Pte. Ltd.”结尾"],
      [/\(USVI\)|USVI/i, "VI", "名称含“USVI”"],
      [/\(BVI\)|BVI/i, "VG", "名称含“BVI”"],
      [/(유한회사|주식회사)|Korea/i, "KR", "名称含韩国公司形式"],
      [/(香港)/, "HK", "名称含“香港”"],
      [/(台灣|台湾)/, "TW", "名称含“台湾”"],
    ];
    for (const [re, code, why] of rules) {
      if (!re.test(n)) continue;
      if (code) return { code, why };
      if (/香港/.test(n)) return { code: "HK", why: "名称含“香港”和“有限公司”" };
      if (/(台灣|台湾|股份有限公司)/.test(n)) return { code: "TW", why: "名称是台湾公司形式" };
      return { code: "HK", why: "名称以“有限公司”结尾，常见于香港" };
    }
    return null;
  }

  /** 这家中介经手的未完成事项（到期详情“这家中介手上还有”）。 */
  openForParty = (partyID?: string) => (partyID ? this.openObligations.filter((o) => this.responsibleParty(o)?.id === partyID) : []);

  // MARK: Charter 4 到期：确认或修改日期

  confirmDue(o: Obligation, day?: Day) {
    const undo = this.editFilingRecords([o], r => {
      if (day) r.overrideDue = day === o.originalDue ? undefined : day;
      r.dateConfirmed = true;
    });
    this.showToast(day && day !== o.due ? `已改为 ${D.long(day)}，并标为已确认。` : "日期已确认。", undo);
  }

  createPerson(name: string): Person {
    const p = newPerson(name);
    this.commit((d) => { d.people.push(p as any); });
    return p;
  }

  addHolding(args: { holder: NodeRef; companyID: string; percent: number; nominee: boolean; beneficialOwner?: NodeRef; from?: Day }): boolean {
    const h: Holding = {
      id: uuid(), holder: args.holder, companyID: args.companyID, percent: args.percent, shares: "", shareClass: "",
      isNominee: args.nominee, beneficialOwner: args.nominee ? args.beneficialOwner : undefined, from: args.from,
    };
    try {
      validateHoldings([...this.data.holdings, h], new Set(this.data.companies.map((c) => c.id)), new Set(this.data.people.map((p) => p.id)), new Set([args.companyID]));
    } catch (e) {
      this.setError(`无法添加持股：${(e instanceof Error ? e.message : String(e))}`);
      return false;
    }
    this.commit((d) => { d.holdings.push(h as any); this.tidyGroups(d); });
    return true;
  }

  // MARK: 股东核对

  shareholderCheckApplies = (c: Company) => !(c.status === "dissolved" || c.status === "redomiciled" || c.status === "forming");

  shareholderStatus(companyID: string, day?: Day): ShareholderStatus {
    const dd = day ?? this.today;
    const hs = this.data.holdings.filter((h) => h.companyID === companyID && isActiveOn(h, dd));
    if (!hs.length) return { kind: "missing" };
    const total = hs.reduce((a, h) => a + h.percent, 0);
    if (total < 99.5) return { kind: "partial", total };
    // 5.4.2：每条原因同时给一个短标签，列表里直接显示，不只放在悬停提示里
    const reasons: string[] = [], short: string[] = [];
    if (total > 100.5) { reasons.push(`股东合计 ${percentLabel(total)}，超过 100%`); short.push("合计超 100%"); }
    const nominees = hs.filter((h) => h.isNominee && !h.beneficialOwner);
    if (nominees.length) { reasons.push(nominees.map((h) => `${this.nameOf(h.holder)} 代持未填实际受益人`).join("；")); short.push("代持未填受益人"); }
    const undated = hs.filter((h) => !h.from);
    if (undated.length) { reasons.push(`${undated.length} 条持股缺生效日期`); short.push("缺生效日期"); }
    return reasons.length ? { kind: "pending", reasons, short } : { kind: "complete" };
  }

  incompleteShareholderCount(scope: Set<string> | null) {
    return this.data.companies.filter((c) => {
      if (scope && !scope.has(c.id)) return false;
      if (!this.shareholderCheckApplies(c)) return false;
      // 5.4.2：与股权结构“核对股东”同一口径：不完整（缺股东、合计不足、信息待补）都算
      return this.shareholderStatus(c.id).kind !== "complete";
    }).length;
  }

  upwardScope(companyID: string, day?: Day): Set<string> {
    const dd = day ?? this.today;
    const active = this.data.holdings.filter((h) => isActiveOn(h, dd));
    const seen = new Set([companyID]);
    const queue = [companyID];
    while (queue.length) {
      const id = queue.pop()!;
      for (const h of active) {
        if (h.companyID !== id) continue;
        for (const n of [h.holder, ...(h.isNominee && h.beneficialOwner ? [h.beneficialOwner] : [])]) {
          if (n.kind === "company" && !seen.has(n.id)) { seen.add(n.id); queue.push(n.id); }
        }
      }
    }
    return seen;
  }

  /** 品牌视图的范围：品牌内的公司，加上它们上面的共用控股公司。 */
  brandScope(groupID: string | null, day?: Day): Set<string> | null {
    const base = this.companyIDsForFilter(groupID, day);
    if (!base || !groupID || !this.group(groupID)) return base;
    const out = new Set(base);
    for (const id of base) for (const up of this.upwardScope(id, day)) out.add(up);
    return out;
  }

  // MARK: 人员

  static nameKey(s: string): string {
    const words = s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length > 1 && words.every((w) => /^[\x00-\x7f]+$/.test(w))) return [...words].sort().join("");
    return words.join("");
  }
  personLabel = (p: Person) => (p.aliases.length ? `${p.name}（又名 ${p.aliases.slice(0, 2).join("、")}）` : p.name);
  personLabelOf = (id: string) => { const p = this.person(id); return p ? this.personLabel(p) : "未知"; };
  possibleDuplicates(name: string, excluding?: string): Person[] {
    const key = Store.nameKey(name);
    if ([...key].length < 2) return [];
    return this.data.people.filter((p) => p.id !== excluding && [p.name, ...p.aliases].some((n) => Store.nameKey(n) === key));
  }

  referenceCount(id: string) {
    const r = ref("person", id);
    const d = this.data;
    return d.appointments.filter((a) => a.personID === id).length
      + d.holdings.filter((h) => sameRef(h.holder, r) || sameRef(h.beneficialOwner, r)).length
      + d.documents.filter((x) => sameRef(x.owner, r)).length
      + d.groups.filter((g) => g.tops.some((t) => sameRef(t, r))).length;
  }

  deletionBlockers(id: string): string[] {
    const r = ref("person", id);
    const d = this.data;
    const out: string[] = [];
    for (const g of d.groups) if (g.tops.some((t) => sameRef(t, r))) out.push(`是“${g.name}”的顶层`);
    const mine = d.appointments.filter((a) => a.personID === id);
    const cur = new Set(mine.filter((a) => isActiveOn(a, this.today)).map((a) => a.companyID));
    const past = new Set(mine.map((a) => a.companyID).filter((c) => !cur.has(c)));
    if (cur.size) out.push(`任职 ${cur.size} 家公司`);
    if (past.size) out.push(`曾在 ${past.size} 家公司任职`);
    const held = new Set(d.holdings.filter((h) => sameRef(h.holder, r)).map((h) => h.companyID));
    if (held.size) out.push(`直接持有 ${held.size} 家公司`);
    const bo = d.holdings.filter((h) => sameRef(h.beneficialOwner, r) && !sameRef(h.holder, r)).length;
    if (bo) out.push(`是 ${bo} 笔代持的实际受益人`);
    const docs = d.documents.filter((x) => sameRef(x.owner, r)).length;
    if (docs) out.push(`是 ${docs} 份文件的归属人`);
    return out;
  }

  mergeEffects(id: string): string[] {
    const r = ref("person", id);
    const d = this.data;
    const out: string[] = [];
    const roles = d.appointments.filter((a) => a.personID === id).length;
    if (roles) out.push(`${roles} 条任职记录`);
    const held = d.holdings.filter((h) => sameRef(h.holder, r)).length;
    if (held) out.push(`${held} 条持股记录`);
    const bo = d.holdings.filter((h) => sameRef(h.beneficialOwner, r) && !sameRef(h.holder, r)).length;
    if (bo) out.push(`${bo} 笔代持的实际受益人`);
    const docs = d.documents.filter((x) => sameRef(x.owner, r)).length;
    if (docs) out.push(`${docs} 份文件`);
    for (const g of d.groups) if (g.tops.some((t) => sameRef(t, r))) out.push(`“${g.name}”的顶层`);
    return out;
  }

  anchorCompanyName(id: string): string | undefined {
    const r = ref("person", id);
    const roles = this.data.appointments.filter((a) => a.personID === id && isActiveOn(a, this.today)).map((a) => this.nameOf(ref("company", a.companyID))).sort();
    if (roles.length) return roles[0];
    return this.data.holdings.filter((h) => sameRef(h.holder, r) && isActiveOn(h, this.today)).map((h) => this.nameOf(ref("company", h.companyID))).sort()[0];
  }

  personHint(id: string): string {
    const r = ref("person", id);
    const roles = new Set(this.data.appointments.filter((a) => a.personID === id && isActiveOn(a, this.today)).map((a) => a.companyID)).size;
    const held = new Set(this.data.holdings.filter((h) => sameRef(h.holder, r) && isActiveOn(h, this.today)).map((h) => h.companyID)).size;
    const parts = [roles ? `任职 ${roles} 家` : null, held ? `持股 ${held} 家` : null].filter(Boolean);
    return parts.length ? parts.join("，") : "未关联";
  }

  deletePerson(id: string) {
    if (this.referenceCount(id) !== 0) return;
    const name = this.person(id)?.name ?? "";
    this.performUndoable("删除人员", name ? `已删除“${name}”。` : "已删除。", (d) => { d.people = d.people.filter((p) => p.id !== id); });
  }

  mergePerson(from: string, into: string) {
    const src = this.person(from);
    if (from === into || !src || !this.person(into)) return;
    const a = ref("person", from), b = ref("person", into);
    this.commit((d) => {
      for (const x of d.appointments) if (x.personID === from) x.personID = into;
      for (const h of d.holdings) {
        if (sameRef(h.holder, a)) h.holder = b;
        if (sameRef(h.beneficialOwner, a)) h.beneficialOwner = b;
      }
      for (const x of d.documents) if (sameRef(x.owner, a)) x.owner = b;
      for (const g of d.groups) {
        const tops: NodeRef[] = [];
        for (const t of g.tops.map((t) => (sameRef(t, a) ? b : t))) if (!tops.some((x) => sameRef(x, t))) tops.push(t);
        g.tops = tops;
      }
      const target = d.people.find((p) => p.id === into)!;
      for (const n of [src.name, ...src.aliases]) if (n !== target.name && !target.aliases.includes(n)) target.aliases.push(n);
      d.people = d.people.filter((p) => p.id !== from);
    }, { label: "合并人员" });
    this.showToast(`已合并到 ${this.person(into)?.name ?? ""}。`);
  }

  // MARK: 实体类型与角色

  static roleSuggestions(entityForm: string): string[] {
    const f = entityForm.toLowerCase();
    if (f.includes("llc") || f.includes("limited liability company") || f.includes("有限责任公司（美")) return ["经理", "管理成员", "成员", "授权签字人"];
    if (f.includes("partnership") || f.includes("合伙") || f.includes(" lp") || f.endsWith("lp")) return ["普通合伙人", "有限合伙人", "授权签字人"];
    if (f.includes("株式会社") || f.includes("kabushiki") || f.includes("k.k")) return ["代表取締役", "取締役", "監査役"];
    if (f.includes("合同会社") || f.includes("godo")) return ["代表社員", "業務執行社員", "社員"];
    if (f.includes("foundation") || f.includes("基金会")) return ["理事", "监事", "受益人代表"];
    if (f.includes("trust") || f.includes("信托")) return ["受托人", "保护人"];
    if (f.includes("有限公司") && !f.includes("股份") && (f.includes("中国") || f.includes("内地"))) return ["执行董事", "董事", "经理", "监事", "法定代表人"];
    return ["董事", "公司秘书", "授权签字人"];
  }
  roleSuggestions = (companyID: string) => Store.roleSuggestions(this.company(companyID)?.entityForm ?? "");
  officerNoun(companyID: string) {
    switch (this.roleSuggestions(companyID)[0]) {
      case "经理": return "经理或成员";
      case "普通合伙人": return "合伙人";
      case "代表取締役": return "取締役";
      default: return "董事";
    }
  }

  // MARK: 摘要

  officers(companyID: string, day?: Day) {
    const dd = day ?? this.today;
    return this.data.appointments.filter((a) => a.companyID === companyID && isActiveOn(a, dd))
      .sort((a, b) => a.title.localeCompare(b.title) || this.nameOf(ref("person", a.personID)).localeCompare(this.nameOf(ref("person", b.personID))));
  }
  directShareholders(companyID: string, day?: Day) {
    const dd = day ?? this.today;
    return this.data.holdings.filter((h) => h.companyID === companyID && isActiveOn(h, dd)).sort((a, b) => b.percent - a.percent);
  }
  breakdownOf = (companyID: string, day?: Day): OwnershipBreakdown => breakdown(companyID, this.data.holdings, day ?? this.today);

  chainsFromTops(companyID: string, day?: Day): { group: CorporateGroup; chain: Chain }[] {
    const out: { group: CorporateGroup; chain: Chain }[] = [];
    for (const g of this.groupsContaining(companyID)) for (const t of g.tops) {
      if (sameRef(t, ref("company", companyID))) continue;
      for (const c of chainPaths(t, companyID, this.data.holdings, day ?? this.today)) out.push({ group: g, chain: c });
    }
    return out;
  }

  holdingText(h: Holding) {
    let t = this.nameOf(h.holder);
    if (h.isNominee) t += `（代${h.beneficialOwner ? this.nameOf(h.beneficialOwner) : "他人"}持有）`;
    return `${t} ${percentLabel(h.percent)}`;
  }

  chainText(c: Chain) {
    const parts = [this.nameOf(c.from)];
    for (const s of c.steps) {
      const target = this.nameOf(ref("company", s.holding.companyID));
      parts.push(s.asBeneficial ? `${target}（经${this.nameOf(s.holding.holder)}代持 ${percentLabel(s.holding.percent)}）` : `${target}（${percentLabel(s.holding.percent)}）`);
    }
    return parts.join(" → ") + (c.steps.length > 1 ? ` ＝ ${percentLabel(c.percent)}` : "");
  }

  breakdownLines(b: OwnershipBreakdown): string[] {
    const lines = b.owners.map((o) => {
      let t = `${this.nameOf(o.owner)} ${percentLabel(o.percent)}`;
      if (o.viaNominee) t += "（含代持）";
      if (o.isTopCompany) t += "（其上层股东未录入）";
      return t;
    });
    if (b.unknown > 0.005) {
      const where = [
        ...b.gaps.map((g) => `${this.nameOf(ref("company", g.companyID))} 有 ${percentLabel(g.missing)} 股东未录入`),
        ...b.unresolvedNominees.map((h) => `${this.nameOf(h.holder)} 代持的实际受益人尚未确认`),
        ...b.cyclicCompanyIDs.map((id) => `${this.nameOf(ref("company", id))} 存在循环持股，需单独核算`),
      ];
      lines.push(`未识别 ${percentLabel(b.unknown)}：${where.join("；")}`);
    }
    return lines;
  }

  companySummary(c: Company, day?: Day): string {
    const dd = day ?? this.today;
    const lines: string[] = [];
    lines.push(`公司名称：${c.name}` + (c.formerNames.length ? `（曾用名：${c.formerNames.join("、")}）` : ""));
    lines.push(`注册地：${this.jurisdictionName(c.jurisdiction)}` + (c.entityForm ? `，${c.entityForm}` : ""));
    lines.push(`注册编号：${c.registrationNumber || "未填写"}`);
    lines.push(`成立日期：${c.incorporationDate ?? "未填写"}`);
    lines.push(`注册地址：${c.registeredAddress || "未填写"}`);
    if (c.status !== "active") lines.push(`状态：${companyStatusLabel[c.status]}`);
    const off = this.officers(c.id, dd);
    lines.push("任职人员：" + (off.length ? off.map((a) => `${this.nameOf(ref("person", a.personID))}（${a.title}）`).join("、") : "未录入"));
    const sh = this.directShareholders(c.id, dd);
    lines.push("直接股东：" + (sh.length ? sh.map((h) => this.holdingText(h)).join("；") : "未录入"));
    const b = this.breakdownOf(c.id, dd);
    if (b.owners.length || b.unknown > 0.005) lines.push("间接持有（穿透计算）：" + this.breakdownLines(b).join("；"));
    const gs = this.groupsContaining(c.id);
    if (gs.length) lines.push(`所属品牌：${gs.map((g) => g.name).join("、")}`);
    for (const item of this.chainsFromTops(c.id, dd).slice(0, 4)) lines.push(`持股链条（${item.group.name}）：${this.chainText(item.chain)}`);
    lines.push(`（以上信息截至 ${D.long(dd)}，摘自 Charter 档案）`);
    return lines.join("\n");
  }

  personSummary(p: Person): string {
    const r = ref("person", p.id);
    const cn = (id: string) => this.nameOf(ref("company", id));
    const range = (f?: Day, t?: Day) => (f && t ? `${f} 至 ${t}` : f ? `${f} 起` : t ? `至 ${t}` : null);
    const d = this.data;
    const sections: [string, string[]][] = [];
    const roles = d.appointments.filter((a) => a.personID === p.id && isActiveOn(a, this.today));
    const byCompany = new Map<string, Appointment[]>();
    for (const a of roles) byCompany.set(a.companyID, [...(byCompany.get(a.companyID) ?? []), a]);
    sections.push(["现任职务", [...byCompany.keys()].sort((a, b) => cn(a).localeCompare(cn(b))).map((cid) => {
      const rs = byCompany.get(cid)!;
      const titles: string[] = [];
      for (const x of rs) if (!titles.includes(x.title)) titles.push(x.title);
      const froms = rs.map((x) => x.from).filter((x): x is Day => !!x).sort();
      return `${cn(cid)} — ${titles.join("、")}${froms.length ? `（${froms[0]} 起）` : ""}`;
    })]);
    const direct = d.holdings.filter((h) => sameRef(h.holder, r) && isActiveOn(h, this.today)).sort((a, b) => b.percent - a.percent);
    sections.push(["直接持股", direct.map((h) => `${cn(h.companyID)} ${percentLabel(h.percent)}` + (h.isNominee ? `（名义股东，代${h.beneficialOwner ? this.nameOf(h.beneficialOwner) : "他人"}持有）` : ""))]);
    const held = d.holdings.filter((h) => h.isNominee && sameRef(h.beneficialOwner, r) && isActiveOn(h, this.today));
    sections.push(["间接持有", portfolio(r, d.companies, d.holdings, this.today).map((item) => {
      let t = `${item.company.name} ${percentLabel(item.percent)}`;
      if (item.viaNominee) {
        const here = held.filter((h) => h.companyID === item.company.id);
        t += here.length ? "（含" + here.map((h) => `${this.nameOf(h.holder)}代持 ${percentLabel(h.percent)}`).join("、") + "）" : "（含代持）";
      }
      return t;
    })]);
    sections.push(["由他人代持", held.map((h) => `${cn(h.companyID)} ${percentLabel(h.percent)}（由${this.nameOf(h.holder)}代持）`)]);
    const past = d.appointments.filter((a) => a.personID === p.id && !isActiveOn(a, this.today))
      .sort((a, b) => ((b.to ?? b.from ?? this.today) > (a.to ?? a.from ?? this.today) ? 1 : -1));
    sections.push(["曾任职务", past.map((a) => { const pr = range(a.from, a.to); return `${cn(a.companyID)} — ${a.title}${pr ? `（${pr}）` : ""}`; })]);
    const lines = [p.name];
    for (const [title, items] of sections) if (items.length) { lines.push("", `【${title}】`, ...items.map((x) => `· ${x}`)); }
    return lines.join("\n");
  }

  // MARK: 变更

  affectedCategories(kind: ChangeKind): string[] {
    switch (kind) {
      case "directorChange": return ["在职证明", "董事名册"];
      case "shareholderChange": return ["股东名册", "受益所有人登记"];
      case "addressChange": return ["存续证明", "在职证明", "在任情况证明", "商业登记"];
      case "nameChange": return ["存续证明", "在职证明", "商业登记"];
      default: return [];
    }
  }
  affectedDocuments(kind: ChangeKind, companyID: string) {
    const cats = this.affectedCategories(kind);
    return this.ownedDocuments(ref("company", companyID)).filter((d) => { const t = this.docType(d.typeID); return !!t && cats.includes(t.category); });
  }
  eventRules(kind: ChangeKind, company: Company, effective: Day): [RuleTemplate, Day][] {
    return eventDeadlines(kind, company, effective, this.data.library.rules);
  }
  unsyncedChanges(companyID: string) {
    const d = this.data;
    return d.changes.filter((ch) => {
      if (ch.companyID !== companyID) return false;
      if (ch.kind === "directorChange") return !d.appointments.some((a) => a.companyID === companyID && (a.from === ch.effectiveOn || a.to === ch.effectiveOn));
      if (ch.kind === "shareholderChange") return !d.holdings.some((h) => h.companyID === companyID && (h.from === ch.effectiveOn || h.to === ch.effectiveOn));
      return false;
    });
  }

  // MARK: 补发请求

  get openRequests(): DocumentRequest[] {
    return this.data.requests.filter((r) => r.status === "open").sort((a, b) => (a.followUpOn < b.followUpOn ? -1 : a.followUpOn > b.followUpOn ? 1 : 0));
  }
  openRequestsFor = (owner: NodeRef) => this.openRequests.filter((r) => sameRef(r.owner, owner));
  openRequestsForParty = (partyID: string) => this.openRequests.filter((r) => r.partyID === partyID);
  openRequest = (owner: NodeRef, typeID: string) => this.openRequests.find((r) => sameRef(r.owner, owner) && pendingTypeIDs(r).includes(typeID));
  followUpDays(partyID?: string) { const d = this.party(partyID)?.followUpDays ?? defaultFollowUpDays; return d > 0 ? d : defaultFollowUpDays; }
  defaultRequestParty(owner: NodeRef): Party | undefined {
    if (owner.kind === "company") return this.party(this.company(owner.id)?.defaultPartyID);
    const cid = this.data.appointments.find((a) => a.personID === owner.id && !a.to)?.companyID;
    return this.party(this.company(cid)?.defaultPartyID);
  }
  daysWaiting = (r: DocumentRequest) => Math.max(0, D.daysBetween(D.dayOfStamp(r.createdAt), this.today));
  isFollowUpDue = (r: DocumentRequest) => r.status === "open" && r.followUpOn <= this.today;
  typeNames = (ids: string[]) => ids.map((id) => this.docType(id)?.name ?? "文件").join("、");

  ownerPhrase(owner: NodeRef) {
    const n = this.nameOf(owner);
    const last = n[n.length - 1];
    return last && /[A-Za-z0-9.)]/.test(last) ? n + " " : n;
  }
  private greeting(partyID?: string) {
    const c = this.party(partyID)?.contactName.trim() ?? "";
    return c ? `${c}，您好：` : "您好：";
  }
  gapDescription(owner: NodeRef, typeID: string): { issued?: Day; state: string; hasFile: boolean } {
    const cur = this.data.documents.filter((d) => sameRef(d.owner, owner) && d.typeID === typeID && !d.supersededBy)
      .reduce<Document | undefined>((m, d) => (!m || (d.issueDate ?? d.addedOn) > (m.issueDate ?? m.addedOn) ? d : m), undefined);
    if (!cur) return { state: "目前没有存档", hasFile: false };
    const f = this.freshness(cur);
    const state = f.kind === "expired" ? "已过期" : f.kind === "expiring" ? `将在 ${f.days} 天后到期` : "需要更新";
    return { issued: cur.issueDate, state, hasFile: true };
  }
  reissueText(owner: NodeRef, typeIDs: string[], partyID?: string): string {
    const o = this.ownerPhrase(owner);
    const hello = this.greeting(partyID);
    if (typeIDs.length === 1) {
      const name = this.typeNames(typeIDs);
      const gap = this.gapDescription(owner, typeIDs[0]);
      if (!gap.hasFile) return `${hello}\n\n${o}的${name}目前没有存档，麻烦提供一份，谢谢。`;
      return `${hello}\n\n${o}的${name}${gap.issued ? `（${D.long(gap.issued)}签发）` : ""}${gap.state}，麻烦补发一份新的，谢谢。`;
    }
    const lines = typeIDs.map((id, i) => {
      const gap = this.gapDescription(owner, id);
      return `${i + 1}. ${this.typeNames([id])}：${gap.issued ? `${D.long(gap.issued)}签发，` : ""}${gap.state}`;
    });
    return `${hello}\n\n${o}的以下文件需要补发，麻烦各提供一份新的：\n${lines.join("\n")}\n\n谢谢。`;
  }
  followUpText(r: DocumentRequest): string {
    const sent = D.dayOfStamp(r.createdAt);
    return `${this.greeting(r.partyID)}\n\n${D.display(sent, this.today)}请您补发的${this.ownerPhrase(r.owner)}的${this.typeNames(pendingTypeIDs(r))}还没有收到，想跟您确认一下进度，方便的话请告知预计什么时候可以提供，谢谢。`;
  }

  recordRequest(owner: NodeRef, typeIDs: string[], partyID: string | undefined, message: string, days: number): DocumentRequest | undefined {
    if (!typeIDs.length) return;
    const r: DocumentRequest = {
      id: uuid(), owner, typeIDs, partyID, createdAt: D.nowStamp(), followUpOn: D.addDays(this.today, Math.max(1, days)),
      status: "open", receivedDocumentIDs: [], note: message,
    };
    const covered = new Set(typeIDs);
    this.performUndoable("记录补发请求", `已记录请求，将在 ${D.short(r.followUpOn)}提醒跟进`, (d) => {
      for (const x of d.requests) {
        if (x.status === "open" && sameRef(x.owner, owner) && pendingTypeIDs(x as DocumentRequest).every((t) => covered.has(t))) x.status = "cancelled";
      }
      d.requests.push(r as any);
    });
    return r;
  }
  markNudged(id: string) {
    const r = this.data.requests.find((x) => x.id === id);
    if (!r) return;
    const next = D.addDays(this.today, this.followUpDays(r.partyID));
    this.performUndoable("催办", `已复制催办文字，将在 ${D.short(next)}再次提醒`, (d) => {
      const x = d.requests.find((y) => y.id === id)!;
      x.followUpOn = next; x.nudgedCount = (x.nudgedCount ?? 0) + 1;
    });
  }
  cancelRequest(id: string) {
    this.performUndoable("取消等回件", "已不再等这份补发", (d) => { const x = d.requests.find((y) => y.id === id); if (x) x.status = "cancelled"; });
  }
  reassignRequest(id: string, partyID?: string) {
    this.performUndoable("改中介", `已改由${latinPad(this.party(partyID)?.name ?? "未指定中介")}补发`, (d) => { const x = d.requests.find((y) => y.id === id); if (x) x.partyID = partyID; });
  }
  /** 归档之后：把正在等这些文件的请求标为已收到。在同一个修改里调用。 */
  closeRequests(d: Draft<Data>, archived: Document[]): string {
    if (!archived.length || !d.requests.some((r) => r.status === "open")) return "";
    const phrases: string[] = [];
    for (const doc of archived) {
      const candidates = d.requests.filter((r) => r.status === "open" && sameRef(r.owner, doc.owner) && pendingTypeIDs(r as DocumentRequest).includes(doc.typeID));
      if (!candidates.length) continue;
      const r = candidates.reduce((m, x) => (x.createdAt < m.createdAt ? x : m));
      r.receivedTypeIDs = [...(r.receivedTypeIDs ?? []), doc.typeID];
      r.receivedDocumentIDs.push(doc.id);
      if (!pendingTypeIDs(r as DocumentRequest).length) r.status = "received";
      phrases.push(`${this.party(r.partyID)?.name ?? "中介"} 补发的${latinPadStart(this.docType(doc.typeID)?.name ?? "文件")}`);
    }
    if (!phrases.length) return "";
    if (phrases.length > 2) return `，已收到 ${phrases.length} 份补发的文件`;
    return "，已收到" + phrases.join("和");
  }

  // MARK: 文件归档

  static insertingVersion(doc: Document, docs: Document[], keepBoth = false): Document[] {
    const result = docs.map((d) => ({ ...d }));
    Store.appendVersion(result, doc, keepBoth);
    return result;
  }

  /** 调用方先复制一次文档列表，避免同一批每一行都复制整个档案。 */
  private static appendVersion(result: Document[], doc: Document, keepBoth = false) {
    const n = { ...doc };
    if (keepBoth) { result.push(n); return; }
    const current = result.filter((d) => sameRef(d.owner, n.owner) && d.typeID === n.typeID && !d.supersededBy);
    const newer = n.issueDate ? current.filter((d) => d.issueDate && d.issueDate > n.issueDate!) : [];
    if (newer.length) {
      n.supersededBy = newer.reduce((m, d) => ((d.issueDate ?? d.addedOn) > (m.issueDate ?? m.addedOn) ? d : m)).id;
    } else {
      for (const d of current) d.supersededBy = n.id;
    }
    result.push(n);
  }

  /** 不让排队中的写入和草稿保存跨越归档边界。回滚失败时保留材料，供人工恢复。 */
  private saveArchive(patch: Partial<Pick<Data, "documents" | "companies" | "groups" | "inbox" | "requests">>,
    current: () => boolean, review?: ReviewedImport) {
    const folder = this.folder;
    const writes = Object.entries(patch);
    const refreshDates = async () => {
      // 回滚也会改变文件时间，复核后允许按原预览重试。
      for (const [name] of writes) {
        try { this.lastLoaded[name] = await folder.modificationDate(name); }
        catch { delete this.lastLoaded[name]; }
      }
    };
    return this.enqueueWrite(async () => {
      if (!current()) throw new ImportCommitError("conflict");
      if (review) {
        const dates = await folder.modificationDates();
        const required = ["companies", "people", "groups", "documents", "inbox", "appointments", "requests", "templates", "trash"];
        if (required.some(k => dates[k] !== this.lastLoaded[k]) || !(await folder.matchesLoadedArchive())) {
          throw new ImportCommitError("externalChange");
        }
      }
      const validate = () => {
        if (!current()) throw new ImportCommitError("conflict");
        if (review) {
          let raw;
          try { raw = platform().prefGet(this.pendingImportKey); }
          catch { throw new ImportCommitError("draftSaveFailed"); }
          if (raw !== this.importRaw) throw new ImportCommitError("conflict");
        }
      };
      validate();
      // 旧向导的草稿没有预留文档 ID。先写回标识，重启后才能认出已经落盘的文档。
      if (review && (this.importInMemory || JSON.stringify(this.pendingImport) !== this.importRaw)) {
        if (!this.persistImport(this.pendingImport)) throw new ImportCommitError("draftSaveFailed");
        this.importInMemory = false;
      }
      try {
        await folder.saveCollections(writes, () => {
          validate();
          if (review) {
            // 本机草稿更新失败也要撤回整组 JSON，避免重启后再次提交同一批。
            if (!this.persistImport(review.remaining)) throw new ImportCommitError("draftSaveFailed");
            this.pendingImport = review.remaining;
            // 旧快照若能删掉刚引用的主体、文件类型或任职，归档记录就会失去归属。
            const protectedParts = new Set<Part>(["companies", "people", "library", "appointments"]);
            this.undoStack = this.undoStack.filter(e => !e.parts.some(part => part in patch || protectedParts.has(part)));
            this.redoStack = [];
          }
          this.data = { ...this.data, ...patch };
        });
      } catch (e) {
        if (e instanceof CollectionSaveError && e.rollbackFailures.length) {
          this.requireArchiveRecovery("归档未能完整回滚，已暂停保存。请检查原件、数据文件夹和快照。");
          throw e;
        }
        if (!(e instanceof CollectionSaveError)) throw e;
        await refreshDates();
        throw e.cause instanceof ImportCommitError ? e.cause : e;
      }
      await refreshDates();
    });
  }

  /** 把一批文件复制进数据文件夹并一次写入记录；失败时只删除这次复制的文件。 */
  async archiveBatch(reqs: ArchiveRequest[], newCompanies: Company[] = [], options: ArchiveBatchOptions = {}): Promise<Document[]> {
    if (this.loadFailed || this.isLoading || this.isImporting) throw unavailableError();
    if (!reqs.length) return [];
    const { review } = options;
    const before = this.data, folder = this.folder, session = this.filingSession;
    const current = (deep = true) => this.folder === folder && this.filingSession === session && this.data === before &&
      !this.loadFailed && !this.isLoading && (!review || (!this.unsaved.size && review.current(deep)));
    const created: string[] = [];
    const p = platform();
    let committed = false;
    this.isImporting = true; this.emit();
    try {
      const proposed = newCompanies.length
        ? [...before.companies, ...newCompanies.filter(n => !before.companies.some(c => c.id === n.id))]
        : before.companies;
      const cName = new Map(proposed.map(c => [c.id, c.name]));
      const pName = new Map(before.people.map(x => [x.id, x.name]));
      for (const r of reqs) {
        const t = this.docType(r.typeID);
        const owner = r.owner.kind === "company" ? cName.get(r.owner.id) : pName.get(r.owner.id);
        if (!t || t.owner !== r.owner.kind || !owner) throw invalidTargetError();
      }
      if (review) {
        if (!current()) throw new ImportCommitError("conflict");
        if (!(await folder.matchesLoadedArchive())) throw new ImportCommitError("externalChange");
        if (!current()) throw new ImportCommitError("conflict");
        await this.createSnapshot(`导入 ${reqs.length} 份文件前`);
      }
      const copies: Document[] = [];
      for (const [i, r] of reqs.entries()) {
        if (!current(false)) throw new ImportCommitError("conflict");
        const ownerName = (r.owner.kind === "company" ? cName.get(r.owner.id) : pName.get(r.owner.id))!;
        const path = await folder.archive(r.path, ownerName, r.owner, this.docType(r.typeID)!.name, r.issued);
        created.push(path);
        const checksum = review ? await sha256File(folder.abs(path)) : r.sha256 ?? await sha256File(folder.abs(path)).catch(() => undefined);
        if (review && checksum !== r.sha256) throw new ImportCommitError("sourceChanged");
        copies.push({
          id: review?.documentIDs[i] ?? uuid(), typeID: r.typeID, owner: r.owner, issueDate: r.issued, expiryDate: r.expiry, form: r.form ?? "扫描件",
          filePath: path, originalFileName: r.originalFileName ?? (r.source ?? r.path).split(/[\\/]/).pop() ?? "", needsUpdate: false, addedOn: this.today, notes: r.note ?? "",
          sourcePath: r.source, links: r.links?.length ? r.links : undefined, sha256: checksum,
        });
      }
      if (!current()) throw new ImportCommitError("conflict");
      const documents = before.documents.map(d => ({ ...d }));
      for (const [i, doc] of copies.entries()) Store.appendVersion(documents, doc, reqs[i].keepBoth);
      const remove = new Set(options.removeInboxIDs);
      const patch: Partial<Data> = { documents };
      if (newCompanies.length) patch.companies = proposed;
      if (remove.size) patch.inbox = before.inbox.filter(item => !remove.has(item.id));
      if (review) {
        const related = produce(before, d => {
          if (review.groupID && newCompanies.length) {
            const group = d.groups.find(g => g.id === review.groupID);
            if (!group) throw new ImportCommitError("conflict");
            for (const c of newCompanies) if (!group.extraCompanyIDs.includes(c.id)) group.extraCompanyIDs.push(c.id);
          }
          this.closeRequests(d, copies);
        });
        if (related.groups !== before.groups) patch.groups = related.groups;
        if (related.requests !== before.requests) patch.requests = related.requests;
      }
      await this.saveArchive(patch, current, review);
      committed = true;
      this.afterChange();
      this.onSaved?.();
      const byID = new Map(documents.map(d => [d.id, d]));
      return copies.map(c => byID.get(c.id)!);
    } catch (e) {
      if (!committed && !(e instanceof CollectionSaveError && e.rollbackFailures.length)) {
        for (const path of created) { try { await p.removeFile(folder.abs(path)); } catch { /* 只清理本批的副本 */ } }
      }
      throw e;
    } finally {
      this.isImporting = false; this.emit();
    }
  }

  /** 保存文件详情前校验类型与归属。 */
  async updateDocument(edited: Document) {
    const idx = this.data.documents.findIndex((d) => d.id === edited.id);
    if (idx < 0) throw new Error("这份文件记录已经不存在，请关闭窗口后重新打开。");
    const type = this.docType(edited.typeID);
    if (!type) throw new Error("所选文件类型已经不存在，请选择其他类型。");
    if (edited.owner.kind === "company") {
      const c = this.company(edited.owner.id);
      if (!c && !sameRef(this.data.documents[idx].owner, edited.owner)) throw new Error("所选归属对象已经不存在，请选择其他公司或人员。");
      if (type.owner !== "company") throw new Error("这个文件类型与归属对象不匹配。公司文件只能归属公司，人员文件只能归属人员。");
      if (c && !typeAppliesTo(type, c.jurisdiction)) throw new Error("这个文件类型不适用于所选公司的法域，请选择适用的类型。");
    } else {
      if (!this.person(edited.owner.id)) throw new Error("所选归属对象已经不存在，请选择其他公司或人员。");
      if (type.owner !== "person") throw new Error("这个文件类型与归属对象不匹配。公司文件只能归属公司，人员文件只能归属人员。");
    }
    if (!edited.supersededBy && this.data.documents.some((d) => d.id !== edited.id && !d.supersededBy && sameRef(d.owner, edited.owner) && d.typeID === edited.typeID)) {
      throw new Error("该归属对象已经有一份同类型的现行文件。请打开现有文件并使用“归档新版”。");
    }
    const before = this.data;
    const next = this.data.documents.map((d, i) => (i === idx ? edited : d));
    await this.persistCollections({ documents: next });
    return this.replace({ documents: next }, { label: "修改文件信息", before: { ...this.data, documents: before.documents } });
  }

  reissueParty(d: Document) { return this.defaultRequestParty(d.owner); }

  removeDocuments(ids: Set<string>) {
    if (!ids.size) return;
    const before = this.data.documents.length;
    const { undoID } = this.commit((d) => {
      d.documents = d.documents.filter((x) => !ids.has(x.id));
      for (const x of d.documents) if (x.supersededBy && ids.has(x.supersededBy)) x.supersededBy = undefined;
    }, { label: `移除 ${ids.size} 份文件记录` });
    const removed = before - this.data.documents.length;
    this.showToast(`已从 Charter 移除 ${removed} 份文件的记录，文件夹里的文件仍保留。`, undoID ? () => this.undoID(undoID) : undefined);
  }

  // MARK: 中介

  partyReferences(id: string) {
    const d = this.data;
    const defaultCompanies = d.companies.filter((c) => c.defaultPartyID === id).length;
    const ruleAssignments = d.companies.reduce((a, c) => a + Object.values(c.rulePartyIDs).filter((x) => x === id).length, 0);
    const records = d.records.filter((r) => r.partyID === id).length;
    const lines: string[] = [];
    if (defaultCompanies) lines.push(`${defaultCompanies} 家公司的默认中介将改为未指定`);
    if (ruleAssignments) lines.push(`${ruleAssignments} 条按规则指定的中介将改为跟随公司默认`);
    if (records) lines.push(`${records} 条事项记录将改为未指定中介，交办历史保留`);
    return { isEmpty: !defaultCompanies && !ruleAssignments && !records, lines };
  }

  deleteParty(p: Party) {
    const { undoID } = this.commit((d) => {
      d.parties = d.parties.filter((x) => x.id !== p.id);
      for (const c of d.companies) {
        if (c.defaultPartyID === p.id) c.defaultPartyID = undefined;
        for (const k of Object.keys(c.rulePartyIDs)) if (c.rulePartyIDs[k] === p.id) delete c.rulePartyIDs[k];
      }
      for (const r of d.records) if (r.partyID === p.id) r.partyID = undefined;
      for (const r of d.requests) if (r.partyID === p.id) r.partyID = undefined;
    }, { label: "删除中介" });
    this.showToast(`已删除中介“${p.name}”。`, undoID ? () => this.undoID(undoID) : undefined);
  }

  // MARK: 备份

  /** ZIP 预检可能耗时。只允许原会话进入替换阶段，写盘及回滚期间暂停自动重载和目录切换。 */
  async withBackupRestore(session: string, run: () => Promise<void>) {
    const available = () => this.filingSession === session && !this.isImporting && !this.isLoading && !this.restoringBackup;
    if (!available()) return;
    if (!this.loadFailed && !(await this.ensureSaved("恢复备份"))) return;
    if (!available()) return;
    this.restoringBackup = this.isLoading = true;
    this.emit();
    try { await run(); }
    finally { this.restoringBackup = this.isLoading = false; this.emit(); }
  }

  requireArchiveRecovery(message: string) {
    this.recoveryRequired = this.loadFailed = true;
    this.setError(message);
  }

  /** 同一 Store 的快照排队创建；调用时固定目标文件夹，切换数据根不会串写。 */
  async createSnapshot(reason: string): Promise<DataSnapshot> {
    const folder = this.folder;
    let result: DataSnapshot | undefined;
    const run = this.snapshotQueue.then(async () => { result = await makeSnapshot(folder, reason); });
    this.snapshotQueue = run.then(() => undefined, () => undefined);
    await run;
    return result!;
  }

  async snapshotBeforeChange(reason: string): Promise<DataSnapshot | null> {
    if (this.loadFailed || this.isLoading) return null;
    try {
      await this.flushWrites();
      const snap = await this.createSnapshot(reason);
      this.snapshots = await listSnapshots(this.folder);
      return snap;
    } catch (e) {
      this.setError(`自动备份没有写成：${(e instanceof Error ? e.message : String(e))}。操作仍会继续；可以在设置的“备份与配置”里手动备份。`);
      return null;
    }
  }

  async refreshSnapshots() { this.snapshots = await listSnapshots(this.folder); this.emit(); }

  async backUpNow() {
    if (this.loadFailed || this.isLoading) { this.setError("数据还没有正常载入，暂不能备份。"); return; }
    try {
      await this.flushWrites();
      await this.createSnapshot("手动备份");
      await this.refreshSnapshots();
      this.showToast("已备份当前数据。");
    } catch (e) {
      this.showToast(`备份没有写成：${(e instanceof Error ? e.message : String(e))}`, () => void this.backUpNow(), "重试", "failure");
    }
  }

  async restoreFromSnapshot(s: DataSnapshot) {
    if (this.isImporting) { this.setError("文件正在归档，请完成后再恢复。"); return; }
    if (this.isLoading) return;
    try {
      await this.flushWrites();
      if (!this.loadFailed) await this.createSnapshot(`恢复到 ${snapshotTitle(s.date)} 之前`);
      await restoreSnapshot(s, this.folder);
    } catch (e) {
      this.setError(`恢复失败：${(e instanceof Error ? e.message : String(e))}。当前数据没有被覆盖，或已在“备份与配置”里留有恢复前的快照。`);
      await this.refreshSnapshots();
      return;
    }
    await this.refreshSnapshots();
    await this.load(true);
    this.onDataCleared?.();
    this.showToast(`已恢复到 ${snapshotTitle(s.date)} 的状态。`);
  }

  revealSnapshots = async () => {
    const p = platform();
    await p.mkdirs(this.folder.snapshotsDir);
    await p.reveal(this.snapshots[0]?.folder ?? this.folder.snapshotsDir);
  };

  onDataCleared: (() => void) | null = null;

  get clearSummaryLines(): string[] {
    const d = this.data;
    return [["公司", d.companies.length, "家"], ["品牌", d.groups.length, "个"], ["人员", d.people.length, "人"], ["任职记录", d.appointments.length, "条"],
      ["持股记录", d.holdings.length, "条"], ["文件（记录和已归档的文件本身）", d.documents.length, "份"], ["中介", d.parties.length, "个"],
      ["合规事项和交办记录", d.records.length, "条"], ["变更记录", d.changes.length, "条"], ["文件包导出记录", d.sends.length, "条"]].map(([a, b, c]) => `${a}：${b} ${c}`);
  }

  async clearAllData() {
    if (this.isImporting) { this.setError("文件正在归档，请完成后再清空数据。"); return; }
    if (this.loadFailed || this.isLoading) { this.setError("数据还没有正常载入，暂不能清空。请检查数据文件夹后重新载入。"); return; }
    // 清空前的快照连同归档文件一起保存，恢复这份快照就能完整找回。快照写不成就不清空。
    let snap: DataSnapshot;
    if (!(await this.ensureSaved("清空数据"))) return;
    try { snap = await this.createSnapshot("清空所有数据前"); }
    catch (e) { this.setError(`清空前的备份没有写成，数据没有改动：${(e instanceof Error ? e.message : String(e))}。请确认数据文件夹可写入后重试。`); return; }
    this.undoStack = []; this.redoStack = [];
    const files = this.data.documents.map((d) => this.fileURL(d));
    const rels = this.data.documents.map((d) => d.filePath);
    const empty = { companies: [], people: [], holdings: [], appointments: [], parties: [], documents: [], records: [], changes: [], groups: [], requests: [], inbox: [], trash: [], sends: [] };
    try { await this.persistCollections(empty); }
    catch (e) { this.setError(`清空失败，数据没有改动：${(e instanceof Error ? e.message : String(e))}。请确认数据文件夹可写入后重试。`); return; }
    this.resetFilingSession(true);
    this.data = { ...this.data, ...empty };
    this.afterChange();
    const p = platform();
    let failed = 0;
    const folders = new Set<string>();
    for (const [i, f] of files.entries()) {
      folders.add(f.slice(0, Math.max(f.lastIndexOf("/"), f.lastIndexOf("\\"))));
      try {
        if (!(await p.stat(f)).exists) continue;
        const kept = p.join(snap.folder, ...rels[i].split("/"));
        await p.mkdirs(kept.slice(0, Math.max(kept.lastIndexOf("/"), kept.lastIndexOf("\\"))));
        await p.moveFile(f, kept);
      } catch { failed++; }
    }
    this.snapshots = await listSnapshots(this.folder);
    const filesRoot = this.folder.filesDir;
    for (const folder of [...folders].sort((a, b) => b.length - a.length)) {
      let dir = folder;
      while (dir.startsWith(filesRoot) && dir.length > filesRoot.length) {
        try {
          const items = await p.listDir(dir);
          if (!items.every((e) => e.name === ".DS_Store" || e.name === "Thumbs.db" || e.name === "desktop.ini")) break;
          await p.removeDir(dir);
        } catch { break; }
        dir = dir.slice(0, Math.max(dir.lastIndexOf("/"), dir.lastIndexOf("\\")));
      }
    }
    this.onDataCleared?.();
    if (failed) this.setError(`数据已清空，但有 ${failed} 个归档文件没能删除。可以打开数据文件夹的“文件”目录手动删除。`);
    else this.showToast("已清空所有数据。设置和模板库已保留；需要时可在“备份与配置”里恢复清空前的快照，归档文件也会一起找回。");
  }

  saveSettings(change: (s: Draft<SharedSettings>) => void) { this.commit((d) => change(d.settings)); }
  saveLibrary(change: (l: Draft<TemplateLibrary>) => void) { this.commit((d) => change(d.library)); }
}

export { snapshotTitle, refKey, hasFile, isMember, excludedSet, percentLabel };


/** 4.4 录入性质与出处。 */
export interface EntryNature { correction?: boolean; pending?: ChangeRecord["pending"]; backfill?: boolean; effectiveOn?: Day; effectiveUnknown?: boolean; asOf?: Day; evidence?: Evidence }
export interface NewEntity { name: string; jurisdiction: string; entityForm?: string; groupID?: string }
export interface HoldingEntry {
  companyID: string; percent: number; isNominee?: boolean; roleID?: string;
  holder: { kind: "existing"; ref: NodeRef } | { kind: "newPerson"; name: string } | { kind: "newCompany"; entity: NewEntity };
  backfill: boolean; effectiveOn?: Day; asOf?: Day; evidence?: Evidence; verified: boolean;
}
export interface AppointmentEntry {
  companyID: string; personID?: string; personName: string; title: string; roleID?: string;
  backfill: boolean; effectiveOn?: Day; asOf?: Day; evidence?: Evidence; verified: boolean;
}
