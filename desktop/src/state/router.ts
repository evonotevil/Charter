// 页面跳转与弹窗。移植自 Swift 版 Router。
/** 5.5.5：按某次发送记录再导出时的一次性设置，不写回用途。wm 为空表示不加水印。 */
export type PacketPreset = { wm?: import("../domain/models").PacketWatermark; stripMeta: boolean };

import * as D from "../domain/day";
import type { InboxImportBatch, InboxImportBatchResult, InboxImportOutcome, InboxImportProgress } from "../domain/inboxImport";
import { directImportExtensions, inboxImportExtensions } from "../domain/importFormats";
import type { Day } from "../domain/day";
import { type ChangeKind, type NodeRef, type ObligationStatus, uuid } from "../domain/models";
import { platform } from "../platform/platform";
import { ungrouped } from "./store";
import { FilesBrowseSession } from "./filesBrowse";

export type Section = "structure" | "due" | "agents" | "overview" | "companies" | "files" | "people" | "parties" | "verify" | "sync" | "settings";
/** 侧栏：五个工作页面（⌘1–⌘5），下面是工作区（设备与同步、设置）。 */
export const sections: { id: Section; title: string; symbol: string }[] = [
  { id: "companies", title: "公司总览", symbol: "building.2" },
  { id: "due", title: "申报日历", symbol: "calendar.badge.clock" },
  { id: "structure", title: "股权结构", symbol: "point.3.connected.trianglepath.dotted" },
  { id: "files", title: "文件", symbol: "doc.on.doc" },
  { id: "people", title: "人员与中介", symbol: "person.2" },
];
export const workspaceSections: { id: Section; title: string; symbol: string }[] = [
  { id: "sync", title: "设备与同步", symbol: "icloud" },
  { id: "settings", title: "设置", symbol: "gearshape" },
];
export const sectionShortcuts: Section[] = ["companies", "due", "structure", "files", "people"];

export type CompaniesMode = "list" | "matrix" | "structure";
export type EvidenceRecordFocus = { target: "holding" | "appointment"; id: string };

export type Sheet =
  | { kind: "newCompany" } | { kind: "newCompanyFromInbox"; inboxID: string } | { kind: "newCompanyInGroup"; group: string } | { kind: "newGroup" } | { kind: "editGroup"; group: string }
  | { kind: "groupMembers"; group: string } | { kind: "addRelation"; companyID: string; upward: boolean } | { kind: "companyItems"; companyID: string } | { kind: "scope"; ownerKind: "company" | "person"; owners?: string[] } | { kind: "trashDocs"; ids: string[] }
  | { kind: "quickSearch" } | { kind: "exportAll"; companyID: string } | { kind: "chainQuery"; from?: NodeRef; to?: string }
  | { kind: "editCompany"; companyID: string } | { kind: "importFiles"; paths: string[] } | { kind: "resumeImport" }
  | { kind: "packet"; companyID?: string } | { kind: "packetFor"; companyID: string; purposeID: string; recipient?: string; preset?: PacketPreset } | { kind: "change"; companyID: string } | { kind: "onboardUpload"; companyID: string }
  | { kind: "changeFrom"; companyID: string; changeKind: ChangeKind; appointmentID?: string; holdingID?: string }
  | { kind: "obligation"; key: string } | { kind: "document"; id: string } | { kind: "confirmRule"; ruleID: string; companyID?: string };

export type CalendarRange = { kind: "all" } | { kind: "thisMonth" } | { kind: "nextMonth" } | { kind: "next3Months" } | { kind: "custom"; from: Day; to: Day };
const calendarRangeLabel = (r: CalendarRange) =>
  ({ all: "未来 12 个月", thisMonth: "本月", nextMonth: "下月", next3Months: "未来 3 个月", custom: "自定义" })[r.kind];
export interface CalendarPreset { partyID?: string; range: CalendarRange; status?: ObligationStatus }

export type ImportContext = { kind: "company"; id: string } | { kind: "group"; id: string };

export type SettingsPane = "sync" | "reminders" | "appearance" | "about" | "groups" | "archiveItems" | "scope" | "purposes" | "rules" | "backup" | "privacy" | "mailTemplates";
export const settingsPanes: SettingsPane[] = ["reminders", "appearance", "backup", "privacy", "about", "archiveItems", "groups", "purposes", "mailTemplates"];
export const settingsPaneTitle: Record<SettingsPane, string> = { sync: "数据与同步", reminders: "到期提醒", appearance: "外观", about: "关于与更新", groups: "品牌", archiveItems: "法域与常备文件", purposes: "文件包模板", rules: "申报规则", backup: "备份与恢复", scope: "文件范围", privacy: "隐私与本地处理", mailTemplates: "邮件模板" };
export const settingsPaneSymbol: Record<SettingsPane, string> = { sync: "icloud", reminders: "bell", appearance: "slider.horizontal.3", about: "info.circle", groups: "square.stack.3d.up", archiveItems: "list.bullet.rectangle", purposes: "shippingbox", rules: "calendar.badge.clock", backup: "clock.arrow.circlepath", scope: "checklist", privacy: "lock.circle", mailTemplates: "envelope" };
export const settingsGroups = (): { title: string; panes: SettingsPane[] }[] => [
  { title: "通用", panes: ["reminders", "appearance", "backup", "privacy", "about"] },
  { title: "模板", panes: ["archiveItems", "groups", "purposes", "mailTemplates"] },
];

/** 5.6：可返回的上一个位置。只记录从别处跳入的导航，侧栏切换会清空。 */
export interface NavLocation {
  section: Section; companyOpen: boolean; companyID: string | null; companyTab: number;
  personID: string | null; obligationKey: string | null; agentID: string | null;
  filesPane: "files" | "inbox" | "trash"; scroll: number;
}
const pageScroll = () => (typeof document === "undefined" ? 0 : (document.querySelector(".main .page") as HTMLElement | null)?.scrollTop ?? 0);

export class Router {
  /** 返回栈，最多 20 层。 */
  history: NavLocation[] = [];
  section: Section = "companies";
  /** 公司总览里是否打开了某家公司的页面。 */
  companyOpen = false;
  settingsPane: SettingsPane = "reminders";
  selectedObligationKey: string | null = null;
  selectedAgentID: string | null = null;
  newPersonRequest = 0;
  newPartyRequest = 0;
  calendarPreset: CalendarPreset | null = null;
  private _selectedCompanyID: string | null = null;
  recentCompanyIDs: string[] = [];
  selectedPersonID: string | null = null;
  groupFilter: string | null = null;
  companyTab = 0;
  /** 从证据关联跳回的具体持股或任职；公司页会滚动并高亮这一条。 */
  evidenceRecordFocus: EvidenceRecordFocus | null = null;
  filesFilter = 0;
  filesBrowse = new FilesBrowseSession();
  filesHorizon = 30;
  /** 文件页的分页：文件 / 待整理 / 废纸篓。 */
  filesPane: "files" | "inbox" | "trash" = "files";
  /** 每次拖入或选择是一批；串行消费时仍保留边界，结果才能逐批追溯。 */
  private inboxPendingBatches: { id: string; paths: string[] }[] = [];
  get inboxPaths() { return this.inboxPendingBatches.flatMap((batch) => batch.paths); }
  private inboxDataRoot: string | null = null;
  private inboxImportResults: InboxImportBatchResult[] = [];
  private activeInboxImport: InboxImportBatch | null = null;
  /** 待整理导入由文件页串行消费，避免连续拖入的批次相互覆盖。 */
  inboxImporting = false;
  inboxImportStatus: string | null = null;
  inboxImportProgress: InboxImportProgress | null = null;
  companiesMode: CompaniesMode = "list";
  structureCheck = false;
  structureUpward: string | null = null;
  showCalendar = false;
  sheet: Sheet | null = null;
  importContext: ImportContext | null = null;
  settings: SettingsPane | null = null;
  settingsGroupID: string | null = null;
  archiveScope: string | null = null;
  version = 0;
  private listeners = new Set<() => void>();

  constructor() {
    try { this.recentCompanyIDs = JSON.parse(platform().prefGet("recentCompanies") ?? "[]"); } catch { this.recentCompanyIDs = []; }
  }

  subscribe = (fn: () => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  getVersion = () => this.version;
  emit() { this.version++; for (const l of this.listeners) l(); }
  set<K extends keyof this>(k: K, v: this[K]) { this[k] = v; this.emit(); }
  update(fn: (r: this) => void) { fn(this); this.emit(); }

  get selectedCompanyID() { return this._selectedCompanyID; }
  set selectedCompanyID(id: string | null) {
    if (id && id !== this._selectedCompanyID) this.noteRecent(id);
    this._selectedCompanyID = id;
  }

  noteRecent(id: string) {
    this.recentCompanyIDs = [id, ...this.recentCompanyIDs.filter((x) => x !== id)].slice(0, 5);
    platform().prefSet("recentCompanies", JSON.stringify(this.recentCompanyIDs));
  }

  open(sheet: Sheet) { this.sheet = sheet; this.emit(); }
  /** 关闭弹窗：先淡出（fast），再卸载。 */
  close() {
    const sheet = this.sheet;
    if (!sheet) return;
    const root = typeof document !== "undefined" ? document.documentElement : null;
    if (!root) { this.sheet = null; this.emit(); return; }
    root.classList.add("closing-sheet");
    setTimeout(() => { if (this.sheet === sheet) { this.sheet = null; this.emit(); } setTimeout(() => root.classList.remove("closing-sheet"), 60); }, 120);
  }

  startImport(paths: string[], context: ImportContext | null) {
    if (!paths.length) return;
    // 5.3：没有明确目标的导入先进“待整理”，不直接进正式档案
    if (!context) {
      this.inboxPendingBatches.push({ id: uuid(), paths: [...paths] });
      if (!this.inboxImporting) this.inboxImportStatus = `已收到 ${paths.length} 项，正在准备…`;
      if (!this.inboxImporting) this.inboxImportProgress = { phase: "preparing", files: [], total: paths.length, completed: 0 };
      this.sheet = null; this.section = "files"; this.filesPane = "inbox"; this.emit(); return;
    }
    this.importContext = context;
    this.sheet = { kind: "importFiles", paths };
    this.emit();
  }
  /** 待整理里已经有副本时直接打开向导，不能再次走“加入待整理”的队列。 */
  openImportWizard(paths: string[], context: ImportContext | null = null) {
    const unique = [...new Set(paths)];
    if (!unique.length) return;
    this.importContext = context;
    this.sheet = { kind: "importFiles", paths: unique };
    this.emit();
  }
  /** 数据根是待整理队列的一部分；切换后旧根的未开始批次不得落入新根。 */
  syncInboxDataRoot(dataRoot: string) {
    if (this.inboxDataRoot === dataRoot) return;
    const wasBound = this.inboxDataRoot !== null;
    this.inboxDataRoot = dataRoot;
    if (!wasBound) return;
    this.inboxPendingBatches = [];
    this.activeInboxImport = null;
    this.inboxImportResults = [];
    this.inboxImporting = false;
    this.inboxImportStatus = null;
    this.inboxImportProgress = null;
    this.emit();
  }
  beginInboxImport(dataRoot: string): InboxImportBatch | null {
    this.syncInboxDataRoot(dataRoot);
    if (this.inboxImporting || !this.inboxPendingBatches.length) return null;
    const pending = this.inboxPendingBatches.shift()!;
    if (this.inboxImportResults.some((result) => result.dataRoot !== dataRoot)) this.inboxImportResults = [];
    this.inboxImporting = true;
    this.activeInboxImport = { ...pending, dataRoot };
    this.inboxImportStatus = `正在准备 ${pending.paths.length} 项…`;
    this.inboxImportProgress = { phase: "preparing", files: [], total: pending.paths.length, completed: 0 };
    this.emit();
    return this.activeInboxImport;
  }
  updateInboxImportStatus(batch: InboxImportBatch, progress: InboxImportProgress) {
    if (this.activeInboxImport?.id !== batch.id || this.activeInboxImport.dataRoot !== batch.dataRoot) return;
    this.inboxImportProgress = progress;
    this.inboxImportStatus = progress.phase === "recognizing" && progress.currentIndex !== undefined
      ? `正在识别 ${progress.currentIndex + 1}/${progress.total}：${progress.files[progress.currentIndex] ?? ""}`
      : progress.detail ?? (progress.phase === "saving" ? `正在保存 ${progress.completed} 份…` : `正在准备 ${progress.total} 项…`);
    this.emit();
  }
  finishInboxImport(batch: InboxImportBatch, outcome?: InboxImportOutcome) {
    if (this.activeInboxImport?.id !== batch.id || this.activeInboxImport.dataRoot !== batch.dataRoot) return;
    if (outcome) this.inboxImportResults = [{
      id: batch.id, dataRoot: batch.dataRoot, finishedAt: Date.now(), ...outcome,
    }, ...this.inboxImportResults.filter((result) => result.dataRoot === batch.dataRoot)];
    this.activeInboxImport = null;
    this.inboxImporting = false;
    this.inboxImportStatus = this.inboxPaths.length ? `已排队 ${this.inboxPaths.length} 项，接着处理…` : null;
    this.inboxImportProgress = this.inboxPaths.length
      ? { phase: "preparing", files: [], total: this.inboxPaths.length, completed: 0, detail: "接着处理下一批文件" }
      : null;
    this.emit();
  }
  inboxResultsFor(dataRoot: string) { return this.inboxImportResults.filter((result) => result.dataRoot === dataRoot); }
  get isImportOpen() { return this.sheet?.kind === "importFiles" || this.sheet?.kind === "resumeImport"; }

  async chooseFiles(context: ImportContext | null) {
    const extensions = context ? directImportExtensions : inboxImportExtensions;
    const paths = await platform().pickFiles({ multiple: true, extensions, title: "选择要上传的材料" });
    if (paths.length) this.startImport(paths, context);
  }

  currentImportContext(groupExists: (id: string) => boolean = () => true): ImportContext | null {
    if (this.section === "companies" && this.companyOpen && this.selectedCompanyID) return { kind: "company", id: this.selectedCompanyID };
    if (this.groupFilter && this.groupFilter !== ungrouped && groupExists(this.groupFilter)) return { kind: "group", id: this.groupFilter };
    return null;
  }

  resetSelection() {
    this.history = [];
    this.inboxPendingBatches = []; this.activeInboxImport = null; this.inboxImporting = false; this.inboxImportStatus = null; this.inboxImportProgress = null; this.inboxImportResults = [];
    this.sheet = null; this.calendarPreset = null; this._selectedCompanyID = null; this.selectedPersonID = null; this.groupFilter = null;
    this.filesBrowse = new FilesBrowseSession(); this.filesFilter = 0; this.companyTab = 0; this.evidenceRecordFocus = null; this.companiesMode = "list"; this.showCalendar = false; this.section = "companies"; this.companyOpen = false;
    this.emit();
  }

  private location(): NavLocation {
    return { section: this.section, companyOpen: this.companyOpen, companyID: this._selectedCompanyID, companyTab: this.companyTab,
      personID: this.selectedPersonID, obligationKey: this.selectedObligationKey, agentID: this.selectedAgentID, filesPane: this.filesPane, scroll: pageScroll() };
  }
  /** 跨页面跳转前记下当前位置；同一页面内的切换不入栈。 */
  private remember(next: Partial<NavLocation>) {
    const here = this.location();
    const same = (Object.keys(next) as (keyof NavLocation)[]).every((k) => here[k] === next[k]);
    if (same) return;
    this.history = [...this.history, here].slice(-20);
  }
  get backTarget(): NavLocation | null { return this.history[this.history.length - 1] ?? null; }
  back() {
    const to = this.history[this.history.length - 1];
    if (!to) return;
    this.history = this.history.slice(0, -1);
    this.section = to.section; this.companyOpen = to.companyOpen; this._selectedCompanyID = to.companyID; this.companyTab = to.companyTab;
    this.selectedPersonID = to.personID; this.selectedObligationKey = to.obligationKey; this.selectedAgentID = to.agentID; this.filesPane = to.filesPane;
    this.showCalendar = false; this.sheet = null;
    this.emit();
    if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.querySelector(".main .page") as HTMLElement | null; if (el) el.scrollTop = to.scroll;
    }));
  }

  go(s: Section) { this.history = []; this.showCalendar = false; if (s === "companies") this.companyOpen = false; this.section = s; this.emit(); }
  openCalendar(preset: CalendarPreset = { range: { kind: "all" } }) { this.calendarPreset = preset; this.showCalendar = true; this.emit(); }
  openStructure(opts: { group?: string | null; check?: boolean; upwardFrom?: string | null } = {}) {
    if (opts.group) this.groupFilter = opts.group;
    this.structureUpward = opts.upwardFrom ?? null;
    if (opts.check) this.structureCheck = true;
    this.remember({ section: "structure" }); this.showCalendar = false; this.section = "structure";
    this.emit();
  }
  openPerson(id: string) { this.remember({ section: "people", personID: id }); this.selectedPersonID = id; this.showCalendar = false; this.section = "people"; this.emit(); }
  openCompany(id: string, tab = this.companyTab, evidenceRecordFocus: EvidenceRecordFocus | null = null) { this.remember({ section: "companies", companyOpen: true, companyID: id }); this.selectedCompanyID = id; this.companyTab = tab; this.evidenceRecordFocus = evidenceRecordFocus; this.companyOpen = true; this.companiesMode = "list"; this.showCalendar = false; this.section = "companies"; this.emit(); }
  /** beta.10：从公司页进日历时带上的公司范围，日历读取一次后清空。 */
  dueCompanyScope: string | null = null;
  openDue(key?: string, opts: { companyID?: string } = {}) { this.remember({ section: "due" }); if (key) this.selectedObligationKey = key; this.dueCompanyScope = opts.companyID ?? null; this.showCalendar = false; this.section = "due"; this.emit(); }
  openAgent(id: string) { this.remember({ section: "agents", agentID: id }); this.selectedAgentID = id; this.showCalendar = false; this.section = "agents"; this.emit(); }
  openSettings(pane: SettingsPane = "reminders", groupID?: string | null) {
    if (pane === "sync") this.section = "sync";
    else { this.section = "settings"; this.settingsPane = pane; }
    if (groupID !== undefined) this.settingsGroupID = groupID;
    this.emit();
  }
}
