import { safeName } from "../domain/folder";
import { platform, type Platform } from "../platform/platform";

export class PacketCleanupError extends Error {
  constructor(readonly path: string, cause: unknown) {
    super("文件包清理未完成，可能仍有文件残留。请检查保存位置。", { cause });
    this.name = "PacketCleanupError";
  }
}

function outputBase(base: string) {
  const name = safeName(base).replace(/[\x00-\x1f\x7f]/g, "-").replace(/^[. ]+|[. ]+$/g, "") || "文件包";
  return /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name) ? "_" + name : name;
}

// 同一进程的两次导出不能同时进入同一目标的 copyFile（内存平台检查与复制之间会让出执行权）。
// 跨进程竞争由 Electron 的 COPYFILE_EXCL 保证。预查存在仅用于避开重名文件及目录。
const copying = new Set<string>();
async function copyNew(p: Platform, source: string, dir: string, base: string, check: () => void) {
  for (let n = 1; ; n++) {
    check();
    const path = p.join(dir, n === 1 ? `${base}.zip` : `${base} (${n}).zip`);
    if (copying.has(path)) continue;
    copying.add(path);
    try {
      const stat = await p.stat(path);
      if (stat.error) throw new Error("无法检查文件包保存位置。");
      if (stat.exists) continue;
      check();
      try { await p.copyFile(source, path); }
      catch (error) {
        // 检查后被占用。没有成功创建的路径不属于本次导出，不能清理。
        if ((await p.stat(path)).exists) continue;
        throw error;
      }
      return path;
    } finally {
      copying.delete(path);
    }
  }
}

/** 只新建 ZIP，不接受覆盖路径。check 在取消、来源或会话变化时抛错。 */
export async function writeNewPacketZip(dir: string, base: string, zip: Uint8Array, check: () => void): Promise<string> {
  check();
  if (!dir.trim()) throw new Error("请选择文件包保存位置。");
  const p = platform();
  // tempDir 是共享目录。只移除本次专属子目录，连同写入失败时可能残留的临时文件。
  const stage = p.join(await p.tempDir(), "charter-packet-" + crypto.randomUUID());
  const source = p.join(stage, "packet.zip");
  const stat = await p.stat(stage);
  if (stat.error || stat.exists) throw new Error("无法创建文件包临时目录。");
  check();
  let output: string | undefined;
  try {
    try {
      await p.writeBytes(source, zip);
      output = await copyNew(p, source, dir, outputBase(base), check);
      check();
    } finally {
      try { await p.removeDir(stage); }
      catch (cause) {
        // 目录本身可能被占用，仍尝试单独移除其中的材料包。
        await p.removeFile(source).catch(() => {});
        throw new PacketCleanupError(stage, cause);
      }
    }
    check();
    return output;
  } catch (error) {
    if (output) {
      try {
        // 清理前复核，避免删除发布后已被替换的文件。仅失败路径需要重读 ZIP。
        const current = await p.readBytes(output);
        if (current.length !== zip.length || !current.every((byte, i) => byte === zip[i])) {
          throw new Error("文件包已经被替换。");
        }
        await p.removeFile(output);
      } catch (cause) {
        throw new PacketCleanupError(output, new AggregateError([error, cause]));
      }
    }
    throw error;
  }
}
