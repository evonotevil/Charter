import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { ref, type DocumentRequest } from "../domain/models";
import { sha256File } from "../services/hash";
import { prepareImportBatch } from "../state/importBatch";
import { Store, type ImportItem } from "../state/store";
import { filingFixture } from "./filingFixture";

async function setup(partial = false) {
  const { s, p } = await filingFixture();
  const path = s.folder.abs("inbox/one.pdf");
  const pdf = await PDFDocument.create();
  pdf.addPage();
  const bytes = await pdf.save();
  await p.writeBytes(path, bytes);
  const sha256 = await sha256File(path);
  const owner = ref("company", "c1"), typeID = "common.receipt";
  const request: DocumentRequest = {
    id: "oldest", owner, typeIDs: [typeID], createdAt: "2026-01-05T08:00:00Z",
    followUpOn: s.today, status: "open", receivedDocumentIDs: [], note: "",
  };
  s.commit(d => {
    d.companies.push({ ...s.data.companies[0], id: "c2", name: "另一家公司" });
    d.library.documentTypes.push({ ...s.data.library.documentTypes[0], id: "other", name: "其他" });
    d.requests = [
      { ...request, id: "newer", createdAt: "2026-01-06T08:00:00Z" },
      { ...request, id: "otherCompany", owner: ref("company", "c2") },
      { ...request, id: "otherType", typeIDs: ["other"] },
      request,
    ];
    d.inbox = [{ id: "inbox1", fileName: "补发回执.pdf", path: "inbox/one.pdf", sourcePath: "/incoming/original.pdf",
      sha256, size: bytes.length, addedOn: s.today, confidence: 1, reasons: [] }];
  });
  await s.flushWrites();
  const row: ImportItem = { id: "one", path, owner, typeID, recognized: true, include: true, keepBoth: true,
    evidence: [], confidence: 1, needsReview: false, typeUncertain: false, ownerUncertain: false, confirmed: true };
  const rows = [row];
  if (partial) {
    await p.writeText("/incoming/later.pdf", "未选中的材料");
    rows.push({ ...row, id: "later", path: "/incoming/later.pdf", include: false });
  }
  s.savePendingImport({ deviceID: s.deviceID, savedAt: Date.now(), rows, context: null, drafts: [] });
  const draft = structuredClone(s.pendingImport);
  const before = structuredClone(s.data);
  const records = () => Promise.all(["documents", "inbox", "requests"].map(k => p.readText(s.folder.url(k))));
  const originals = await records();
  const copies = () => [...p.files.keys()].filter(f => f.startsWith("/A/files/"));
  async function confirm() {
    const plan = await prepareImportBatch(s, { session: s.filingSession });
    if (plan.kind !== "ready") throw new Error(plan.kind);
    return plan.confirm(["one"]);
  }
  async function rolledBack() {
    expect(s.isImporting).toBe(false);
    expect(s.loadFailed).toBe(false);
    expect(s.data).toEqual(before);
    expect(await records()).toEqual(originals);
    expect(copies()).toEqual([]);
    expect(await p.readBytes(path)).toEqual(bytes);
    expect(s.pendingImport).toEqual(draft);
    const reopened = new Store("/A");
    reopened.today = s.today;
    await reopened.load();
    await reopened.loadPendingImport();
    expect(reopened.pendingImport).toEqual(draft);
  }
  return { s, p, confirm, rolledBack, copies, bytes };
}

describe("分批导入写入与补偿", () => {
  it("补件集合写入后抛错，回滚归档和待整理，原草稿可重试且不重复建档", async () => {
    const { s, p, confirm, rolledBack, copies } = await setup();
    const write = p.writeText.bind(p);
    let failed = false;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      await write(path, text);
      if (!failed && path === s.folder.url("requests")) {
        failed = true;
        throw new Error("模拟补件保存中断");
      }
    });
    expect((await confirm()).kind).toBe("saveFailed");
    expect(failed).toBe(true);
    await rolledBack();
    expect((await confirm()).kind).toBe("saved");
    expect(s.pendingImport).toBeNull();
    expect(s.data.documents).toHaveLength(2);
    expect(s.data.inbox).toEqual([]);
    expect(copies()).toHaveLength(1);
  });

  it.each([false, true])("本机偏好静默拒绝保存草稿时整组回滚，存在剩余行 %s", async partial => {
    const { p, confirm, rolledBack } = await setup(partial);
    const set = p.prefSet.bind(p);
    const ignored = vi.spyOn(p, "prefSet").mockImplementation((key, value) => {
      if (!key.startsWith("pendingImport:")) set(key, value);
    });
    expect((await confirm()).kind).toBe("draftSaveFailed");
    expect(ignored).toHaveBeenCalledWith("pendingImport:/A", partial ? expect.any(String) : null);
    ignored.mockRestore();
    await rolledBack();
    expect((await confirm()).kind).toBe("saved");
  });

  it("补件保存中断后文档记录也无法回滚，暂停写入并保留可能已被引用的副本", async () => {
    const { s, p, confirm, copies, bytes } = await setup();
    const write = p.writeText.bind(p);
    let failed = false, rollbackFailed = false;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      if (failed && path === s.folder.url("documents")) {
        rollbackFailed = true;
        throw new Error("模拟文档记录无法回滚");
      }
      await write(path, text);
      if (!failed && path === s.folder.url("requests")) {
        failed = true;
        throw new Error("模拟补件保存中断");
      }
    });
    expect((await confirm()).kind).toBe("recoveryRequired");
    expect(rollbackFailed).toBe(true);
    expect(s.loadFailed).toBe(true);
    expect(s.isImporting).toBe(false);
    expect(s.pendingImport?.rows.map(r => r.id)).toEqual(["one"]);
    expect(copies()).toHaveLength(1);
    expect(await p.readBytes(copies()[0])).toEqual(bytes);
  });

  it("仅收讫同一归属、同一类型下最早的未完成补件，重启后仍关联新文档", async () => {
    const { s, confirm } = await setup();
    expect((await confirm()).kind).toBe("saved");
    const next = new Store("/A");
    next.today = s.today;
    await next.load();
    const doc = next.data.documents.find(d => d.id !== "receipt")!;
    expect(next.data.requests.filter(r => r.status === "received")).toMatchObject([
      { id: "oldest", receivedDocumentIDs: [doc.id], receivedTypeIDs: ["common.receipt"] },
    ]);
    expect(next.data.requests.filter(r => r.status === "open").map(r => r.id)).toEqual(["newer", "otherCompany", "otherType"]);
  });
});
