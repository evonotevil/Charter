export const MANIFEST = "charter-backup.json";
type OS = "mac" | "windows" | "linux" | "web";
const ROOTS = new Set(["data", "files", "group-icons", "inbox", "trash"]);

/** 沿用档案路径校验。ZIP 固定用 / 分隔，Mac 和 Linux 上的反斜杠是文件名的一部分。 */
export function safeEntryName(name: string, os: OS = "windows"): boolean {
  const backslashIsLiteral = os === "mac" || os === "linux";
  if (!name || (!backslashIsLiteral && name.includes("\\")) || name.includes("\0") || /^[a-zA-Z]:/.test(name) || name.startsWith("/")) return false;
  const parts = name.split("/");
  if (parts.some(x => !x || x === ".." || x === "." || x.includes(":"))) return false;
  return name === MANIFEST || name === "templates.json" || (parts.length >= 2 && ROOTS.has(parts[0]));
}

const WIN_RESERVED = /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³]) *(?:\.|$)/i;

/** 只接受单段名称；不能安全映射的名称交由调用方拒绝或另选。 */
export function portableSegment(segment: string, os: OS = "windows"): string | null {
  if (!segment || segment.includes("/") || segment.includes("\0") || /^[.\s]+$/.test(segment)) return null;
  if (os !== "windows") return segment;
  // 先检查按 Windows 分隔符解释时的越界段，不能把它们替换成看似正常的名字。
  if (segment.includes("\\") && segment.split("\\").some(s => /^[.\s]+$/.test(s))) return null;
  const out = segment.replace(/[\\:*?"<>|\u0000-\u001f]/g, "-").replace(/[. ]+$/, "");
  return WIN_RESERVED.test(out) ? "_" + out : out;
}

/** 只转换归档材料。控制文件必须能在目标平台按原名读取。 */
export function portableEntryName(name: string, os: OS = "windows"): string | null {
  if (name === MANIFEST || name === "templates.json") return name;
  if (!name || name.includes("\0")) return null;
  const parts = name.split("/");
  if (parts.length < 2 || !ROOTS.has(parts[0]) || parts.some(s => !s || s === "." || s === "..")) return null;
  if (parts[0] === "data") {
    if (parts.length !== 2 || !/^.+\.json$/.test(parts[1]) || !safeEntryName(name, os)) return null;
    return portableSegment(parts[1], os) === parts[1] ? name : null;
  }
  if (os !== "windows") return name;
  for (let i = 1; i < parts.length; i++) {
    const segment = portableSegment(parts[i], os);
    if (segment === null) return null;
    parts[i] = segment;
  }
  return parts.join("/");
}

type Directory = Map<string, Segment>;
interface Segment { original: string; target: string; children?: Directory }

/** 同层文件与文件夹共用目标名。先预留合法原名，再按归档顺序分配未占用的序号。 */
function allocate(directory: Directory, key: (name: string) => string) {
  if (directory.size < 2) return;
  const used = new Map<string, Segment>();
  for (const segment of directory.values()) {
    const id = key(segment.target);
    if (segment.target === segment.original && !used.has(id)) used.set(id, segment);
  }
  const next = new Map<string, number>();
  for (const segment of directory.values()) {
    const name = segment.target;
    const id = key(name);
    if (used.get(id) === segment) continue;
    if (used.has(id)) {
      const dot = segment.children ? -1 : name.lastIndexOf(".");
      const base = dot > 0 ? name.slice(0, dot) : name;
      const ext = dot > 0 ? name.slice(dot) : "";
      // 同一系列从上次分配处继续，避免大量大小写冲突时反复从 (2) 扫描。
      const series = key(base) + "\0" + key(ext);
      let i = next.get(series) ?? 2;
      do { segment.target = base + " (" + i++ + ")" + ext; } while (used.has(key(segment.target)));
      next.set(series, i);
    }
    used.set(key(segment.target), segment);
  }
}

/** 按原路径段共享目录节点。父目录一经改名，所有后代沿用同一目标目录。 */
export function planRestoreNames(names: string[], os: OS): { map: Map<string, string>; bad: string[] } {
  const key = (s: string) => os === "mac" ? s.normalize("NFC").toLowerCase() : os === "windows" ? s.toLowerCase() : s;
  const map = new Map<string, string>(), bad: string[] = [], controls = new Set<string>();
  const directories: Directory[] = [new Map()];
  const paths = new Map<string, Segment[]>();
  for (const name of names) {
    const target = portableEntryName(name, os);
    if (target === null || map.has(name)) { bad.push(name); continue; }
    if (name === MANIFEST || name === "templates.json" || name.startsWith("data/")) {
      if (controls.has(key(name))) { bad.push(name); continue; }
      controls.add(key(name));
      map.set(name, name);
      continue;
    }
    const originals = name.split("/"), targets = target.split("/");
    let dir = directories[0];
    const path: Segment[] = [];
    for (let i = 0; i < originals.length; i++) {
      const original = originals[i], parent = i < originals.length - 1;
      const id = (parent ? "d:" : "f:") + original;
      let segment = dir.get(id);
      if (!segment) {
        segment = { original, target: targets[i] };
        if (parent) { segment.children = new Map(); directories.push(segment.children); }
        dir.set(id, segment);
      }
      path.push(segment);
      if (segment.children) dir = segment.children;
    }
    paths.set(name, path);
    map.set(name, target);
  }
  for (const directory of directories) allocate(directory, key);
  for (const [name, path] of paths) map.set(name, path.map(s => s.target).join("/"));
  return { map, bad };
}
