import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import { prepareRestore } from "../services/restorePlan";
import { filingFixture } from "./filingFixture";

function zipWithCompanies() {
  return new JSZip().file("data/companies.json", "[]");
}

describe("整包恢复写入前的核对", () => {
  it("旧版 Windows 已去掉目录尾点时，记录指向实际文件；同名原件均存在时不能合并", async () => {
    const raw = "files/ACME Ltd./receipt.pdf", disk = "files/ACME Ltd/receipt.pdf";
    const zip = zipWithCompanies().file(disk, "原件")
      .file("data/documents.json", JSON.stringify([{ filePath: raw }]));
    const targets = async () => {
      const plan = await prepareRestore(zip, "windows", []);
      const docs = JSON.parse(plan.dataFiles.find(x => x.name === "documents.json")!.text);
      return docs.map((d: { filePath: string }) => d.filePath);
    };
    expect(await targets()).toEqual([disk]);
    zip.file("data/documents.json", JSON.stringify([{ filePath: raw }, { filePath: disk }]));
    expect(await targets()).toEqual(["files/ACME Ltd (2)/receipt.pdf", disk]);
    zip.file(raw, "另一份原件");
    expect(await targets()).toEqual(["files/ACME Ltd (2)/receipt.pdf", disk]);
  });

  it.each([
    ["documents", { filePath: "files/../templates.json" }],
    ["Documents", { filePath: "files/ok.pdf" }],
    ["inbox", { path: "files/a.pdf" }],
    ["groups", { iconFileName: "../templates.json" }],
    ["trash", { id: "one", kind: "document", path: "trash/one/a", originalPath: "files/../x", document: { filePath: "files/a" } }],
    ["trash", { id: "one", kind: "inbox", path: "trash/one/a", originalPath: "inbox/a", inbox: { path: "inbox/..\\x" } }],
    ["trash", { id: "one", kind: "inbox", path: "trash/two/a", originalPath: "inbox/a", inbox: { path: "inbox/a" } }],
  ] as const)("拒绝错误的 %s 记录 %j", async (collection, row) => {
    const zip = zipWithCompanies().file(`data/${collection}.json`, JSON.stringify([row]));
    await expect(prepareRestore(zip, "windows", [])).rejects.toThrow(/不安全|大小写/);
  });

  it("品牌图标改名，历史外发路径和自定义集合保持原文", async () => {
    const icon = "group-icons/Logo?.png";
    const history = JSON.stringify([{ path: icon, notes: icon }]);
    const zip = zipWithCompanies().file(icon, "icon").file("group-icons/Logo-.png", "other")
      .file("data/groups.json", JSON.stringify([{ iconFileName: "Logo?.png", name: icon }]))
      .file("data/sends.json", history).file("data/additional.json", history);
    const { files, dataFiles } = await prepareRestore(zip, "windows", []);
    expect(files.map(x => x.target)).toEqual(["group-icons/Logo- (2).png", "group-icons/Logo-.png"]);
    const table = Object.fromEntries(dataFiles.map(x => [x.name, x.text]));
    expect(JSON.parse(table["groups.json"])).toEqual([{ iconFileName: "Logo- (2).png", name: icon }]);
    expect(table["sends.json"]).toBe(history);
    expect(table["additional.json"]).toBe(history);
  });

  it("损坏的模板在创建快照和覆盖记录前被拒绝", async () => {
    const { s, p } = await filingFixture();
    await exportBackup(s, "/out.zip");
    const b = await readBackup("/out.zip");
    b.zip.file("templates.json", "{");
    const snapshot = vi.spyOn(s, "createSnapshot");
    const before = await p.readText(s.folder.url("companies"));
    await restoreBackup(s, b);
    expect(s.errorMessage).toContain("templates.json");
    expect(snapshot).not.toHaveBeenCalledWith("恢复备份前");
    expect(await p.readText(s.folder.url("companies"))).toBe(before);
  });

  it("预检时改动档案或切换数据目录，不把旧会话的备份写入任何目录", async () => {
    const { s, p } = await filingFixture();
    await exportBackup(s, "/out.zip");
    const b = await readBackup("/out.zip");
    const first = restoreBackup(s, b);
    s.commit(d => { d.companies[0].name = "刚修改"; });
    await first;
    expect(s.errorMessage).toContain("预检期间");
    const second = restoreBackup(s, b);
    await s.changeDataRoot("/B");
    await second;
    expect(s.folder.root).toBe("/B");
    expect(s.data.companies).toHaveLength(0);
    expect((await p.stat("/B/data/companies.json")).exists).toBe(false);
    expect(JSON.parse(await p.readText("/A/data/companies.json"))[0].name).toBe("刚修改");
  });

  it("实际写入期间不能切换目录或把半份档案重新载入", async () => {
    const { s, p } = await filingFixture();
    await exportBackup(s, "/out.zip");
    const b = await readBackup("/out.zip");
    s.commit(d => { d.companies[0].name = "当前公司"; });
    await s.flushWrites();
    let attempted = false;
    const write = p.writeText.bind(p);
    vi.spyOn(p, "writeText").mockImplementation(async (path, data) => {
      await write(path, data);
      if (!attempted && path === "/A/data/companies.json") {
        attempted = true;
        await s.changeDataRoot("/B");
        await s.reloadIfChangedElsewhere();
        expect(s.folder.root).toBe("/A");
        expect(s.data.companies[0].name).toBe("当前公司");
      }
    });
    await restoreBackup(s, b);
    expect(attempted).toBe(true);
    expect(s.errorMessage).toBeNull();
    expect(s.data.companies[0].name).not.toBe("当前公司");
    expect(s.isLoading).toBe(false);
    expect((await p.stat("/B")).exists).toBe(false);
  });
});
