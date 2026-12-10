// beta.31（Figma「备份加密」③ 自动备份）：每台电脑各自设置；密码放系统钥匙串，不进档案
import type { Store } from "../state/store";
import { platform } from "../platform/platform";
import { BACKUP_EXT, exportBackup } from "./backup";

export type AutoBackupFreq = "off" | "daily" | "weekly";
export interface AutoBackupPrefs { freq: AutoBackupFreq; dir: string; keep: number; encrypted: boolean; lastAt?: string; lastError?: string }

const KEY = "autoBackup", SECRET = "auto-backup";
export const DEFAULT_AUTO: AutoBackupPrefs = { freq: "off", dir: "", keep: 7, encrypted: false };

export function readAutoPrefs(): AutoBackupPrefs {
  try { const v = JSON.parse(platform().prefGet(KEY) ?? "null"); return v && typeof v === "object" ? { ...DEFAULT_AUTO, ...v } : DEFAULT_AUTO; } catch { return DEFAULT_AUTO; }
}
export function writeAutoPrefs(p: AutoBackupPrefs) { platform().prefSet(KEY, JSON.stringify(p)); }
export const canKeepPassword = () => !!platform().secretSet;
export async function saveAutoPassword(pw: string | null) { await platform().secretSet?.(SECRET, pw); }

const DAY = 86_400_000;
export function isDue(p: AutoBackupPrefs, now = Date.now()): boolean {
  if (p.freq === "off" || !p.dir) return false;
  const last = p.lastAt ? Date.parse(p.lastAt) : 0;
  return !last || now - last >= (p.freq === "daily" ? DAY : 7 * DAY) - 60_000;
}

const stamp = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}-${String(d.getHours()).padStart(2, "0")}${String(d.getMinutes()).padStart(2, "0")}`;
const PREFIX = "Charter 自动备份 ";

/** 到期就备份一次，并只保留最近 keep 份。返回写出的文件路径；没到期返回 null */
export async function runAutoBackup(s: Store, opts: { force?: boolean } = {}): Promise<string | null> {
  const prefs = readAutoPrefs();
  if (!opts.force && !isDue(prefs)) return null;
  if (!prefs.dir) return null;
  const p = platform();
  try {
    let pw: string | undefined;
    if (prefs.encrypted) { pw = (await p.secretGet?.(SECRET)) ?? undefined; if (!pw) throw new Error("钥匙串里找不到自动备份密码，请在设置里重新填写"); }
    await p.mkdirs(prefs.dir);
    const ext = pw ? BACKUP_EXT : "zip";
    const target = p.join(prefs.dir, `${PREFIX}${stamp(new Date())}.${ext}`);
    await exportBackup(s, target, undefined, pw);
    const old = (await p.listDir(prefs.dir)).filter((e) => !e.isDir && e.name.startsWith(PREFIX)).map((e) => e.name).sort().reverse();
    for (const n of old.slice(Math.max(1, prefs.keep))) await p.removeFile(p.join(prefs.dir, n)).catch(() => {});
    writeAutoPrefs({ ...prefs, lastAt: new Date().toISOString(), lastError: undefined });
    return target;
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    // 同一个错误只通知一次，修好后再出错才会再提醒
    if (!opts.force && prefs.lastError !== msg) void p.notify("自动备份没有完成", msg).catch(() => {});
    writeAutoPrefs({ ...prefs, lastError: msg });
    throw e;
  }
}

/** 启动后过一会儿检查一次，之后每小时检查是否到期 */
export function startAutoBackup(s: Store): () => void {
  const tick = () => { void runAutoBackup(s).catch(() => {}); };
  const first = setTimeout(tick, 30_000), every = setInterval(tick, 3_600_000);
  return () => { clearTimeout(first); clearInterval(every); };
}
