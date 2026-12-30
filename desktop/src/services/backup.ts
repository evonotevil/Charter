// 档案备份：把整个数据文件夹（档案记录、模板库、归档文件、品牌图标）打成一个 ZIP，
// 可以存到别处，或在另一台电脑、另一个数据文件夹里恢复。和“配置”不同，备份包含公司、品牌、人员和文件。

import type JSZip from "jszip";
import { platform } from "../platform/platform";
import { writeZip } from "./files";
import { type DataSnapshot, FORMAT_VERSION, restoreSnapshot } from "../domain/folder";
import type { Store } from "../state/store";
import { flagLostDates, normAppointment, normChange, normCompany, normDocument, normGroup, normHolding, normParty, normPerson, normRecord, normRequest } from "../domain/normalize";

const MANIFEST = "charter-backup.json";

export interface BackupInfo {
  exportedAt: string;
  format: number;
  companies: number; groups: number; people: number; documents: number; files: number;
}

async function walk(dir: string, rel: string[], out: { rel: string[]; full: string }[]) {
  const p = platform();
  if (!(await p.stat(dir)).exists) return;
  for (const e of await p.listDir(dir)) {
    if (e.name.startsWith(".") || e.name === "Thumbs.db" || e.name === "desktop.ini") continue;
    const full = p.join(dir, e.name);
    if (e.isDir) await walk(full, [...rel, e.name], out);
    else out.push({ rel: [...rel, e.name], full });
  }
}

/** 导出备份，返回包含的内容统计。 */
export const BACKUP_EXT = "charter-backup";
/** 当前平台能否导出加密备份 */
export const canEncryptBackup = () => !!platform().encryptBackup && !!platform().zipFiles;

/** beta.25：给了密码就先打包到临时文件，再流式加密写到目标位置。 */
export async function exportBackup(s: Store, path: string, onProgress?: (done: number, total: number) => void, password?: string): Promise<BackupInfo> {
  const p = platform();
  if (!password) return exportPlain(s, path, onProgress);
  if (!p.encryptBackup) throw new Error("这个版本不支持加密备份");
  const tmp = p.join(await p.tempDir(), `charter-backup-${Date.now()}.zip`);
  try { const info = await exportPlain(s, tmp, onProgress); await p.encryptBackup(tmp, path, password); return info; }
  finally { await p.removeFile(tmp).catch(() => {}); }
}

async function exportPlain(s: Store, path: string, onProgress?: (done: number, total: number) => void): Promise<BackupInfo> {
  // 5.5.5：有保存失败的修改时不导出（否则备份里是旧数据却显示成功）
  if (!(await s.ensureSaved("导出备份"))) throw new Error(`有修改还没保存到数据文件夹（${s.unsavedLabels.join("、")}），没有导出备份。`);
  const p = platform();
  const f = s.folder;
  const data: { rel: string[]; full: string }[] = [];
  await walk(f.dataDir, ["data"], data);
  const files0: { rel: string[]; full: string }[] = [];
  await walk(f.filesDir, ["files"], files0);
  await walk(f.groupIconsDir, ["group-icons"], files0);
  // 5.5.5：待整理和废纸篓的文件跟记录一起备份
  await walk(platform().join(f.root, "inbox"), ["inbox"], files0);
  await walk(platform().join(f.root, "trash"), ["trash"], files0);
  // 5.3.3：桌面端流式打包，不把全部材料读进内存
  if (p.zipFiles) {
    const d0 = s.data;
    const info0: BackupInfo = {
      exportedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), format: FORMAT_VERSION,
      companies: d0.companies.length, groups: d0.groups.length, people: d0.people.length, documents: d0.documents.length,
      files: files0.filter((x) => x.rel[0] === "files").length,
    };
    const list: ({ name: string; path: string } | { name: string; text: string })[] = [
      { name: MANIFEST, text: JSON.stringify({ app: "Charter", ...info0 }, null, 2) },
      ...data.filter((x) => x.rel[x.rel.length - 1].endsWith(".json")).map((x) => ({ name: x.rel.join("/"), path: x.full })),
      ...((await p.stat(f.templatesFile)).exists ? [{ name: "templates.json", path: f.templatesFile }] : []),
      ...files0.map((x) => ({ name: x.rel.join("/"), path: x.full })),
    ];
    onProgress?.(0, list.length);
    await p.zipFiles(path, list);
    onProgress?.(list.length, list.length);
    return info0;
  }
  const entries: { path: string; data: Uint8Array }[] = [];
  for (const x of data.filter((x) => x.rel[x.rel.length - 1].endsWith(".json"))) entries.push({ path: x.rel.join("/"), data: await p.readBytes(x.full) });
  if ((await p.stat(f.templatesFile)).exists) entries.push({ path: "templates.json", data: await p.readBytes(f.templatesFile) });
  const files: { rel: string[]; full: string }[] = [];
  await walk(f.filesDir, ["files"], files);
  await walk(f.groupIconsDir, ["group-icons"], files);
  await walk(p.join(f.root, "inbox"), ["inbox"], files);
  await walk(p.join(f.root, "trash"), ["trash"], files);
  for (const x of files) {
    try { entries.push({ path: x.rel.join("/"), data: await p.readBytes(x.full) }); }
    catch (e) { throw new Error(`读取“${x.rel.slice(1).join("/")}”时出错（${e instanceof Error ? e.message : String(e)}）`); }
  }
  const d = s.data;
  const info: BackupInfo = {
    exportedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"), format: FORMAT_VERSION,
    companies: d.companies.length, groups: d.groups.length, people: d.people.length, documents: d.documents.length,
    files: files.filter((x) => x.rel[0] === "files").length,
  };
  entries.unshift({ path: MANIFEST, data: new TextEncoder().encode(JSON.stringify({ app: "Charter", ...info }, null, 2)) });
  const zip = await writeZip(entries, onProgress);
  try { await p.writeBytes(path, zip); }
  catch (e) { throw new Error(`写入备份文件时出错（${e instanceof Error ? e.message : String(e)}，大小 ${(zip.byteLength / 1048576).toFixed(1)} MB）`); }
  return info;
}

/**
 * 5.5.5：备份条目路径必须是相对、无“..”，并且只能落在这些目录里。
 * ZIP 固定用“/”分隔。反斜杠在 Windows 是路径分隔符，必须拒绝；在 macOS/Linux
 * 是合法的文件名字符，旧版 Charter 也会把这样的本机文件名原样写进备份。
 */
const ROOTS = new Set(["data", "files", "group-icons", "inbox", "trash"]);
export function safeEntryName(name: string, os: "mac" | "windows" | "linux" | "web" = "windows"): boolean {
  const backslashIsLiteral = os === "mac" || os === "linux";
  if (!name || (!backslashIsLiteral && name.includes("\\")) || name.includes("\0") || /^[a-zA-Z]:/.test(name) || name.startsWith("/")) return false;
  const parts = name.split("/");
  if (parts.some((x) => !x || x === ".." || x === "." || x.includes(":"))) return false;
  return name === MANIFEST || name === "templates.json" || (parts.length >= 2 && ROOTS.has(parts[0]));
}
const WIN_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;
/** 5.6.1：把一段文件名改成这台电脑能存的名字。Windows 不允许 \ : * ? " < > | 、控制字符和 CON 等保留名。 */
function portableSegment(seg: string, os: string): string {
  if (os !== "windows") return seg;
  // 结尾的点和空格不改：Charter 在 Windows 上建的“XX Pte. Ltd.”文件夹也是这样，读写路径一致
  let out = seg.replace(/[\\:*?"<>|\u0000-\u001f]/g, "-");
  if (WIN_RESERVED.test(out)) out = `_${out}`;
  return out;
}
/**
 * 5.6.1：给备份里的每个文件定恢复到这台电脑上的名字。
 * 在 Mac 上合法、在 Windows 上不能用的名字（例如文件名里带 \）会被改成可用的名字，而不是整份拒绝；
 * 真正想跳出数据文件夹的路径（..、绝对路径、盘符）仍然返回 null。
 */
export function portableEntryName(name: string, os: "mac" | "windows" | "linux" | "web" = "windows"): string | null {
  if (!name || name.includes("\0") || /^[a-zA-Z]:/.test(name) || name.startsWith("/") || name.startsWith("\\")) return null;
  const parts = name.split("/");
  if (parts.some((x) => !x || x === ".." || x === ".")) return null;
  // 在 Windows 上 \ 也会被当作分隔符：按它拆开后任何一段是 .. 或 . 都算越界
  if (os === "windows" && parts.some((x) => x.split("\\").some((y) => y === ".." || y === "."))) return null;
  if (!(name === MANIFEST || name === "templates.json" || (parts.length >= 2 && ROOTS.has(parts[0])))) return null;
  if (parts[0] === "data" || name === MANIFEST || name === "templates.json") return safeEntryName(name, os) ? name : null;
  return [parts[0], ...parts.slice(1).map((x) => portableSegment(x, os))].join("/");
}
/** 5.6.1：给整份备份定恢复名；改名后撞名（Windows 不分大小写）时加 (2)、(3)。 */
export function planRestoreNames(names: string[], os: "mac" | "windows" | "linux" | "web"): { map: Map<string, string>; bad: string[] } {
  const map = new Map<string, string>(), bad: string[] = [], used = new Set<string>();
  const key = (x: string) => (os === "windows" || os === "mac" ? x.toLowerCase() : x);
  for (const n of names) if (portableEntryName(n, os) === n) used.add(key(n));
  for (const n of names) {
    const target = portableEntryName(n, os);
    if (target === null) { bad.push(n); continue; }
    if (target === n) { map.set(n, n); continue; }
    let t = target, i = 2;
    const dot = target.lastIndexOf("."), slash = target.lastIndexOf("/");
    const [base, ext] = dot > slash ? [target.slice(0, dot), target.slice(dot)] : [target, ""];
    while (used.has(key(t))) t = `${base} (${i++})${ext}`;
    used.add(key(t)); map.set(n, t);
  }
  return { map, bad };
}
/** 把档案记录 JSON 里指向旧名字的路径换成新名字。 */
export function renamePathsInJSON(text: string, renames: [string, string][]): string {
  if (!renames.length) return text;
  const v = JSON.parse(text) as unknown;
  const table = new Map(renames);
  const fix = (x: unknown): unknown => {
    if (typeof x === "string") return table.get(x) ?? x;
    if (Array.isArray(x)) return x.map(fix);
    if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, y]) => [k, fix(y)]));
    return x;
  };
  return JSON.stringify(fix(v), null, 2);
}
const ARRAY_FILES = new Set(["companies", "people", "holdings", "appointments", "parties", "documents", "obligations", "changes", "groups", "requests", "inbox", "trash", "sends"]);
/** 检查一份数据文件的结构：集合必须是对象数组，设置必须是对象。 */
export function checkDataFile(name: string, value: unknown): string | null {
  const base = name.replace(/\.json$/, "");
  if (ARRAY_FILES.has(base)) return Array.isArray(value) && value.every((x) => x && typeof x === "object" && !Array.isArray(x)) ? null : `${name} 内容不完整`;
  if (base === "settings") return value && typeof value === "object" && !Array.isArray(value) ? null : `${name} 内容不完整`;
  return null;
}

export interface OpenedBackup { info: BackupInfo; zip: JSZip; encrypted: boolean; /** beta.31：校验值不对的归档文件（记录本身完好） */ damaged: string[] }

// beta.31：逐个文件比对 ZIP 里记下的 CRC32，找出损坏的是哪几份
const CRC_TABLE = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
export function crc32(data: Uint8Array): number { let c = 0xffffffff; for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
async function damagedEntries(zip: JSZip): Promise<string[]> {
  const out: string[] = [];
  for (const e of Object.values(zip.files)) {
    if (e.dir) continue;
    const expected = (e as unknown as { _data?: { crc32?: number } })._data?.crc32;
    try { const d = await e.async("uint8array"); if (typeof expected === "number" && crc32(d) !== expected >>> 0) out.push(e.name); }
    catch { out.push(e.name); }
  }
  return out;
}

/** beta.31（Figma「备份加密」② 预览 + 差异）：备份和当前数据的差别 */
export interface BackupDiff { backupOnly: string[]; currentOnly: string[]; changed: number; backupDocs: number; currentDocs: number }
export async function diffBackup(s: Store, b: OpenedBackup): Promise<BackupDiff> {
  const read = async (name: string): Promise<Record<string, unknown>[]> => { const f = b.zip.file(`data/${name}.json`); if (!f) return []; try { const v = JSON.parse(await f.async("string")); return Array.isArray(v) ? v : []; } catch { return []; } };
  // rc.10（P1-6）：两边先按读档时的同一套规则补全字段，再按各类记录的真实主键比对（申报记录按 key）。
  // 只在内存里的显示标记（fromNeedsReview）不参与比较。
  type Spec = [file: string, cur: Record<string, unknown>[], norm: (r: any) => unknown, key: (r: any) => string];
  const id = (r: { id: string }) => r.id;
  const specs: Spec[] = [
    ["companies", s.data.companies as never, normCompany, id], ["people", s.data.people as never, normPerson, id],
    ["holdings", s.data.holdings as never, (r) => flagLostDates([normHolding(r)])[0], id], ["appointments", s.data.appointments as never, (r) => flagLostDates([normAppointment(r)])[0], id],
    ["parties", s.data.parties as never, normParty, id], ["documents", s.data.documents as never, normDocument, id],
    ["obligations", s.data.records as never, normRecord, (r: { key: string }) => r.key], ["changes", s.data.changes as never, normChange, id],
    ["groups", s.data.groups as never, normGroup, id], ["requests", s.data.requests as never, normRequest, id],
  ];
  const canon = (v: unknown): string => JSON.stringify(v, (k, x) => (k === "fromNeedsReview" ? undefined : x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).filter(([, y]) => y !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))) : x));
  let changed = 0;
  for (const [file, cur, norm, key] of specs) {
    const now = new Map(cur.map((x) => [key(x), canon(x)]));
    for (const raw of await read(file)) { const x = norm(raw); const c = now.get(key(x)); if (c !== undefined && c !== canon(x)) changed++; }
  }
  const bc = (await read("companies")).map(normCompany), cur = s.data.companies;
  const bIDs = new Set(bc.map((x) => x.id)), cIDs = new Set(cur.map((x) => x.id));
  const bd = await read("documents");
  return { backupOnly: bc.filter((x) => !cIDs.has(x.id)).map((x) => x.name || "未命名"), currentOnly: cur.filter((x) => !bIDs.has(x.id)).map((x) => x.name), changed, backupDocs: bd.length, currentDocs: s.data.documents.length };
}

/** beta.25：加密备份需要密码。界面据此弹出输入密码窗口，或在密码不对时行内提示。 */
export class BackupPasswordError extends Error {
  constructor(public reason: "need" | "bad") { super(reason === "need" ? "这份备份已加密，需要密码。" : "密码不对，再试一次。大小写也要一致。"); }
}
export const isEncryptedBackupFile = async (path: string) => !!(await platform().isEncryptedBackup?.(path).catch(() => false));

/** 读取并检查备份文件。加密备份先解密到临时文件（校验通过才会生成），再按普通备份读取。 */
export async function readBackup(path: string, password?: string): Promise<OpenedBackup> {
  const p = platform();
  let zip: JSZip;
  let source = path, tmp: string | null = null;
  const encrypted = await isEncryptedBackupFile(path);
  if (encrypted) {
    if (!password) throw new BackupPasswordError("need");
    tmp = p.join(await p.tempDir(), `charter-restore-${Date.now()}.zip`);
    const r = await p.decryptBackup!(path, tmp, password);
    if (r === "bad-password") throw new BackupPasswordError("bad");
    if (r === "damaged") throw new Error("这份备份已损坏：内容和导出时不一致，可能是拷贝中断或被修改过。当前数据未改动，请换一份备份。");
    if (r === "not-backup") throw new Error("这不是有效的 Charter 备份。文件可能没下载完整，或者不是 Charter 导出的。");
    source = tmp;
  }
  const { default: Zip } = await import("jszip");
  try { zip = await Zip.loadAsync(await p.readBytes(source)); }
  catch { throw new Error("这个文件不是 Charter 备份，或者已经损坏。请选择用“导出备份…”生成的文件。"); }
  finally { if (tmp) await p.removeFile(tmp).catch(() => {}); }
  const m = zip.file(MANIFEST);
  if (!m) {
    if (zip.file("templates.json") && !zip.file(/^data\//).length) throw new Error("这个文件不是 Charter 备份。");
    throw new Error("这个文件不是 Charter 备份，或者已经损坏。请选择用“导出备份…”生成的 ZIP 文件。");
  }
  let info: BackupInfo;
  try { info = JSON.parse(await m.async("string")); } catch { throw new Error("备份文件的说明信息已损坏，无法恢复。"); }
  if (info.format > FORMAT_VERSION) throw new Error("这份备份来自更新版本的 Charter。请先把这台电脑上的 Charter 升级到最新版本再恢复。");
  if (!zip.file(/^data\/.+\.json$/).length) throw new Error("备份里没有档案记录，无法恢复。");
  const damaged = await damagedEntries(zip);
  // 档案记录、模板或说明损坏就不能恢复；只有归档文件损坏时可以“只恢复完好的部分”
  const vital = damaged.filter((n) => n === MANIFEST || n === "templates.json" || n.startsWith("data/"));
  if (vital.length) throw new Error(`这份备份的档案记录已损坏（${vital[0]}${vital.length > 1 ? ` 等 ${vital.length} 个` : ""}），无法恢复。当前数据未改动，请换一份备份。`);
  return { info, zip, encrypted, damaged };
}

/** 用备份替换当前数据文件夹的档案。先给当前状态做快照，失败时当前数据不受影响。 */
export async function restoreBackup(s: Store, b: OpenedBackup) {
  const skip = new Set(b.damaged ?? []);
  if (s.isImporting) { s.setError("文件正在归档，请完成后再恢复备份。"); return; }
  if (s.isLoading) return;
  const p = platform();
  const f = s.folder;
  // 先把备份全部读进内存并校验路径和结构，确认完好后才动数据文件夹。
  // JSZip 会把含“..”的名字规范化后放进 name；安全判断必须读取原始名字，不能只检查规范化结果。
  const entries = Object.values(b.zip.files).filter((entry) => !entry.dir);
  const normalized = entries.filter((entry) => (entry.unsafeOriginalName ?? entry.name) !== entry.name).map((entry) => entry.unsafeOriginalName ?? entry.name);
  // 5.6.1：Mac 上合法但这台电脑存不了的文件名（例如带 \）改名恢复，记录里的路径一起改
  const plan = planRestoreNames(entries.map((entry) => entry.name), p.os);
  const bad = [...normalized, ...plan.bad];
  const renames = [...plan.map].filter(([a, c]) => a !== c);
  const target = (name: string) => plan.map.get(name) ?? name;
  if (bad.length) { s.setError(`这份备份含有不安全的文件路径（${bad[0]}${bad.length > 1 ? ` 等 ${bad.length} 个` : ""}），已拒绝恢复。当前数据未改动。`); return; }
  const dataFiles: { name: string; text: string }[] = [];
  for (const e of b.zip.file(/^data\/[^/]+\.json$/)) {
    const text = await e.async("string");
    let v: unknown;
    try { v = JSON.parse(text); } catch { s.setError(`备份里的 ${e.name} 已损坏，没有恢复。当前数据未改动。`); return; }
    const why = checkDataFile(e.name.slice(5), v);
    if (why) { s.setError(`这份备份里的 ${why}，无法载入，没有恢复。当前数据未改动。`); return; }
    dataFiles.push({ name: e.name.slice(5), text: renamePathsInJSON(text, renames) });
  }
  if (!dataFiles.some((x) => x.name === "companies.json")) { s.setError("这份备份缺少公司数据（companies.json），没有恢复。当前数据未改动。"); return; }
  let snap: DataSnapshot | null = null, overwritten = 0;
  const tpl = b.zip.file("templates.json");
  const tplText = tpl ? await tpl.async("string") : null;
  try {
    if (!s.loadFailed && !(await s.ensureSaved("恢复备份"))) return;
    if (!s.loadFailed) {
      snap = await s.createSnapshot("恢复备份前");
      // 5.5.5：会被覆盖的归档文件也存进这份快照，从快照恢复时放回
      for (const e of b.zip.file(/^(files|group-icons|inbox|trash)\//)) {
        const parts = target(e.name).split("/"), dest = p.join(f.root, ...parts);
        if ((await p.stat(dest)).exists) {
          const keep = p.join(snap.folder, "overwritten", ...parts);
          await p.mkdirs(p.join(snap.folder, "overwritten", ...parts.slice(0, -1)));
          await p.copyFile(dest, keep); overwritten++;
        }
      }
    }
  } catch (e) {
    s.setError(`恢复前的快照没有写成，没有恢复：${(e instanceof Error ? e.message : String(e))}。请确认数据文件夹可写入后重试。`);
    return;
  }
  try {
    await f.prepare();
    const names = new Set(dataFiles.map((x) => x.name));
    for (const x of dataFiles) await p.writeText(p.join(f.dataDir, x.name), x.text);
    for (const e of await p.listDir(f.dataDir)) {
      if (!e.isDir && e.name.endsWith(".json") && !names.has(e.name)) await p.removeFile(p.join(f.dataDir, e.name));
    }
    if (tplText) await p.writeText(f.templatesFile, tplText);
    for (const e of b.zip.file(/^(files|group-icons|inbox|trash)\//)) {
      if (skip.has(e.name)) continue; // beta.31：损坏的文件不写入，原位置保留现有文件（如果有）
      const dest = p.join(f.root, ...target(e.name).split("/"));
      if (!dest.startsWith(f.root)) throw new Error(`不安全的文件路径：${e.name}`);
      await p.writeBytes(dest, await e.async("uint8array"));
    }
  } catch (e) {
    await s.load(true);
    s.setError(`恢复没有完成：${(e instanceof Error ? e.message : String(e))}。可以在“备份与配置”里用“恢复备份前”的快照回到原来的状态。`);
    return;
  }
  await s.load(true);
  if (s.loadFailed) {
    // 5.5.5：载入失败就回到恢复前，不显示成功
    if (snap) { try { await restoreSnapshot(snap, f); await s.load(true); } catch { /* 下面报错 */ } }
    s.setError("备份写入后无法载入，已回到恢复前的状态。这份备份可能来自不兼容的版本或已损坏。");
    return;
  }
  // 旧版备份没有待整理和废纸篓的文件：去掉指向不存在文件的记录
  const dropped = await dropDanglingLifecycle(s);
  s.onDataCleared?.();
  s.showToast(`已从备份恢复：${b.info.companies} 家公司、${b.info.documents} 份文件。${renames.length ? `${renames.length} 个文件名这台电脑不支持，已改名保存。` : ""}${overwritten ? `恢复前会被覆盖的 ${overwritten} 个文件已存进快照。` : ""}${dropped ? `另有 ${dropped} 条待整理或废纸篓记录找不到文件，已略过。` : ""}`);
}

async function dropDanglingLifecycle(s: Store): Promise<number> {
  const p = platform();
  const inbox = [], trash = [];
  for (const i of s.data.inbox) if ((await p.stat(s.folder.abs(i.path))).exists) inbox.push(i);
  for (const e of s.data.trash) if ((await p.stat(s.folder.abs(e.path))).exists) trash.push(e);
  const n = s.data.inbox.length - inbox.length + s.data.trash.length - trash.length;
  if (n) { await s.persistCollections({ inbox, trash }); s.replace({ inbox, trash }); }
  return n;
}
