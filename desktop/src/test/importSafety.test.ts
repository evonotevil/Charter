import { describe, expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { prepareImportBatch } from "../state/importBatch";
import { processInbox } from "../state/lifecycle";
import { Store, type ImportItem } from "../state/store";
import { filingFixture } from "./filingFixture";

const key = "pendingImport:/A";
function item(id = "a", edits: Partial<ImportItem> = {}): ImportItem {
  return { id, path: "/incoming/" + id + ".pdf", owner: ref("company", "c1"), typeID: "common.receipt",
    include: true, recognized: true, evidence: [], confidence: 1, needsReview: false, typeUncertain: false,
    ownerUncertain: false, confirmed: true, ...edits };
}

async function setup(rows = [item()]) {
  const { p, s } = await filingFixture();
  await p.writeText(item().path, "original");
  const draft = { deviceID: s.deviceID, context: null, rows, drafts: [], savedAt: Date.now() };
  expect(s.savePendingImport(draft)).toBe(true);
  const preview = async () => {
    const plan = await prepareImportBatch(s, { session: s.filingSession });
    if (plan.kind !== "ready") throw new Error(plan.kind);
    return plan;
  };
  const copies = () => [...p.files.keys()].filter(path => path.startsWith("/A/files/"));
  return { p, s, draft, preview, copies };
}

describe("导入预览与归档之间的变化", () => {
  it("原路径文件被换成等长内容时撤回已复制的整组文件，保留原始草稿", async () => {
    const { s, p, preview, copies } = await setup([item(), item("b")]);
    await p.writeText(item("b").path, "original");
    const before = p.prefGet(key), plan = await preview();
    await p.writeText(item("b").path, "modified");
    expect(await plan.confirm(["a", "b"])).toEqual({ kind: "sourceChanged" });
    expect(copies()).toEqual([]);
    expect(p.prefGet(key)).toBe(before);
    expect(s.data.documents.map(d => d.id)).toEqual(["receipt"]);
    expect(await p.readText(item("b").path)).toBe("modified");
  });

  it("只预检选中且已确认的文件，篡改返回的展示行也不能提交", async () => {
    const { p, preview } = await setup([item(), item("b", { path: item().path }), item("missing"),
      item("empty"), item("dir"), item("skip", { include: false }), item("pending", { recognized: false })]);
    await p.writeText(item("empty").path, "");
    await p.mkdirs(item("dir").path);
    const stat = vi.spyOn(p, "stat");
    const plan = await preview();
    expect(plan.rows.map(r => r.issues)).toEqual([["duplicatePath"], ["duplicatePath"], ["missing"],
      ["empty"], ["unreadable"], ["excluded"], ["unrecognized"]]);
    for (const id of ["a", "skip", "pending"]) expect(stat).not.toHaveBeenCalledWith(item(id).path);
    plan.rows[2].state = "ready";
    plan.rows[2].issues.length = 0;
    expect(await plan.confirm(["missing"])).toEqual({ kind: "invalidSelection" });
  });

  it("归档写入期间改了草稿，保留后来的编辑并撤回本次归档", async () => {
    const { p, s, preview, copies, draft } = await setup();
    const plan = await preview(), write = p.writeText.bind(p);
    let edited = false;
    vi.spyOn(p, "writeText").mockImplementation(async (path, value) => {
      await write(path, value);
      if (edited || path !== s.folder.url("documents")) return;
      edited = true;
      s.savePendingImport({ ...draft, rows: [item("a", { issueDate: "2026-01-06" })] });
    });
    expect(await plan.confirm(["a"])).toEqual({ kind: "conflict" });
    expect(copies()).toEqual([]);
    await s.load();
    expect(s.data.documents).toHaveLength(1);
    expect(s.pendingImport?.rows[0].issueDate).toBe("2026-01-06");
  });

  it("另一窗口已写新草稿，不在确认时覆盖", async () => {
    const { p, preview, draft, copies } = await setup();
    const plan = await preview();
    const other = JSON.stringify({ ...draft, rows: [item("another")] });
    p.prefSet(key, other);
    expect(await plan.confirm(["a"])).toEqual({ kind: "conflict" });
    expect(p.prefGet(key)).toBe(other);
    expect(copies()).toEqual([]);
  });

  it("同步盘更新关联集合后拒绝覆盖", async () => {
    const { s, p, preview, copies } = await setup();
    const plan = await preview();
    const other = JSON.stringify([{ ...s.data.companies[0], name: "其他设备更新" }]);
    await p.writeText(s.folder.url("companies"), other);
    expect(await plan.confirm(["a"])).toEqual({ kind: "externalChange" });
    expect(await p.readText(s.folder.url("companies"))).toBe(other);
    expect(copies()).toEqual([]);
  });

  it("同一路径改为另一档案时阻止提交，重载也不沿用原档案草稿", async () => {
    const { s, p, preview, copies } = await setup();
    const plan = await preview(), draft = s.pendingImport;
    await p.writeText(s.folder.markerFile, JSON.stringify({ app: "Charter", format: 1, createdAt: "2020-01-01T00:00:00Z" }));
    expect(await plan.confirm(["a"])).toEqual({ kind: "externalChange" });
    expect(copies()).toEqual([]);
    await s.load();
    expect(s.pendingImport).toBeNull();
    expect(s.savePendingImport(draft)).toBe(false);
    expect(await plan.confirm(["a"])).toEqual({ kind: "sessionMismatch" });
  });

  it("切换档案后不能使用旧预览，切回原目录时可继续；替换档案后清空", async () => {
    const { s, p, preview } = await setup();
    const plan = await preview();
    await s.changeDataRoot("/B");
    expect(s.pendingImport).toBeNull();
    expect(await plan.confirm(["a"])).toEqual({ kind: "sessionMismatch" });
    await s.changeDataRoot("/A");
    expect(s.pendingImport?.batchID).toBe(plan.batchID);
    await s.load(true);
    expect(s.pendingImport).toBeNull();
    expect(p.prefGet(key)).toBeNull();
  });

  it("预检旧版草稿保持只读，归档时先持久化预留标识，旧草稿重现时不会重复归档", async () => {
    const { s, p, preview, draft } = await setup();
    const legacy = JSON.stringify(draft);
    p.prefSet(key, legacy);
    await s.load();
    const plan = await preview();
    expect(p.prefGet(key)).toBe(legacy);
    let prior: string | null = null;
    const write = p.writeText.bind(p);
    vi.spyOn(p, "writeText").mockImplementation(async (path, value) => {
      if (path === s.folder.url("documents")) prior = p.prefGet(key);
      await write(path, value);
    });
    const result = await plan.confirm(["a"]);
    if (result.kind !== "saved") throw new Error(result.kind);
    expect(JSON.parse(prior!).rows[0].archiveID).toBe(result.archived[0].documentID);
    p.prefSet(key, prior);
    await s.load();
    expect((await preview()).rows[0].issues).toContain("alreadyArchived");
    expect(s.data.documents).toHaveLength(2);
  });

  it("旧撤销快照不能删除已被归档文件引用的新公司", async () => {
    const { s, preview } = await setup([item("a", { owner: ref("company", "new") })]);
    const step = s.commit(d => { d.companies.push({ ...s.data.companies[0], id: "new", name: "新公司" }); }, { label: "创建公司" });
    expect(s.hasUndoID(step.undoID!)).toBe(true);
    expect((await (await preview()).confirm(["a"])).kind).toBe("saved");
    expect(s.hasUndoID(step.undoID!)).toBe(false);
    s.undo();
    expect(s.company("new")?.name).toBe("新公司");
  });

  it("直接处理待整理时若移除记录失败，归档与队列共同回滚", async () => {
    const { p, s, copies } = await setup();
    const path = "inbox/a.pdf";
    await p.writeText(s.folder.abs(path), "original");
    s.commit(d => { d.inbox.push({ id: "i", path, fileName: "a.pdf", sourcePath: item().path, size: 8,
      sha256: "", addedOn: s.today, confidence: 1, reasons: [], category: "company", companyID: "c1", typeID: "common.receipt" }); });
    await s.flushWrites();
    const write = p.writeText.bind(p);
    vi.spyOn(p, "writeText").mockImplementation(async (file, text) => {
      if (file === s.folder.url("inbox") && !JSON.parse(text).length) throw new Error("模拟待整理保存失败");
      await write(file, text);
    });
    await expect(processInbox(s, ["i"])).rejects.toThrow("模拟待整理保存失败");
    expect(copies()).toEqual([]);
    const next = new Store("/A");
    await next.load();
    expect(next.data.documents).toHaveLength(1);
    expect(next.data.inbox.map(i => i.id)).toEqual(["i"]);
    expect(await p.readText(s.folder.abs(path))).toBe("original");
  });
});
