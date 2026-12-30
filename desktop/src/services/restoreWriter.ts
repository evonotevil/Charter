// 仅针对本次恢复的写入操作补偿。普通快照不包含全部原件，也不知道哪些文件是本次新增的。
import { platform, type FileStat } from "../platform/platform";
import type { Store } from "../state/store";
import type { prepareRestore } from "./restorePlan";

type Plan = Awaited<ReturnType<typeof prepareRestore>>;
interface Change {
  dest: string;
  previous: string | null;
  before: FileStat;
  write: () => Promise<void>;
}

export async function stageRestore(s: Store, plan: Plan) {
  const p = platform(), f = s.folder;
  await f.checkFormat();
  const snapshot = await s.createSnapshot("恢复备份前");
  const changes: Change[] = [];
  let overwritten = 0;
  const inspect = async (path: string) => {
    const stat = await p.stat(path);
    if (stat.error || stat.isDir) throw new Error("无法确认原文件状态");
    return stat;
  };

  // 原有 JSON 和模板由快照保存。清除备份中没有的集合也属于一次写入。
  async function stageText(relative: string, text: string | null) {
    const dest = f.abs(relative);
    const previous = p.join(snapshot.folder, ...relative.split("/"));
    const before = await inspect(dest);
    if (before.exists !== (await inspect(previous)).exists) throw new Error("当前档案与快照中的文件不一致");
    changes.push({ dest, before, previous: before.exists ? previous : null,
      write: () => text === null ? p.removeFile(dest) : p.writeText(dest, text) });
  }

  const key = (name: string) => p.os === "windows" || p.os === "mac" ? name.normalize("NFC").toLowerCase() : name;
  const incoming = new Set(plan.dataFiles.map(x => key(x.name)));
  for (const { name, text } of plan.dataFiles) await stageText("data/" + name, text);
  for (const e of await p.listDir(f.dataDir)) {
    if (!e.isDir && e.name.endsWith(".json") && !incoming.has(key(e.name))) await stageText("data/" + e.name, null);
  }
  if (plan.tplText !== null) await stageText("templates.json", plan.tplText);

  // 已损坏而跳过的附件不在计划内。所有需覆盖的原件存妥后才开始写入。
  for (const { entry, target } of plan.files) {
    const dest = f.abs(target);
    let previous = null;
    const before = await inspect(dest);
    if (before.exists) {
      const parts = target.split("/");
      previous = p.join(snapshot.folder, "overwritten", ...parts);
      await p.mkdirs(p.join(snapshot.folder, "overwritten", ...parts.slice(0, -1)));
      await p.copyFile(dest, previous);
      overwritten++;
    }
    changes.push({ dest, before, previous, write: async () => p.writeBytes(dest, await entry.async("uint8array")) });
  }

  let attempted = 0;
  return {
    overwritten,
    async apply() {
      await f.prepare();
      for (const change of changes) {
        // 同步盘可能在快照后把新文件带进来。未尝试写入的文件不能纳入回滚。
        const now = await inspect(change.dest), { before } = change;
        if (now.exists !== before.exists || now.mtime !== before.mtime || now.size !== before.size) {
          throw new Error("恢复期间目标文件已变化，请核对同步状态");
        }
        // 写入报错时部分内容也可能已落盘。
        attempted++;
        await change.write();
      }
    },
    async rollback() {
      let failures = 0;
      for (const { dest, previous } of changes.slice(0, attempted).reverse()) {
        try {
          if (previous === null) await p.removeFile(dest);
          else await p.writeBytes(dest, await p.readBytes(previous));
        } catch { failures++; } // 一份回写失败仍尽量救回其余文件。
      }
      return failures;
    },
  };
}
