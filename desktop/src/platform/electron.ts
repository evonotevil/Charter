// 桌面端（Electron）实现。系统能力由 electron/main.cjs 提供，经 preload 暴露为 window.charter。

import { joinPlatformPath, type CalendarSyncResult, type CloudKind, type DirEntry, type FileStat, type Platform, type SyncState, type TreeInfo } from "./platform";

interface Bridge {
  invoke(cmd: string, ...args: unknown[]): Promise<{ ok: true; value: any } | { ok: false; error: string; raw: string }>;
  setSidebarRail?(rail: boolean): void;
  onFolderChanged(cb: () => void): () => void;
  onOcrProgress?(cb: (p: { done: number; total: number }) => void): () => void;
  onCopyProgress?(cb: (p: { done: number; total: number }) => void): () => void;
  onOpenBackup?(cb: () => void): () => void;
  pathForFile(file: File): string;
  platform: string;
}
declare global { interface Window { charter?: Bridge } }

export const inElectron = () => typeof window !== "undefined" && !!window.charter;
export const electronFileURL = (os: Platform["os"], path: string) =>
  "charter-file://local/" + encodeURIComponent(os === "windows" ? path.replace(/\\/g, "/") : path);

export async function createElectronPlatform(): Promise<Platform> {
  const b = window.charter!;
  // 主进程把系统错误翻成中文后返回；这里统一抛成 Error，界面读 message 即可
  const call = async <T>(cmd: string, ...args: unknown[]): Promise<T> => {
    const r = await b.invoke(cmd, ...args);
    if (r.ok) return r.value as T;
    const err = new Error(r.error); (err as any).raw = r.raw; throw err;
  };
  const os = await call<"mac" | "windows" | "linux">("platform_name");
  const arch = await call<"arm64" | "x64" | "unknown">("platform_arch");
  return {
    os,
    arch,
    defaultRoot: () => call<string>("default_root"),
    join: (...parts) => joinPlatformPath(os, ...parts),
    readText: (path) => call<string>("read_text", path),
    readBytes: async (path) => new Uint8Array(await call<Uint8Array>("read_bytes", path)),
    writeText: (path, text) => call("write_text", path, text),
    writeBytes: (path, data) => call("write_bytes", path, data),
    calendarSync: (input) => call<CalendarSyncResult>("calendar_sync", input),
    zipFiles: (target, entries) => call<number>("zip_files", target, entries),
    encryptBackup: (src, dst, password) => call("backup_encrypt", src, dst, password),
    decryptBackup: (src, dst, password) => call<"ok" | "bad-password" | "damaged" | "not-backup">("backup_decrypt", src, dst, password),
    secretSet: (key, value) => call("secret_set", key, value),
    secretGet: (key) => call<string | null>("secret_get", key),
    isEncryptedBackup: (file) => call<boolean>("backup_is_encrypted", file),
    watchOpenBackups: (cb) => { const pull = () => void call<string[]>("take_open_backups").then((xs) => xs.forEach(cb)).catch(() => {}); pull(); return b.onOpenBackup?.(pull) ?? (() => {}); },
    stat: (path) => call<FileStat>("stat", path),
    listDir: (path) => call<DirEntry[]>("list_dir", path),
    mkdirs: (path) => call("mkdirs", path),
    copyFile: (from, to) => call("copy_file", from, to),
    moveFile: (from, to) => call("move_file", from, to),
    removeFile: (path) => call("remove_file", path),
    removeDir: (path) => call("remove_dir", path),
    tempDir: () => call<string>("temp_dir"),
    syncStatus: (root) => call<SyncState>("sync_status", root),
    cloudKind: (p) => call<CloudKind>("cloud_kind", p),
    localRoot: () => call<string>("local_root"),
    cloudSuggestions: () => call<{ kind: "icloud" | "onedrive"; path: string }[]>("cloud_suggestions"),
    treeInfo: (p) => call<TreeInfo>("tree_info", p),
    freeSpace: (p) => call<number | null>("free_space", p),
    copyTree: async (from, to, onProgress) => {
      const off = onProgress && b.onCopyProgress ? b.onCopyProgress((p) => onProgress(p.done, p.total)) : undefined;
      try { return await call<{ files: number }>("copy_tree", from, to); } finally { off?.(); }
    },
    cancelCopy: () => call<void>("copy_cancel"),
    reveal: (path) => call("reveal", path),
    openPath: (path) => call("open_path", path),
    openURL: (url) => call("open_url", url),
    deviceName: () => call<string>("device_name"),
    pickFiles: (o) => call<string[]>("pick_files", o),
    pickFolder: (o) => call<string | null>("pick_folder", o),
    saveDialog: (o) => call<string | null>("save_dialog", o),
    notify: (title, body) => call("notify", { title, body }),
    copyText: async (text) => { await navigator.clipboard.writeText(text); },
    fileURL: (path) => electronFileURL(os, path),
    watch: async (path, onChange) => { const un = b.onFolderChanged(onChange); await call("watch", path); return un; },
    ocr: (png) => call<string>("ocr", png),
    ocrBatch: async (images, onPage) => {
      const off = onPage && b.onOcrProgress ? b.onOcrProgress((p) => onPage(p.done, p.total)) : undefined;
      try { return await call<string[]>("ocr", images); } finally { off?.(); }
    },
    cjkFont: async () => { try { return new Uint8Array(await call<Uint8Array>("cjk_font")); } catch { return null; } },
    bundledTemplates: () => call<string>("bundled_templates"),
    prefGet: (k) => { try { return localStorage.getItem("charter." + k); } catch { return null; } },
    prefSet: (k, v) => { try { if (v === null) localStorage.removeItem("charter." + k); else localStorage.setItem("charter." + k, v); } catch { /* 忽略 */ } },
  };
}

/** 拖入文件：Electron 用标准的 DOM 拖放事件，路径由 preload 取出。 */
export function installElectronDrop(onOver: (x: number, y: number) => void, onEnd: () => void, onDrop: (paths: string[], x: number, y: number) => void) {
  const b = window.charter!;
  const over = (e: DragEvent) => { if (!e.dataTransfer?.types.includes("Files")) return; e.preventDefault(); e.dataTransfer.dropEffect = "copy"; onOver(e.clientX, e.clientY); };
  const leave = (e: DragEvent) => { if (!e.relatedTarget) onEnd(); };
  const drop = (e: DragEvent) => {
    if (!e.dataTransfer?.files.length) return;
    e.preventDefault(); onEnd();
    const paths = Array.from(e.dataTransfer.files).map((f) => b.pathForFile(f)).filter(Boolean);
    if (paths.length) onDrop(paths, e.clientX, e.clientY);
  };
  window.addEventListener("dragover", over); window.addEventListener("dragleave", leave); window.addEventListener("drop", drop);
  return () => { window.removeEventListener("dragover", over); window.removeEventListener("dragleave", leave); window.removeEventListener("drop", drop); };
}
