// 旧档案只读预检。适配器须提供无写入、无主动下载的查询，不初始化 Store 或升级模板。
// 现有 Electron 的 stat 只查元数据，syncStatus 查询系统同步状态。两者不保证原件
// 可读或远端一致，路径检查也不能识别符号链接。此服务不授予转换或覆盖权限。
import { collections } from "../domain/folder";
import { platform, type Platform, type SyncState } from "../platform/platform";
import { checkDataFile, safeEntryName } from "./backup";

type Reader = Pick<Platform, "os" | "join" | "stat" | "readText" | "syncStatus" | "treeInfo" | "freeSpace">;
type Collection = typeof collections[number];
type Source = Collection | "marker" | "templates" | "workspace";
type Row = Record<string, unknown>;
const object = (v: unknown): v is Row => !!v && typeof v === "object" && !Array.isArray(v);
const identifier = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;

export interface ArchiveIssue {
  code: "missing" | "unreadable" | "invalidJson" | "invalidShape" | "unsupportedVersion"
    | "duplicateKey" | "brokenReference" | "invalidPath" | "syncNotReady"
    | "cloudOnly" | "availabilityUnknown" | "spaceUnknown" | "insufficientSpace";
  source: Source;
  /** 从 0 开始的行号。只返回固定字段名，不记录路径、正文或平台错误原文。 */
  row?: number;
  field?: string;
}

export interface ArchivePreflight {
  status: "checked" | "incomplete" | "blocked";
  format: number | null;
  templateVersion: number | null;
  sync: SyncState["kind"];
  sourceBytes: number | null;
  availableBytes: number | null;
  counts: Partial<Record<Collection, number>>;
  issues: ArchiveIssue[];
}

/** checked 仅代表这一次探测通过。空间按一份目录副本估算，切换前仍须复核来源和实际预算。 */
export async function preflightArchive(root: string, { destination, io = platform() }: {
  destination?: string; io?: Reader;
} = {}): Promise<ArchivePreflight> {
  const report: ArchivePreflight = {
    status: "blocked", format: null, templateVersion: null, sync: "unknown",
    sourceBytes: null, availableBytes: null, counts: {}, issues: [],
  };
  const issue = (code: ArchiveIssue["code"], source: Source, row?: number, field?: string) =>
    report.issues.push({ code, source, row, field });

  if (!root.trim()) {
    issue("missing", "workspace");
    return report;
  }
  try { report.sync = (await io.syncStatus(root)).kind; } catch { /* 无法确认时停止 */ }
  if (report.sync !== "local" && report.sync !== "synced") {
    issue("syncNotReady", "workspace");
    return report;
  }

  // 云盘中的 JSON 也可能只是占位文件。在读取正文前确认目录已下载。
  async function probeTree() {
    const info = await io.treeInfo?.(root).catch(() => undefined);
    if (info && info.cloudOnly > 0) issue("cloudOnly", "workspace");
    else if (report.sync === "synced" && info?.cloudOnly !== 0) {
      issue("availabilityUnknown", "workspace");
      report.status = "incomplete";
    }
    if (info && Number.isFinite(info.bytes) && info.bytes >= 0) report.sourceBytes = info.bytes;
  }
  if (report.sync === "synced") await probeTree();
  if (report.issues.length) return report;

  async function read(source: Source, path: string, optional = false): Promise<unknown> {
    let text: string;
    try {
      const stat = await io.stat(path);
      if (stat.error || stat.isDir) throw new Error();
      if (!stat.exists) {
        if (!optional) issue("missing", source);
        return;
      }
      text = await io.readText(path);
    } catch { issue("unreadable", source); return; }
    try { return JSON.parse(text); } catch { issue("invalidJson", source); }
  }

  const marker = await read("marker", io.join(root, "charter.json"));
  if (marker === undefined) return report;
  if (!object(marker) || marker.app !== "Charter" || typeof marker.format !== "number" || !Number.isInteger(marker.format)) {
    issue("invalidShape", "marker");
    return report;
  }
  report.format = marker.format;
  if (marker.format !== 1) {
    issue("unsupportedVersion", "marker");
    return report;
  }

  if (report.sync === "local") await probeTree();
  if (report.issues.length) return report;
  try {
    const free = destination ? await io.freeSpace?.(destination) : null;
    if (free != null && Number.isFinite(free) && free >= 0) report.availableBytes = free;
  } catch { /* 不用源磁盘的空间代替目标磁盘 */ }
  if (report.sourceBytes === null || report.availableBytes === null) issue("spaceUnknown", "workspace");
  else if (report.availableBytes < report.sourceBytes) issue("insufficientSpace", "workspace");

  const templates = await read("templates", io.join(root, "templates.json"));
  if (templates === undefined) return report;
  if (!object(templates) || typeof templates.version !== "number" || !Number.isInteger(templates.version)) {
    issue("invalidShape", "templates");
    return report;
  }
  report.templateVersion = templates.version;
  if (templates.version < 1 || templates.version > 4) {
    issue("unsupportedVersion", "templates");
    return report;
  }
  for (const field of ["jurisdictions", "documentTypes", "rules", "packets"]) {
    const list = templates[field];
    const key = field === "jurisdictions" ? "code" : "id";
    if (!Array.isArray(list) || !list.every(r => object(r) && identifier(r[key]))) {
      issue("invalidShape", "templates", undefined, field);
    } else if (new Set(list.map(r => r[key])).size !== list.length) issue("duplicateKey", "templates", undefined, field);
  }

  // 旧版首次写入某个集合才创建文件。没有公司表时不能区分空档案和不完整的同步副本。
  const data = new Map<Collection, Row[]>();
  const keys = new Map<Collection, Set<string>>();
  for (const source of collections) {
    const value = await read(source, io.join(root, "data", source + ".json"), source !== "companies");
    if (value === undefined) continue;
    if (checkDataFile(source, value)) { issue("invalidShape", source); continue; }
    if (source === "settings") continue;
    const rows = value as Row[];
    data.set(source, rows);
    report.counts[source] = rows.length;
    const key = source === "obligations" ? "key" : "id";
    const seen = new Set<string>();
    keys.set(source, seen);
    rows.forEach((row, i) => {
      const id = row[key];
      if (!identifier(id)) issue("invalidShape", source, i, key);
      else if (seen.has(id)) issue("duplicateKey", source, i, key);
      else seen.add(id);
    });
  }

  const validNode = (node: unknown, allowFormer = false) => object(node) && identifier(node.id) &&
    (node.kind === "company" ? keys.get("companies")?.has(node.id) || (allowFormer && identifier(node.formerCompanyName))
      : node.kind === "person" && keys.get("people")?.has(node.id));
  for (const [source, rows] of data) {
    for (const [i, row] of rows.entries()) {
      const reference = (field: string, target: Collection) => {
        const id = row[field];
        if (!identifier(id) || !keys.get(target)?.has(id)) issue("brokenReference", source, i, field);
      };
      if (["appointments", "holdings", "obligations", "changes", "sends"].includes(source)) reference("companyID", "companies");
      if (source === "appointments") reference("personID", "people");
      if (source === "holdings" && !validNode(row.holder)) issue("brokenReference", source, i, "holder");
      if (source === "obligations" && row.receiptDocumentID != null) reference("receiptDocumentID", "documents");
      if (source === "documents" && !validNode(row.owner, true)) issue("brokenReference", source, i, "owner");

      // 原始导入路径和历史外发 ZIP 可在档案之外，预检不访问它们。只查副本的元数据。
      if (source !== "documents" && source !== "inbox" && source !== "trash") continue;
      const field = source === "documents" ? "filePath" : "path";
      const rel = row[field];
      const prefix = source === "documents" ? "files/" : source + "/";
      if (!identifier(rel) || !rel.startsWith(prefix) || !safeEntryName(rel, io.os)) {
        issue("invalidPath", source, i, field);
        continue;
      }
      try {
        const stat = await io.stat(io.join(root, ...rel.split("/")));
        if (stat.error || stat.isDir) issue("unreadable", source, i, field);
        else if (!stat.exists) issue("missing", source, i, field);
      } catch { issue("unreadable", source, i, field); }
    }
  }
  if (!report.issues.length) report.status = "checked";
  else if (report.issues.every(i => i.code === "spaceUnknown")) report.status = "incomplete";
  return report;
}
