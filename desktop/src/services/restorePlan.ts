// 预检只读取 ZIP。所有路径和记录确认可用后，才允许创建快照、替换档案。
import type JSZip from "jszip";
import type { Platform } from "../platform/platform";
import { collections } from "../domain/folder";
import { planRestoreNames } from "../domain/restoreNames";

const ARRAY_FILES = new Set<string>(collections.filter(x => x !== "settings"));
/** 检查一份数据文件的结构：集合必须是对象数组，设置必须是对象。 */
export function checkDataFile(name: string, value: unknown): string | null {
  const base = name.replace(/\.json$/, "");
  // 在大小写不敏感的磁盘上，Documents.json 也会被当作 documents.json 读取。
  if (collections.some(key => key === base.toLowerCase() && key !== base)) return `${name} 的集合名称大小写不匹配`;
  if (ARRAY_FILES.has(base)) return Array.isArray(value) && value.every((x) => x && typeof x === "object" && !Array.isArray(x)) ? null : `${name} 内容不完整`;
  if (base === "settings") return value && typeof value === "object" && !Array.isArray(value) ? null : `${name} 内容不完整`;
  return null;
}

/** 仅排除 Finder 的辅助文件。JSZip 会规范化路径，不能让规范化后的名字通过豁免。 */
export function finderMetadata(entry: JSZip.JSZipObject): boolean {
  const { name, unsafeOriginalName } = entry;
  if (unsafeOriginalName !== undefined && unsafeOriginalName !== name) return false;
  const parts = name.split("/");
  if (parts.some(x => !x || x === "." || x === ".." || x.includes("\0") ||
    x.split("\\").some(part => part === ".." || part === "."))) return false;
  const leaf = parts.at(-1)!;
  if (parts[0] === "__MACOSX") return leaf === ".DS_Store" || /^\._.+/.test(leaf);
  return leaf === ".DS_Store" && (parts.length === 1 || /^(data|files|group-icons|inbox|trash)$/.test(parts[0]));
}

type Row = Record<string, unknown>;
interface Reference { name: string; update: (target: string) => void }

/** 旧 Windows 可能在记录里写入 Ltd.，而枚举磁盘时只得到 Ltd。只匹配唯一、未被其他记录引用的实体。 */
function windowsAliases(entries: Set<string>, documents: Reference[]) {
  const byDiskName = new Map<string, string | null>();
  for (const { name } of documents) {
    const disk = name.replace(/[. ]+\//g, "/");
    if (!entries.has(disk)) continue;
    const seen = byDiskName.get(disk);
    byDiskName.set(disk, seen === undefined || seen === name ? name : null);
  }
  const aliases = new Map<string, string>();
  for (const [disk, name] of byDiskName) {
    if (name && !entries.has(name)) aliases.set(name, disk);
  }
  return aliases;
}

/** 废纸篓的原位置可能没有 ZIP 条目。仅登记应用会再次读取或写入的相对路径。 */
function collectReferences(file: string, value: unknown, refs: Reference[]) {
  if (!["documents.json", "inbox.json", "trash.json", "groups.json"].includes(file)) return;
  const invalid = () => new Error(`备份里的 ${file} 含有不安全的文件路径，已拒绝恢复。`);
  function add(row: Row, key: string, prefix: string) {
    const name = row[key];
    if (typeof name !== "string" || !name.startsWith(prefix)) throw invalid();
    refs.push({ name, update: target => {
      // 清理废纸篓会按记录 ID 删除目录，不能让目录与 ID 脱节。
      if (!target.startsWith(prefix)) throw invalid();
      row[key] = target;
    } });
  }
  for (const row of value as Row[]) {
    switch (file) {
      case "documents.json": add(row, "filePath", "files/"); break;
      case "inbox.json": add(row, "path", "inbox/"); break;
      case "groups.json": {
        const icon = row.iconFileName;
        if (icon == null || icon === "") break;
        if (typeof icon !== "string" || icon.includes("/")) throw invalid();
        refs.push({ name: "group-icons/" + icon, update: target => { row.iconFileName = target.slice("group-icons/".length); } });
        break;
      }
      case "trash.json": {
        const { id, kind } = row;
        if (typeof id !== "string" || !id || /[\\/]/.test(id) || (kind !== "document" && kind !== "inbox")) throw invalid();
        add(row, "path", `trash/${id}/`);
        const doc = kind === "document";
        const nested = row[kind];
        if (!nested || typeof nested !== "object" || Array.isArray(nested)) throw invalid();
        add(row, "originalPath", doc ? "files/" : "inbox/");
        add(nested as Row, doc ? "filePath" : "path", doc ? "files/" : "inbox/");
        break;
      }
    }
  }
}

export async function prepareRestore(zip: JSZip, os: Platform["os"], damaged: string[]) {
  const entries = Object.values(zip.files).filter(e => !e.dir && !finderMetadata(e));
  if (entries.some(e => (e.unsafeOriginalName ?? e.name) !== e.name)) {
    throw new Error("这份备份含有不安全的文件路径，已拒绝恢复。");
  }
  const data = [];
  const names = new Set(entries.map(e => e.name));
  for (const entry of entries) {
    if (!/^data\/[^/]+\.json$/.test(entry.name)) continue;
    const name = entry.name.slice(5);
    const text = await entry.async("string");
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new Error(`备份里的 ${entry.name} 已损坏，没有恢复。`); }
    const why = checkDataFile(name, value);
    if (why) throw new Error(`这份备份里的 ${why}，无法载入，没有恢复。`);
    const refs: Reference[] = [];
    collectReferences(name, value, refs);
    data.push({ name, text, value, refs });
  }
  if (!data.some(x => x.name === "companies.json")) throw new Error("这份备份缺少公司数据（companies.json），没有恢复。");

  const docs = data.find(x => x.name === "documents.json");
  const aliases = os === "windows" && docs ? windowsAliases(names, docs.refs) : new Map<string, string>();
  for (const { refs } of data) for (const ref of refs) if (!aliases.has(ref.name)) names.add(ref.name);
  const { map, bad } = planRestoreNames([...names], os);
  if (bad.length) throw new Error(`这份备份含有不安全的文件路径（共 ${bad.length} 个），已拒绝恢复。`);
  const dataFiles = data.map(({ name, text, value, refs }) => {
    let changed = false;
    for (const ref of refs) {
      const target = map.get(aliases.get(ref.name) ?? ref.name)!;
      if (ref.name !== target) { ref.update(target); changed = true; }
    }
    return { name, text: changed ? JSON.stringify(value, null, 2) : text };
  });

  const template = zip.file("templates.json");
  const tplText = template && await template.async("string");
  if (tplText !== null) {
    try {
      const value = JSON.parse(tplText);
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error();
    } catch { throw new Error("备份里的 templates.json 已损坏，没有恢复。"); }
  }

  const skip = new Set(damaged);
  const files = entries.filter(e => /^(files|group-icons|inbox|trash)\//.test(e.name) && !skip.has(e.name))
    .map(entry => ({ entry, target: map.get(entry.name)! }));
  const renamed = files.filter(x => x.entry.name !== x.target).length;
  return { dataFiles, files, tplText, renamed };
}
