import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import { filingFixture } from "./filingFixture";

const path = "/out/finder.zip";

/** 从真实导出的 ZIP 加入二进制条目。再改动当前公司和原件，确保能区分恢复成功和拒绝恢复。 */
async function backupWith(names: string[]) {
  const { s, p } = await filingFixture();
  const company = s.data.companies[0].name, file = s.fileURL(s.data.documents[0]);
  await p.writeText(file, "备份中的回执");
  await exportBackup(s, path);
  const zip = await JSZip.loadAsync(await p.readBytes(path));
  for (const name of names) zip.file(name, new Uint8Array([0, 5, 22, 7, 255]), { createFolders: false });
  await p.writeBytes(path, await zip.generateAsync({ type: "uint8array" }));
  s.commit(d => { d.companies[0].name = "备份后改过的公司"; });
  await s.flushWrites();
  await p.writeText(file, "当前回执");
  return { p, s, file, company };
}

describe("备份里的 Finder 元数据", () => {
  it("忽略 Finder 生成的条目，不把 AppleDouble 当成 JSON 记录，不落盘，正常恢复公司与回执", async () => {
    const metadata = [
      "__MACOSX/._charter-backup.json", "__MACOSX/data/._companies.json", "__MACOSX/files/示例/._receipt.txt",
      "__MACOSX/.DS_Store", "__MACOSX/files/示例/.DS_Store", ".DS_Store", "data/.DS_Store",
      "files/示例/.DS_Store", "group-icons/.DS_Store", "inbox/.DS_Store", "trash/.DS_Store",
    ];
    const { p, s, company, file } = await backupWith(metadata);
    const write = vi.spyOn(p, "writeBytes");
    const opened = await readBackup(path);
    expect(opened.damaged).toEqual([]);
    await restoreBackup(s, opened);
    expect(s.errorMessage).toBeNull();
    expect(s.data.companies.map(c => c.name)).toEqual([company]);
    expect(s.data.documents.map(d => d.id)).toEqual(["receipt"]);
    expect(await p.readText(file)).toBe("备份中的回执");
    for (const name of metadata) {
      expect(write).not.toHaveBeenCalledWith(s.folder.abs(name), expect.anything());
      expect((await p.stat(s.folder.abs(name))).exists).toBe(false);
    }
  });

  it.each([
    "other/unknown.txt", "other/.DS_Store", "__MACOSX/data/companies.json", "__MACOSX/ordinary.txt",
    "__MACOSX/files/../._receipt.txt", "other/../__MACOSX/data/._companies.json",
    "files/示例/../.DS_Store", "__MACOSX/../.DS_Store",
  ])("拒绝未知或规范化后伪装成元数据的路径 %s，保留现有档案与原件", async name => {
    const { p, s, file } = await backupWith([name]);
    const before = await p.readText(s.folder.url("companies"));
    // 路径检查既可在预览时抛错，也可在提交恢复时报告给 Store。
    const error = await readBackup(path).then(opened => restoreBackup(s, opened))
      .then(() => s.errorMessage, (e: Error) => e.message);
    expect(error).toBeTruthy();
    expect(s.data.companies[0].name).toBe("备份后改过的公司");
    expect(await p.readText(s.folder.url("companies"))).toBe(before);
    expect(await p.readText(file)).toBe("当前回执");
  });
});
