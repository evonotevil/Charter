// 数据模型。字段名与 Swift 版的 Codable 输出完全一致，两个版本可以读写同一个数据文件夹。
// 规则：Swift 里的非可选字段必须始终写出（Swift 解码时缺键会失败）；可选字段为 undefined 时省略。

import type { Day, MonthDay, Timestamp } from "./day";

export const uuid = () => crypto.randomUUID().toUpperCase();

// MARK: 法域

export interface Jurisdiction {
  code: string;
  name: string;
  /** 5.6：徽章简称，最多 3 个字符；与代码分开存，代码建好后不变。 */
  short?: string;
  timeZone: string;
  entityForms: string[];
}

// MARK: 公司

export type CompanyStatus = "forming" | "active" | "dormant" | "dissolving" | "dissolved" | "redomiciled";
export const companyStatuses: CompanyStatus[] = ["forming", "active", "dormant", "dissolving", "dissolved", "redomiciled"];
export const companyStatusLabel: Record<CompanyStatus, string> = {
  forming: "设立中",
  active: "正常",
  dormant: "休眠",
  dissolving: "注销中",
  dissolved: "已注销",
  redomiciled: "已迁册",
};
export const generatesObligations = (s: CompanyStatus) => s === "active" || s === "dormant" || s === "dissolving";

export interface GraphPoint { x: number; y: number }

export interface Company {
  id: string;
  name: string;
  formerNames: string[];
  aliases: string[];
  jurisdiction: string;
  entityForm: string;
  registrationNumber: string;
  incorporationDate?: Day;
  fiscalYearEnd: MonthDay;
  status: CompanyStatus;
  group: string;
  registeredAddress: string;
  defaultPartyID?: string;
  rulePartyIDs: Record<string, string>;
  disabledRuleIDs: string[];
  trackingSince: Day;
  notes: string;
  position?: GraphPoint;
  ruleOverrides?: Record<string, CompanyRuleOverride>;
  archive?: CompanyArchive;
}

export function newCompany(name: string, jurisdiction: string, trackingSince: Day): Company {
  return {
    id: uuid(), name, formerNames: [], aliases: [], jurisdiction, entityForm: "", registrationNumber: "",
    fiscalYearEnd: "12-31", status: "active", group: "", registeredAddress: "", rulePartyIDs: {},
    disabledRuleIDs: [], trackingSince, notes: "",
  };
}

const companySearchText = (c: Company) =>
  [c.name, ...c.formerNames, ...c.aliases, c.registrationNumber].join(" ").toLowerCase();

// MARK: 人

export interface Person {
  id: string;
  name: string;
  aliases: string[];
  email: string;
  notes: string;
  position?: GraphPoint;
  /** 5.3：个人材料的保管范围（条目 → 状态）和备注。 */
  archive?: { custody: Record<string, Custody>; notes: Record<string, string> };
}
export const newPerson = (name: string): Person => ({ id: uuid(), name, aliases: [], email: "", notes: "" });

// MARK: 持股与任职

export type NodeKind = "company" | "person";
export interface NodeRef {
  kind: NodeKind;
  id: string;
  /** 文件保留原归属时记录公司删除前的注册名。 */
  formerCompanyName?: string;
}
export const ref = (kind: NodeKind, id: string): NodeRef => ({ kind, id });
export const sameRef = (a?: NodeRef | null, b?: NodeRef | null) => !!a && !!b && a.kind === b.kind && a.id === b.id;
export const refKey = (r: NodeRef) => `${r.kind}:${r.id}`;
const parseRefKey = (k: string): NodeRef => {
  const i = k.indexOf(":");
  return { kind: k.slice(0, i) as NodeKind, id: k.slice(i + 1) };
};

/** 一条治理事实的依据：档案里的某份文件、第几页、备注（4.4）。 */
export interface Evidence { documentID: string; page?: string; note?: string }

/**
 * 4.4 可信台账：股权、任职共用的出处字段。
 * - from：生效日期（法律上自哪天起），未知时为空
 * - asOf：资料截至日期（依据文件反映的是哪天的状态）
 * - recordedOn：录入日期（自动）
 * - verified：已核实（必须有 evidence）；false = 待核实
 */
export interface Provenance { asOf?: Day; recordedOn?: Day; verified?: boolean; evidence?: Evidence; migrated?: boolean; /** rc.7：被误迁移、无法从变更历史恢复的生效日，等用户补填 */ fromNeedsReview?: boolean }

export interface Holding extends Provenance {
  id: string;
  /** 所有者角色（法域角色表 id，如 jp.shain、llc.member）；空 = 普通股东。 */
  roleID?: string;
  holder: NodeRef;
  companyID: string;
  percent: number;
  shares: string;
  shareClass: string;
  isNominee: boolean;
  beneficialOwner?: NodeRef;
  from?: Day;
  to?: Day;
}

export const isActiveOn = (x: { from?: Day; to?: Day }, day: Day) =>
  !(x.from && x.from > day) && !(x.to && x.to <= day);

export interface Appointment extends Provenance {
  id: string;
  /** 法域角色表 id（如 common.director、jp.shokumu）；空 = 只有自定义职务 title。 */
  roleID?: string;
  personID: string;
  companyID: string;
  title: string;
  from?: Day;
  to?: Day;
}

// MARK: 中介

export type PartyKind = "agent" | "department" | "person";
export const partyKindLabel: Record<PartyKind, string> = { agent: "外部代理", department: "内部部门", person: "个人" };

export interface Party {
  id: string;
  name: string;
  kind: PartyKind;
  contactName: string;
  email: string;
  phone: string;
  followUpDays: number;
  notes: string;
  /** Charter 4：一家中介可有多位对接人。第一位视为主对接人。旧数据只有 contactName/email。 */
  contacts?: Contact[];
}
export interface Contact { id: string; name: string; role: string; email: string; phone: string }
export const newContact = (name = ""): Contact => ({ id: uuid(), name, role: "", email: "", phone: "" });
/** 对接人列表：没有 contacts 时用旧的单一联系人补出一位。 */
export function contactsOf(p: Party): Contact[] {
  if (p.contacts?.length) return p.contacts;
  return p.contactName || p.email ? [{ id: p.id + "-c", name: p.contactName || p.email, role: "", email: p.email, phone: p.phone }] : [];
}
export const newParty = (name: string): Party => ({
  id: uuid(), name, kind: "agent", contactName: "", email: "", phone: "", followUpDays: 14, notes: "",
});

// MARK: 文件

export interface Document {
  id: string;
  typeID: string;
  /** 5.6：文件标题（例如「执行人辞任书 · Jane Doe」）。没有时显示原始文件名，再没有时显示类型名。 */
  title?: string;
  owner: NodeRef;
  issueDate?: Day;
  expiryDate?: Day;
  /** 5.3.2：证件上写明长期有效 / 没有到期日（例如长期居民身份证）。只在没填到期日时起作用。 */
  noExpiry?: boolean;
  form: string;
  filePath: string;
  originalFileName: string;
  supersededBy?: string;
  needsUpdate: boolean;
  addedOn: Day;
  notes: string;
  /** 签署日期（类型 requiresSignature 时才有意义）。 */
  signedOn?: Day;
  /** 与原件核对过的日期（文件层面的“已核实”）。 */
  verifiedOn?: Day;
  /** 5.1 旧字段：个人文件同时关联的公司。5.3 起迁移到 links。 */
  relatedCompanyID?: string;
  /** 5.3 证据链：这份文件还能证明哪些公司、人、任职、持股（主人 owner 之外）。 */
  links?: EvidenceLink[];
  /** 导入时的原始位置（只作记录，不再读取）。 */
  sourcePath?: string;
  /** 文件内容的 SHA-256，用于去重。 */
  sha256?: string;
}

// MARK: 待整理与废纸篓（5.3）

export type InboxCategory = "company" | "person" | "evidence" | "irrelevant";
export const inboxCategoryLabel: Record<InboxCategory, string> = { company: "公司文件", person: "个人文件", evidence: "任职依据", irrelevant: "无关文件" };
/** 待整理队列里的一份文件：已复制到数据文件夹 inbox/，还没进正式档案。 */
export interface InboxItem {
  id: string;
  fileName: string;
  /** 数据文件夹内的相对路径（inbox/…）。 */
  path: string;
  sourcePath: string;
  sha256: string;
  size: number;
  addedOn: Day;
  /** 本地识别结果。 */
  textExcerpt?: string;
  typeID?: string;
  companyID?: string;
  personIDs?: string[];
  companyNameGuess?: string;
  issueDate?: Day;
  expiryDate?: Day;
  category?: InboxCategory;
  confidence: number;
  reasons: string[];
  /** 与已归档文件（document:…）或队列里另一份（inbox:…）内容相同。 */
  duplicateOf?: string;
  /** 用户的选择（覆盖建议）。 */
  chosen?: { category?: InboxCategory; owner?: NodeRef; typeID?: string; appointmentIDs?: string[] };
}
/** 废纸篓里的一条：文件移到 trash/，记录保存在这里，30 天后清除。 */
export interface TrashEntry {
  id: string;
  kind: "document" | "inbox";
  trashedOn: Day;
  /** trash/ 里的相对路径；原位置用于恢复。 */
  path: string;
  originalPath: string;
  document?: Document;
  inbox?: InboxItem;
  /** 移除时一并清掉的“核实依据”，恢复时放回。 */
  evidenceRefs?: { kind: "holding" | "appointment"; id: string; page?: string; note?: string; verified?: boolean }[];
  /** 移除后变回现行的旧版本 id。 */
  promoted?: string[];
}
export const trashKeepDays = 30;

export type EvidenceKind = "identity" | "address" | "appointment" | "shareholding" | "kyc" | "board" | "other";
export const evidenceKinds: EvidenceKind[] = ["identity", "address", "appointment", "shareholding", "kyc", "board", "other"];
export const evidenceKindLabel: Record<EvidenceKind, string> = {
  identity: "身份证明", address: "地址证明", appointment: "任职证明", shareholding: "持股证明", kyc: "KYC", board: "董事会文件", other: "其他",
};
export type EvidenceTarget = "company" | "person" | "appointment" | "holding";
export interface EvidenceLink { target: EvidenceTarget; id: string; kind: EvidenceKind; page?: string; note?: string }


// MARK: 合规事项记录

export type ObligationStatus = "pending" | "drafted" | "handedOff" | "waiting" | "done";
export const obligationStatusLabel: Record<ObligationStatus, string> = {
  pending: "待交办", drafted: "待发送", handedOff: "已交办", waiting: "已交办", done: "已完成",
};
export const isHandedOff = (s: ObligationStatus) => s === "handedOff" || s === "waiting";
export const normalizedStatus = (s: ObligationStatus): ObligationStatus => (s === "waiting" ? "handedOff" : s);

export type HandoffAction = "drafted" | "copied" | "sent" | "nudged" | "completed" | "reverted" | "rescheduled";
export const handoffActionLabel: Record<HandoffAction, string> = {
  drafted: "起草了邮件", copied: "复制了消息", sent: "确认已发送", nudged: "催办",
  completed: "标记完成", reverted: "退回待交办", rescheduled: "改期",
};

export interface HandoffEntry {
  action: HandoffAction;
  at: Timestamp;
  /** sent 的实际联系日，允许事后补录。at 始终为用户确认时刻。 */
  contactedOn?: Day;
  contactID?: string;
  partyID?: string;
  channel?: string;
  message?: string;
}

export interface ObligationRecord {
  key: string;
  ruleID: string;
  companyID: string;
  dueDate: Day;
  overrideDue?: Day;
  status: ObligationStatus;
  partyID?: string;
  handedOffOn?: Day;
  completedOn?: Day;
  receiptDocumentID?: string;
  note: string;
  changeID?: string;
  draftedOn?: Day;
  log?: HandoffEntry[];
  /** Charter 4：你确认过这一条的日期。 */
  dateConfirmed?: boolean;
}
export const obligationKey = (ruleID: string, companyID: string, due: Day) => `${ruleID}|${companyID}|${due}`;

// MARK: 变更记录

export type ChangeKind = "directorChange" | "shareholderChange" | "addressChange" | "nameChange" | "statusChange" | "other";
export const changeKinds: ChangeKind[] = ["directorChange", "shareholderChange", "addressChange", "nameChange", "statusChange", "other"];
export const changeKindLabel: Record<ChangeKind, string> = {
  directorChange: "董事或高管变更",
  shareholderChange: "股东或持股变更",
  addressChange: "注册地址变更",
  nameChange: "公司更名",
  statusChange: "公司状态变更",
  other: "其他",
};

/** 仅由确认注册地址预览时生成。旧变更缺少可靠前值，不能从展示摘要反推。 */
export interface AddressUndo {
  version: 1;
  before: string;
  after: string;
  markedDocumentIDs: string[];
  fingerprint: string;
  /** 预约真正生效时的前值，可能与预约录入时不同。 */
  applied?: { on: Day; before: string };
}

export interface ChangeRecord {
  id: string;
  companyID?: string;
  kind: ChangeKind;
  effectiveOn: Day;
  recordedOn: Day;
  summary: string;
  details?: string[];
  evidenceDocumentID?: string;
  /** 4.4：补录已有事实（不生成任何变更类提醒）。 */
  backfill?: boolean;
  /** 4.4：生效日期未知时为 true，effectiveOn 退回资料截至日期或录入日期，只用于排序。 */
  effectiveUnknown?: boolean;
  asOf?: Day;
  /** beta.10：只是更正录错的资料（公司页上直接改）。不生成申报，也不标记文件需要更新。 */
  correction?: boolean;
  /** beta.10：未来生效的公司资料变更。到生效日才写入公司，之前公司页显示现状。 */
  pending?: { field: PendingField; value: unknown };
  /** beta.10：这笔变更实际写入或改动的持股、任职。改日期时只动这些。 */
  links?: { holdings: string[]; appointments: string[] };
  /** 未来生效的变更已经写入公司的日期。 */
  appliedOn?: Day;
  addressUndo?: AddressUndo;
}
export type PendingField = "name" | "registeredAddress" | "fiscalYearEnd" | "status" | "defaultPartyID";

// MARK: 共享设置

export interface SharedSettings {
  reminderDays: number[];
  primaryDeviceID?: string;
  primaryDeviceName?: string;
  calendarEnabled: boolean;
  calendarName: string;
  notificationHour: number;
  /** 提醒时间的分钟部分。旧数据没有此字段时按 0 处理。 */
  notificationMinute: number;
  complianceEnabled?: boolean;
  /** 5.3 材料范围方案。 */
  scopePresets?: { id: string; name: string; kind: "company" | "person"; plan: Record<string, Custody> }[];
  /** 5.6 邮件模板：主题和正文里用 {公司名} 这样的标签，生成时替换。 */
  mailTemplates?: MailTemplate[];
  defaultMailTemplateID?: string;
  mailSignature?: string;
}
export interface MailTemplate { id: string; name: string; subject: string; body: string }
export const defaultSettings = (): SharedSettings => ({
  reminderDays: [30, 7, 1], calendarEnabled: true, calendarName: "Charter", notificationHour: 9, notificationMinute: 0,
});

// MARK: 模板

export type ValidityKind = "permanent" | "monthsAfterIssue" | "expiryOnDocument" | "untilChanged";
export const validityKinds: ValidityKind[] = ["permanent", "monthsAfterIssue", "expiryOnDocument", "untilChanged"];
export const validityLabel: Record<ValidityKind, string> = {
  permanent: "长期有效",
  monthsAfterIssue: "签发后若干个月",
  expiryOnDocument: "以文件上的到期日为准",
  untilChanged: "信息变更后需重开",
};

export interface DocumentType {
  id: string;
  name: string;
  category: string;
  localNames: string[];
  jurisdictions: string[];
  owner: NodeKind;
  validity: ValidityKind;
  validityMonths?: number;
  hints: string[];
  builtIn: boolean;
  entityForms?: string[];
  /** 这类文件需要签署（决议、会议记录、转让文书等）；打开后文件显示“已签署 / 待签署”。默认关闭。 */
  requiresSignature?: boolean;
}
export const typeAppliesTo = (t: DocumentType, jurisdiction: string) =>
  t.jurisdictions.length === 0 || t.jurisdictions.includes(jurisdiction);

export type ScheduleKind = "annualFixed" | "afterAnniversary" | "afterFiscalYearEnd" | "incorporationHalf" | "documentExpiry" | "event";
export const scheduleKinds: ScheduleKind[] = ["annualFixed", "afterAnniversary", "afterFiscalYearEnd", "incorporationHalf", "documentExpiry", "event"];
export const scheduleKindLabel: Record<ScheduleKind, string> = {
  annualFixed: "每年固定日期",
  afterAnniversary: "成立周年日之后",
  afterFiscalYearEnd: "财年结束之后",
  incorporationHalf: "按成立月份分上下半年",
  documentExpiry: "某类文件到期时",
  event: "发生变更之后",
};

export type DateAdjust = "none" | "previousBusinessDay" | "nextBusinessDay";
export const dateAdjustLabel: Record<DateAdjust, string> = {
  none: "不调整",
  previousBusinessDay: "遇周末提前到周五",
  nextBusinessDay: "遇周末顺延到周一",
};

export interface Schedule {
  kind: ScheduleKind;
  date?: MonthDay;
  months?: number;
  days?: number;
  firstHalf?: MonthDay;
  secondHalf?: MonthDay;
  documentTypeID?: string;
  event?: ChangeKind;
}

export type VerificationStatus = "draft" | "confirmed";
export interface RuleVerification {
  status: VerificationStatus;
  sourceKind: string;
  source: string;
  evidenceDocumentID?: string;
  conditions: string;
  confirmedBy: string;
  confirmedOn?: Day;
}
export const newVerification = (): RuleVerification => ({
  status: "draft", sourceKind: "代理书面确认", source: "", conditions: "", confirmedBy: "",
});
export const sourceKinds = ["法规原文", "注册处或税局页面", "代理书面确认", "其他"];

export interface RuleRevision { on: Day; summary: string }
export interface CompanyRuleOverride { schedule?: Schedule; verification?: RuleVerification }

export type RuleTrust =
  | { kind: "draft" }
  | { kind: "confirmed"; scope: string; on?: Day }
  | { kind: "needsReview"; on?: Day };

export interface RuleTemplate {
  id: string;
  name: string;
  localName: string;
  jurisdictions: string[];
  entityForms: string[];
  schedule: Schedule;
  adjust: DateAdjust;
  reminders?: number[];
  requiredDocTypeIDs: string[];
  responsibleHint: string;
  penalty: string;
  notes: string;
  needsReview: boolean;
  enabled: boolean;
  builtIn: boolean;
  verification?: RuleVerification;
  revisions?: RuleRevision[];
}

export function effectiveRule(r: RuleTemplate, c: Company): RuleTemplate {
  const s = c.ruleOverrides?.[r.id]?.schedule;
  return s ? { ...r, schedule: s } : r;
}

export function ruleApplies(r: RuleTemplate, c: Company): boolean {
  return r.enabled && r.jurisdictions.includes(c.jurisdiction)
    && (r.entityForms.length === 0 || r.entityForms.includes(c.entityForm))
    && !c.disabledRuleIDs.includes(r.id);
}

export interface PacketTemplate {
  id: string;
  name: string;
  categories: string[];
  includeDirectorsPassports: boolean;
  maxAgeMonths?: number;
  /** 5.5：这个用途上次用的水印设置（接收方不记，每次导出时确认）。 */
  watermark?: PacketWatermark;
}

/** 5.5：材料包水印设置。settings 的结构见 services/watermark.ts。 */
export interface PacketWatermark {
  enabled: boolean;
  settings: import("../services/watermark").WatermarkSettings;
  /** 不加水印的清单项（packetItemID）。 */
  skip: string[];
  stripMeta: boolean;
}

/** 6.0：仅记录实际放入的文件和处理结果，不在清单中另存原件路径、正文或人员姓名。 */
export interface PacketMaterial {
  documentID: string;
  sourceSHA256: string;
  watermarked: boolean;
  cleaned: boolean;
  flattened: boolean;
  converted: boolean;
  exception?: "skipped" | "unsupported" | "encrypted" | "signed" | "failed";
}

/** 5.5：材料包发送记录。每次生成材料包记一条。 */
export interface SendRecord {
  /** 旧记录没有逐份明细，无法据此比较文件版本。 */
  materials?: PacketMaterial[];
  /** beta.10：导出 ≠ 发送。用户确认真的发出去后才记发送日期。 */
  sentOn?: Day;
  /** 5.5.5：当次是否清除文件信息（与水印无关）。 */
  stripMeta?: boolean;
  id: string;
  companyID: string;
  at: string;
  day: Day;
  packetID: string;
  packetName: string;
  recipient: string;
  /** 解析后的水印文字（【文件名称】用“文件名称”占位）；没加水印为空。 */
  watermarkText: string;
  files: number;
  watermarked: number;
  flattened: boolean;
  missing: number;
  path: string;
  /** 再导出时还原设置用。 */
  watermark?: PacketWatermark;
}

export interface TemplateLibrary {
  version: number;
  jurisdictions: Jurisdiction[];
  documentTypes: DocumentType[];
  rules: RuleTemplate[];
  packets: PacketTemplate[];
  archiveItems?: Record<string, string[]>;
}

// MARK: 档案

export type ItemMark = "notObtained" | "external" | "restricted" | "unverified" | "notApplicable";
export const itemMarks: ItemMark[] = ["notObtained", "external", "restricted", "unverified", "notApplicable"];
export const itemMarkLabel: Record<ItemMark, string> = {
  notObtained: "未取得", external: "外部保管", restricted: "权限受限", unverified: "待核对", notApplicable: "不适用",
};
const itemMarkExplanation: Record<ItemMark, string> = {
  notObtained: "尚未取得材料，可在备注中记录跟进情况。",
  external: "材料由代理、同事或其他机构保管，本地没有副本。",
  restricted: "材料可能存在，但目前没有权限取得或查看。",
  unverified: "尚未确认材料是否存在或是否需要管理。",
  notApplicable: "此公司不适用该条目；不纳入本公司的归档比例。",
};

export interface CompanyArchive {
  added: string[];
  removed: string[];
  /** 4.x 旧标记，读取时迁移为 custody。 */
  marks: Record<string, ItemMark>;
  notes: Record<string, string>;
  /** 5.3：每个条目的保管范围。 */
  custody?: Record<string, Custody>;
}

// MARK: 保管范围（5.3）

/** 我负责 / 中介保管 / 不在我的范围 / 不适用 / 待确认。只有“我负责”的缺项才算缺件。 */
export type Custody = "mine" | "agent" | "outOfScope" | "na" | "pending";
export const custodies: Custody[] = ["mine", "agent", "pending", "outOfScope", "na"];
export const custodyLabel: Record<Custody, string> = { mine: "我负责", agent: "中介保管", outOfScope: "不在我的范围", na: "不适用", pending: "待确认" };
export const custodyHint: Record<Custody, string> = {
  mine: "由你保管；没有归档时算缺件。", agent: "由中介或其他机构保管，不算缺件，单独计数。",
  outOfScope: "不归你管，任何视图都不显示。", na: "这家公司或这个人用不到。", pending: "还没决定；不算缺件，在完整性审阅里提醒你确认。",
};
/** 旧标记 → 保管范围。 */
export const custodyFromMark = (m: ItemMark): Custody =>
  m === "external" || m === "restricted" ? "agent" : m === "notApplicable" ? "na" : m === "unverified" ? "pending" : "mine";
export const inView = (c: Custody) => c !== "outOfScope" && c !== "na";
export const emptyArchive = (): CompanyArchive => ({ added: [], removed: [], marks: {}, notes: {} });

export type ArchiveState =
  | { kind: "valid" }
  | { kind: "expiring"; days: number }
  | { kind: "expired"; days: number }
  | { kind: "needsUpdate" }
  | { kind: "noDate" }
  /** 5.4：有记录，但源文件不在数据文件夹里。 */
  | { kind: "fileMissing" }
  | { kind: "marked"; mark: ItemMark }
  | { kind: "missing" };

export function archiveStateLabel(s: ArchiveState): string {
  switch (s.kind) {
    case "valid": return "有效";
    case "expiring": return `${s.days} 天后到期`;
    case "expired": return `已过期 ${s.days} 天`;
    case "needsUpdate": return "需要更新";
    case "noDate": return "日期待核对";
    case "fileMissing": return "源文件不可用";
    case "marked": return itemMarkLabel[s.mark];
    case "missing": return "未归档";
  }
}
export const hasFile = (s: ArchiveState) =>
  s.kind === "valid" || s.kind === "expiring" || s.kind === "expired" || s.kind === "needsUpdate" || s.kind === "noDate" || s.kind === "fileMissing";
export const stateNeedsAttention = (s: ArchiveState) =>
  s.kind === "expiring" || s.kind === "expired" || s.kind === "needsUpdate" || s.kind === "noDate" || s.kind === "fileMissing";
export const isNotApplicable = (s: ArchiveState) => s.kind === "marked" && s.mark === "notApplicable";
/** 有现行文件。 */
export const isHeld = (s: ArchiveState) => hasFile(s);
/** 没有现行文件。是否算“缺件”还要看保管范围（只有“我负责”才算）。 */
export const isMissing = (s: ArchiveState) => !hasFile(s);
/**
 * 5.3 完整度口径：只算“我负责”的条目。held = 我负责且已归档；total = 我负责的条目数。
 * 中介保管、待确认单独计数；不在范围 / 不适用不计。configured = 是否设置过范围（没设置时界面显示“未配置材料范围”）。
 */
export function archiveCounts(items: { state: ArchiveState; custody?: Custody; others?: unknown[] }[], configured = true) {
  const c = (i: { custody?: Custody }) => i.custody ?? "mine";
  const mine = items.filter((i) => c(i) === "mine");
  return {
    held: mine.filter((i) => hasFile(i.state) && i.state.kind !== "fileMissing").length,
    total: mine.length,
    missing: mine.filter((i) => !hasFile(i.state) || i.state.kind === "fileMissing").length,
    agent: items.filter((i) => c(i) === "agent").length,
    pending: items.filter((i) => c(i) === "pending").length,
    attention: items.filter((i) => inView(c(i)) && stateNeedsAttention(i.state)).length,
    /** 有文件的条目数（类）。 */
    files: items.filter((i) => hasFile(i.state)).length,
    /** 现行文件份数（同类多份逐份计）。 */
    docs: items.filter((i) => hasFile(i.state)).reduce((n, i) => n + 1 + (i.others?.length ?? 0), 0),
    notApplicable: items.filter((i) => !inView(c(i))).length,
    configured,
  };
}
/** 完整度：未配置或没有“我负责”的条目时返回 null（界面不显示百分比）。 */
export const completeness = (n: { held: number; total: number; configured: boolean }) => (n.configured && n.total ? n.held / n.total : null);

export interface ArchiveItem {
  typeID: string;
  type?: DocumentType;
  document?: Document;
  /** 被替代的旧版本数（只有存在替代关系的才算旧版）。 */
  olderVersions: number;
  /** 同时现行的同类文件还有几份（不是旧版，例如不同股份类别的两份名册）。 */
  copies: number;
  /** 当前这份之外的同类现行文件。 */
  others: Document[];
  state: ArchiveState;
  note: string;
  isExtra: boolean;
  /** 5.3 保管范围；explicit = 用户明确设置过（含旧标记迁移）。 */
  custody: Custody;
  explicit: boolean;
  /** 法域模板建议的条目（法定应有）。 */
  suggested: boolean;
}
export const archiveItemName = (i: ArchiveItem) => i.type?.name ?? "未知条目";

// MARK: 补发请求

export type DocumentRequestStatus = "open" | "received" | "cancelled";
export interface DocumentRequest {
  id: string;
  owner: NodeRef;
  typeIDs: string[];
  partyID?: string;
  createdAt: Timestamp;
  followUpOn: Day;
  status: DocumentRequestStatus;
  receivedDocumentIDs: string[];
  receivedTypeIDs?: string[];
  note: string;
  nudgedCount?: number;
}
export const pendingTypeIDs = (r: DocumentRequest) => {
  const got = new Set(r.receivedTypeIDs ?? []);
  return r.typeIDs.filter((t) => !got.has(t));
};

// MARK: 品牌

export interface CorporateGroup {
  id: string;
  name: string;
  tops: NodeRef[];
  extraCompanyIDs: string[];
  excludedCompanyIDs?: string[];
  notes: string;
  iconFileName?: string;
  /** Charter 4：品牌色标。 */
  color?: string;
}
/** 品牌颜色（5.3）：不含红、琥珀、绿——这三种只表示状态（过期、快到期、正常），避免把品牌误读成风险。 */
// beta.31（规范 20）：按正常视觉和红色 / 绿色 / 蓝色三种色弱模拟，任意两色 ΔE ≥ 10.9（原来最低 5.2）；第一色不变
export const brandPalette = [
  "#4F7CF7", "#248580", "#3AA0C9", "#B05CD6", "#2F4FB5", "#D159B0",
  "#3A2CB4", "#8E4E8A", "#8A6D4E", "#534898", "#4E3874", "#6F2E5A",
];
/** 看起来像状态色（饱和的红、橙、黄、绿）的颜色。 */
export function isStatusLike(hex: string): boolean {
  if (!isHexColor(hex)) return false;
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (d < 0.0001) return false;
  const s = d / (1 - Math.abs(2 * l - 1));
  if (s < 0.35) return false;
  let h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return h < 65 || h >= 330 || (h >= 75 && h < 172);
}
export const isHexColor = (s: string) => /^#[0-9a-fA-F]{6}$/.test(s);

export interface GroupRow {
  companyID: string;
  depth: number;
  parent?: NodeRef;
  percent?: number;
  viaNominee: boolean;
  unconnected: boolean;
}

/** 中文句子里夹英文名称时，在两侧补空格。 */
export function latinPad(s: string): string {
  if (!s) return s;
  const isLatin = (ch: string) => /[A-Za-z0-9.]/.test(ch);
  return (isLatin(s[0]) ? " " : "") + s + (isLatin(s[s.length - 1]) ? " " : "");
}

/** 只在一侧补空格：名称前面紧挨着中文、后面是标点或句末时用 latinPadStart，反之用 latinPadEnd。 */
export function latinPadStart(s: string): string { return s && /[A-Za-z0-9.]/.test(s[0]) ? " " + s : s; }
export function latinPadEnd(s: string): string { return s && /[A-Za-z0-9.]/.test(s[s.length - 1]) ? s + " " : s; }

/** 5.6：列表里文件的主名称。 */
export function documentLabel(d: Pick<Document, "title" | "originalFileName">, typeName?: string): string {
  const t = d.title?.trim();
  if (t) return t;
  const f = (d.originalFileName ?? "").trim().replace(/\.[A-Za-z0-9]{1,5}$/, "");
  // 早期版本把原文件名存成内部 UUID，这种名字对人没有意义，退回类型名。
  const opaque = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(f);
  return (!opaque && f) || typeName || "未命名文件";
}

/** beta.20：持股或任职“有依据”——附了依据文件；4.3 及以前手动标过已核实的旧记录也算。界面不再单独显示“核实”。 */
export const hasBasis = (x: { evidence?: unknown; verified?: boolean }) => !!x.evidence || !!x.verified;
