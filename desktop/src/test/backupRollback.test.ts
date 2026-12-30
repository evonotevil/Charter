import { describe, expect, it, vi } from "vitest";
import { listSnapshots } from "../domain/folder";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import { filingFixture } from "./filingFixture";

async function setup() {
  const { p, s } = await filingFixture();
  const receipt = s.data.documents[0];
  const added = { ...receipt, id: "added", filePath: "files/示例/second.txt" };
  const last = { ...receipt, id: "last", filePath: "files/示例/third.txt" };
  const paths = { original: s.fileURL(receipt), added: s.fileURL(added), last: s.fileURL(last) };
  s.commit(d => { d.documents.push(added, last); });
  await p.writeText(paths.original, "备份回执");
  await p.writeText(paths.added, "新增附件");
  await p.writeText(paths.last, "最后一份附件");
  await exportBackup(s, "/out/rollback.zip");
  const backup = await readBackup("/out/rollback.zip");

  // 当前档案与备份在公司、模板、文件记录、额外集合和原件内容上都有差异。
  s.commit(d => {
    d.companies[0].name = "当前公司";
    d.library.rules[0].name = "当前规则";
    d.documents = [receipt];
  });
  await s.flushWrites();
  await p.writeText(s.folder.url("additional"), '[{"extra":1}]');
  await p.writeText(paths.original, "当前回执");
  await p.removeFile(paths.added);
  await p.removeFile(paths.last);
  const records = () => Promise.all([
    s.folder.url("companies"), s.folder.url("documents"), s.folder.url("additional"), s.folder.templatesFile,
  ].map(path => p.readText(path)));
  const before = await records();
  async function checkRollback(cause: string) {
    expect(s.errorMessage).toContain(cause);
    expect(s.toast?.kind).not.toBe("success");
    expect(s.loadFailed).toBe(false);
    expect(s.isLoading).toBe(false);
    expect(s.data.companies[0].name).toBe("当前公司");
    expect(s.data.library.rules[0].name).toBe("当前规则");
    expect(s.data.documents.map(d => d.id)).toEqual([receipt.id]);
    expect(await records()).toEqual(before);
    expect(await p.readText(paths.original)).toBe("当前回执");
    expect((await p.stat(paths.added)).exists).toBe(false);
    expect((await p.stat(paths.last)).exists).toBe(false);
  }
  return { p, s, backup, paths, checkRollback };
}

describe("整包恢复失败时回滚", () => {
  it.each(["original", "added", "last"] as const)("写入 %s 后中断，回到恢复前的档案并保留原始错误", async target => {
    const { p, s, paths, backup, checkRollback } = await setup();
    const write = p.writeBytes.bind(p);
    let failed = false;
    const written: string[] = [];
    vi.spyOn(p, "writeBytes").mockImplementation(async (path, data) => {
      await write(path, data);
      if (failed || path !== paths[target]) return;
      // 文件系统可能已写入部分内容才报错，失败的目标也要纳入回滚。
      failed = true;
      if (target === "last") written.push(await p.readText(paths.original), await p.readText(paths.added));
      throw new Error("模拟原件写入中断");
    });
    await restoreBackup(s, backup);
    expect(failed).toBe(true);
    if (target === "last") expect(written).toEqual(["备份回执", "新增附件"]);
    await checkRollback("模拟原件写入中断");
  });

  it("全部写完后首次读取公司数据失败，重新载入原档案后仍提示读档原因", async () => {
    const { p, s, paths, backup, checkRollback } = await setup();
    const draft = JSON.stringify({ rows: [{ id: "unsorted", path: "/in/a.pdf", recognized: false, include: true }] });
    p.prefSet("pendingImport:/A", draft);
    await s.loadPendingImport();
    const read = p.readText.bind(p);
    let failed = false;
    vi.spyOn(p, "readText").mockImplementation(async path => {
      if (!failed && path === s.folder.url("companies") && (await p.stat(paths.last)).exists) {
        failed = true;
        throw new Error("模拟首次读档失败");
      }
      return read(path);
    });
    await restoreBackup(s, backup);
    expect(failed).toBe(true);
    await checkRollback("模拟首次读档失败");
    expect(s.pendingImport?.rows[0].id).toBe("unsorted");
    expect(p.prefGet("pendingImport:/A")).toBe(draft);
  });

  it("快照之后有其他设备放入新文件，不覆盖也不把它当成本次新增内容移除", async () => {
    const { p, s, paths, backup } = await setup();
    const write = p.writeBytes.bind(p);
    let synced = false;
    vi.spyOn(p, "writeBytes").mockImplementation(async (path, data) => {
      await write(path, data);
      if (path === paths.original && !synced) {
        synced = true;
        await write(paths.added, new TextEncoder().encode("另一台设备的文件"));
      }
    });
    await restoreBackup(s, backup);
    expect(s.errorMessage).toContain("目标文件已变化");
    expect(s.data.companies[0].name).toBe("当前公司");
    expect(await p.readText(paths.original)).toBe("当前回执");
    expect(await p.readText(paths.added)).toBe("另一台设备的文件");
  });

  it("旧回执回写也失败时暂停保存，保留错误和可找回原件的快照，不宣称已复原", async () => {
    const { p, s, paths, backup } = await setup();
    const write = p.writeBytes.bind(p);
    let failed = false, rollbackFailed = false;
    vi.spyOn(p, "writeBytes").mockImplementation(async (path, data) => {
      if (path === paths.last) {
        failed = true;
        throw new Error("模拟附件写入中断");
      }
      if (failed && path === paths.original) {
        rollbackFailed = true;
        throw new Error("模拟回执无法回写");
      }
      await write(path, data);
    });
    await restoreBackup(s, backup);
    expect(rollbackFailed).toBe(true);
    expect(s.loadFailed).toBe(true);
    expect(s.toast?.kind).not.toBe("success");
    expect(s.errorMessage).toContain("模拟附件写入中断");
    expect(s.errorMessage).not.toMatch(/已回到恢复前|已恢复原状|恢复成功|已从备份恢复/);
    const snapshots = await listSnapshots(s.folder);
    const kept = [...p.files].some(([path, file]) => snapshots.some(snap => path.startsWith(snap.folder + "/"))
      && new TextDecoder().decode(file.data) === "当前回执");
    expect(kept).toBe(true);
  });
});
