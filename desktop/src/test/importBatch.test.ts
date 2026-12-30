import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { ref } from "../domain/models";
import { sha256File } from "../services/hash";
import { prepareImportBatch } from "../state/importBatch";
import { Store, type CompanyDraft, type ImportItem, type PendingImport } from "../state/store";
import { filingFixture } from "./filingFixture";

function row(id: string, edits: Partial<ImportItem> = {}): ImportItem {
  return {
    id, path: `/incoming/${id}.pdf`, owner: ref("company", "c1"), typeID: "common.receipt",
    recognized: true, include: true, keepBoth: true, evidence: [], confidence: 1,
    needsReview: false, typeUncertain: false, ownerUncertain: false, confirmed: true, ...edits,
  };
}

async function setup(rows: ImportItem[], drafts: CompanyDraft[] = [], context: PendingImport["context"] = null) {
  const { s, p } = await filingFixture();
  if (context?.kind === "group") {
    s.commit(d => { d.groups.push({ id: context.id, name: "品牌", tops: [], extraCompanyIDs: [], notes: "" }); });
    await s.flushWrites();
  }
  for (const item of rows) {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    pdf.setTitle(item.id);
    await p.writeBytes(item.path, await pdf.save());
  }
  s.savePendingImport({ rows, drafts, context, deviceID: s.deviceID, savedAt: Date.now() });
  return { s, p };
}

async function preview(s: Store) {
  const plan = await prepareImportBatch(s, { session: s.filingSession });
  if (plan.kind !== "ready") throw new Error(plan.kind);
  return plan;
}

async function reopen() {
  const s = new Store("/A");
  s.today = "2026-02-01";
  await s.load();
  await s.loadPendingImport();
  return s;
}

describe("按行提交批量导入", () => {
  it("只归档选中的行，保留未选、手工修改和待复核的行及顺序", async () => {
    const edits = row("edited", { typeConfirmed: true, ownerConfirmed: true, issueDate: "2025-11-02",
      expiryDate: "2027-11-02", evidence: ["已手工核对"], folderHint: "项目资料" });
    const excluded = row("skip", { include: false });
    const review = row("review", { needsReview: true, ownerUncertain: true, ownerConfirmed: false, typeConfirmed: true });
    const { s, p } = await setup([edits, row("chosen"), excluded, review]);
    const plan = await preview(s);
    expect(plan.rows.map(r => [r.id, r.state])).toEqual([
      ["edited", "ready"], ["chosen", "ready"], ["skip", "excluded"], ["review", "review"],
    ]);
    expect((await plan.confirm(["chosen"])).kind).toBe("saved");
    const next = await reopen();
    expect(next.data.documents).toHaveLength(2);
    const added = next.data.documents.find(d => d.id !== "receipt")!;
    expect(await p.readBytes(next.fileURL(added))).toEqual(await p.readBytes("/incoming/chosen.pdf"));
    expect(next.pendingImport?.rows).toMatchObject([edits, excluded, review]);
  });

  it("只剩尚未识别的行也能在重启后继续", async () => {
    const remaining = row("later", { recognized: false, confirmed: false, typeID: undefined, owner: undefined });
    const { s } = await setup([row("first"), remaining]);
    expect((await (await preview(s)).confirm(["first"])).kind).toBe("saved");
    const next = await reopen();
    expect(next.pendingImport?.rows.map(r => r.id)).toEqual(["later"]);
    expect(next.pendingImport?.rows[0].recognized).toBe(false);
  });

  it("不同目录的同名文件按行 ID 归档，倒序提交也不会串公司", async () => {
    const a = row("a", { path: "/one/回执.pdf" });
    const b = row("b", { path: "/two/回执.pdf", owner: ref("company", "c2") });
    const { s, p } = await setup([a, row("later"), b]);
    s.commit(d => { d.companies.push({ ...s.data.companies[0], id: "c2", name: "第二家公司" }); });
    await s.flushWrites();
    const plan = await preview(s);
    expect((await plan.confirm(["b", "a"])).kind).toBe("saved");
    const next = await reopen();
    expect(next.pendingImport?.rows.map(r => r.id)).toEqual(["later"]);
    const added = next.data.documents.filter(d => d.id !== "receipt");
    expect(added).toHaveLength(2);
    for (const item of [a, b]) {
      const doc = added.find(d => d.owner.id === item.owner!.id)!;
      expect(await p.readBytes(next.fileURL(doc))).toEqual(await p.readBytes(item.path));
    }
  });

  it("空选择、重复、未知或混入不可提交的行时整组停止，草稿与原件不变", async () => {
    const { s, p } = await setup([row("ok"), row("skip", { include: false }), row("unknownType", { typeID: undefined })]);
    const draft = structuredClone(s.pendingImport);
    const before = await p.readText(s.folder.url("documents"));
    for (const ids of [[], ["ok", "ok"], ["ok", "missing"], ["ok", "skip"], ["ok", "unknownType"]]) {
      expect((await (await preview(s)).confirm(ids)).kind).toBe("invalidSelection");
      expect(s.pendingImport).toEqual(draft);
      expect(await p.readText(s.folder.url("documents"))).toBe(before);
    }
    expect([...p.files.keys()].filter(path => path.startsWith("/A/files/"))).toEqual([]);
  });

  it("同一新公司分两次归档只创建一次、加入一次品牌，其他公司草稿不受影响", async () => {
    const company = { key: "one", name: "新公司", jurisdiction: "HK", registrationNumber: "5678", create: true };
    const other = { ...company, key: "two", name: "另一家公司", registrationNumber: "7890" };
    const forNew = (id: string, key: string) => row(id, { owner: undefined, newCompanyKey: key, ownerConfirmed: true });
    const { s } = await setup([forNew("a", "one"), forNew("b", "one"), forNew("c", "two")], [company, other],
      { kind: "group", id: "brand" });
    expect((await (await preview(s)).confirm(["a"])).kind).toBe("saved");
    const next = await reopen();
    expect(next.data.companies).toHaveLength(2);
    const created = next.data.companies.find(c => c.name === company.name)!;
    expect(created.registrationNumber).toBe("5678");
    expect(next.group("brand")?.extraCompanyIDs).toEqual([created.id]);
    expect(next.pendingImport?.drafts).toEqual([other]);
    const b = next.pendingImport?.rows.find(r => r.id === "b");
    expect(b?.owner).toEqual(ref("company", created.id));
    expect(b?.newCompanyKey).toBeUndefined();
    expect(next.pendingImport?.rows.find(r => r.id === "c")?.newCompanyKey).toBe("two");
    expect((await (await preview(next)).confirm(["b"])).kind).toBe("saved");
    const last = await reopen();
    expect(last.data.companies).toHaveLength(2);
    expect(last.data.documents.filter(d => d.owner.id === created.id)).toHaveLength(2);
    expect(last.group("brand")?.extraCompanyIDs).toEqual([created.id]);
    expect(last.pendingImport?.rows.map(r => r.id)).toEqual(["c"]);
  });

  it("并发确认和重用旧预览只落盘一次，提交完最后一行才清空草稿", async () => {
    const { s, p } = await setup([row("only")]);
    const a = await preview(s), b = await preview(s);
    const results = await Promise.all([a.confirm(["only"]), a.confirm(["only"]), b.confirm(["only"])]);
    expect(results.filter(r => r.kind === "saved")).toHaveLength(1);
    expect((await a.confirm(["only"])).kind).not.toBe("saved");
    const next = await reopen();
    expect(next.pendingImport).toBeNull();
    expect(next.data.documents).toHaveLength(2);
    expect([...p.files.keys()].filter(path => path.startsWith("/A/files/"))).toHaveLength(1);
  });

  it("同一主体的文件按原始行顺序建立版本，保留并列项，较旧材料不覆盖新版本", async () => {
    const { s } = await setup([
      row("first", { keepBoth: false, issueDate: "2026-02-01" }),
      row("later", { keepBoth: false, issueDate: "2026-02-01" }),
      row("extra", { keepBoth: true, issueDate: "2026-01-30" }),
      row("old", { keepBoth: false, issueDate: "2026-01-15" }),
    ]);
    const before = structuredClone(s.data.documents), original = s.data.documents;
    const result = await (await preview(s)).confirm(["old", "extra", "later", "first"]);
    if (result.kind !== "saved") throw new Error(result.kind);
    expect(result.archived.map(r => r.rowID)).toEqual(["first", "later", "extra", "old"]);
    const [first, later, extra, old] = result.archived.map(r => s.data.documents.find(d => d.id === r.documentID)!);
    expect(first.supersededBy).toBe(later.id);
    expect(later.supersededBy).toBeUndefined();
    expect(extra.supersededBy).toBeUndefined();
    expect(old.supersededBy).toBe(later.id);
    expect(original).toEqual(before);
  });

  it("从待整理导入保留原始文件名和来源，只移除已提交的待整理记录", async () => {
    const rows = ["one", "two"].map(id => row(id, { path: `/A/inbox/${id}.pdf` }));
    const { s, p } = await setup(rows);
    const inbox = await Promise.all(rows.map(async ({ id, path }) => ({
      id, fileName: `材料-${id}.pdf`, path: `inbox/${id}.pdf`, sourcePath: `/incoming/材料-${id}.pdf`,
      sha256: await sha256File(path), size: (await p.stat(path)).size, addedOn: s.today, confidence: 1, reasons: [],
    })));
    s.commit(d => { d.inbox = inbox; });
    await s.flushWrites();
    expect((await (await preview(s)).confirm(["two"])).kind).toBe("saved");
    const next = await reopen();
    expect(next.data.inbox.map(i => i.id)).toEqual(["one"]);
    expect(next.pendingImport?.rows.map(r => r.id)).toEqual(["one"]);
    const archived = next.data.documents.find(d => d.id !== "receipt")!;
    expect(archived).toMatchObject({ originalFileName: inbox[1].fileName, sourcePath: inbox[1].sourcePath, sha256: inbox[1].sha256 });
    expect(await sha256File(next.fileURL(archived))).toBe(inbox[1].sha256);
  });
});
