import { describe, expect, it, vi } from "vitest";
import { Store } from "../state/store";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import { filingFixture } from "./filingFixture";

const previous = "旧址“东座”三楼";
const undo = (s: Store, changeID: string, session = s.filingSession) => s.undoAddressChange({ session, changeID });

/** 只通过文件找回这次操作，不复用确认时的闭包或撤销栈。 */
async function restart(today = "2026-02-01") {
  const s = new Store("/A");
  s.today = today;
  await s.load();
  expect(s.loadFailed).toBe(false);
  return s;
}

async function save(s: Store, mode: "fill" | "correction" | "formal", address: string, effectiveOn = s.today) {
  const plan = s.previewAddressChange({ session: s.filingSession, companyID: "c1", mode, address, effectiveOn });
  if (plan.kind !== "ready") throw new Error(plan.kind);
  const result = await plan.confirm();
  if (result.kind !== "saved") throw new Error(result.kind);
  return { changeID: result.changeID, key: plan.preview.events[0]?.key };
}

async function setup(mode: "formal" | "fill" | "correction" | "future" = "formal") {
  const { s, p } = await filingFixture();
  const company = s.company("c1")!;
  const doc = { ...s.data.documents[0], id: "current", typeID: "hk.br", filePath: "files/current.txt" };
  const marked = { ...doc, id: "marked", needsUpdate: true, filePath: "files/marked.txt" };
  for (const d of [doc, marked, s.data.documents[0]]) await p.writeText(s.fileURL(d), "示例文件");
  s.commit(d => {
    d.companies[0].registeredAddress = mode === "fill" ? "" : previous;
    d.companies.push({ ...company, id: "c2", name: "另一家公司" });
    d.library.documentTypes.push({ ...s.data.library.documentTypes[0], id: doc.typeID, category: "商业登记" });
    d.documents.push(doc, marked);
  });
  await s.flushWrites();
  const saved = mode === "future" ? await save(s, "formal", "新地址", "2026-03-01") : await save(s, mode, "新地址");
  const contents = () => Promise.all(["companies", "changes", "documents", "obligations"].map(k => p.readText(s.folder.url(k))));
  return { p, s: await restart(), ...saved, session: s.filingSession, contents };
}

describe("重启后从注册地址历史撤销", () => {
  it("整包备份恢复后可从新档案撤销，原目录不受影响", async () => {
    const { s, changeID, contents } = await setup();
    const before = await contents();
    await exportBackup(s, "/out/archive.zip");
    const copy = new Store("/B");
    copy.today = s.today;
    await copy.load();
    await restoreBackup(copy, await readBackup("/out/archive.zip"));
    expect(copy.errorMessage).toBeNull();
    expect((await undo(copy, changeID, s.filingSession)).kind).toBe("sessionMismatch");
    expect((await undo(copy, changeID)).kind).toBe("undone");
    expect(copy.company("c1")!.registeredAddress).toBe(previous);
    expect(copy.data.documents.filter(d => d.needsUpdate).map(d => d.id)).toEqual(["marked"]);
    expect(await contents()).toEqual(before);
  });

  it("只撤销这次正式变更、关联申报和新增标记，保留其他编辑，不能重复撤销", async () => {
    const { s, changeID, key } = await setup();
    expect(s.openObligations.some(o => o.key === key)).toBe(true);
    expect(s.data.documents.filter(d => d.needsUpdate).map(d => d.id).sort()).toEqual(["current", "marked"]);
    s.editCompanyField(s.company("c2")!, "registeredAddress", "另一家公司新址", "注册地址");
    s.commit(d => {
      d.companies[0].notes = "新公司备注";
      d.documents.find(x => x.id === "receipt")!.notes = "新回执备注";
    });
    await s.flushWrites();
    expect((await undo(s, changeID)).kind).toBe("undone");
    const next = await restart();
    expect(next.company("c1")).toMatchObject({ registeredAddress: previous, notes: "新公司备注" });
    expect(next.company("c2")!.registeredAddress).toBe("另一家公司新址");
    expect(next.data.documents.find(d => d.id === "receipt")!.notes).toBe("新回执备注");
    expect(next.data.documents.filter(d => d.needsUpdate).map(d => d.id)).toEqual(["marked"]);
    expect(next.data.changes.some(c => c.id === changeID)).toBe(false);
    expect(next.allObligations.some(o => o.key === key)).toBe(false);
    expect(await undo(next, changeID)).toEqual({ kind: "conflict", reason: "missingEvidence" });
  });

  it.each(["fill", "correction", "future"] as const)("撤销 %s 后跨过预约生效日也不再应用", async mode => {
    const { s, changeID } = await setup(mode);
    expect(s.company("c1")!.registeredAddress).toBe(mode === "future" ? previous : "新地址");
    if (mode === "future") expect(s.pendingChanges("c1")).toMatchObject([{ id: changeID }]);
    expect((await undo(s, changeID)).kind).toBe("undone");
    const next = await restart("2026-03-02");
    expect(next.company("c1")!.registeredAddress).toBe(mode === "fill" ? "" : previous);
    expect(next.data.changes.some(c => c.id === changeID)).toBe(false);
    expect(next.data.documents.filter(d => d.needsUpdate).map(d => d.id)).toEqual(["marked"]);
  });

  it.each([
    ["交办", "filingHandled"], ["办结", "filingHandled"], ["后续预约", "addressChanged"],
    ["标记文件被编辑", "missingEvidence"],
  ])("已有%s时说明拒绝原因，不修改档案", async (action, reason) => {
    const { s, changeID, key, contents } = await setup();
    const filing = s.openObligations.find(o => o.key === key)!;
    if (action === "交办") s.confirmSent([filing]);
    if (action === "办结") s.complete(filing, undefined, { toast: false });
    if (action === "后续预约") await save(s, "formal", "后续新址", "2026-04-01");
    if (action === "标记文件被编辑") s.commit(d => { d.documents.find(x => x.id === "current")!.notes = "已复核"; });
    await s.flushWrites();
    const next = await restart(), before = await contents();
    expect(await undo(next, changeID)).toEqual({ kind: "conflict", reason });
    expect(await contents()).toEqual(before);
    expect(next.company("c1")!.registeredAddress).toBe("新地址");
  });

  it("旧版只有摘要，即使看起来能提取出原地址也不能据此撤销", async () => {
    const { s } = await filingFixture();
    s.commit(d => {
      d.companies[0].registeredAddress = "新地址";
      d.changes.push({ id: "legacy", companyID: "c1", kind: "addressChange", recordedOn: s.today,
        effectiveOn: s.today, summary: "注册地址由“原地址”改为“新地址”" });
    });
    await s.flushWrites();
    const next = await restart();
    expect(await undo(next, "legacy")).toEqual({ kind: "conflict", reason: "missingEvidence" });
    expect(next.company("c1")!.registeredAddress).toBe("新地址");
  });

  it("旧申报以 changeID 指向本次变更时，已有办理记录优先于后续地址变化", async () => {
    const { s, changeID, contents } = await setup();
    s.commit(d => {
      d.records.push({ key: "legacy-entry", changeID, companyID: "c1", ruleID: "hk.address-change",
        dueDate: "2026-02-16", status: "done", note: "" });
    });
    await save(s, "correction", "后续地址");
    const next = await restart(), before = await contents();
    expect(await undo(next, changeID)).toEqual({ kind: "conflict", reason: "filingHandled" });
    expect(await contents()).toEqual(before);
  });

  it("后续改回同一地址仍不能越过中间记录撤销", async () => {
    const { s, changeID } = await setup();
    await save(s, "correction", "中间地址");
    await save(s, "correction", "新地址");
    expect(await undo(s, changeID)).toEqual({ kind: "conflict", reason: "addressChanged" });
    expect(s.company("c1")!.registeredAddress).toBe("新地址");
  });

  it("撤销依据完整但当前地址不同，即使没有新增变更记录也能识别", async () => {
    const { s, changeID } = await setup();
    s.commit(d => { d.companies[0].registeredAddress = "后来改过的地址"; });
    expect(await undo(s, changeID)).toEqual({ kind: "conflict", reason: "addressChanged" });
    expect(s.company("c1")!.registeredAddress).toBe("后来改过的地址");
  });

  it("撤销写入期间档案被编辑，回滚后报告原依据已失效，保留新编辑", async () => {
    const { p, s, changeID } = await setup();
    const write = p.writeText.bind(p);
    let edited = false;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      await write(path, text);
      if (edited || path !== s.folder.url("changes")) return;
      edited = true;
      s.commit(d => { d.companies[0].notes = "稍后录入的备注"; });
    });
    expect(await undo(s, changeID)).toEqual({ kind: "conflict", reason: "missingEvidence" });
    expect(edited).toBe(true);
    await s.flushWrites();
    const next = await restart();
    expect(next.company("c1")).toMatchObject({ registeredAddress: "新地址", notes: "稍后录入的备注" });
    expect(next.data.changes.some(c => c.id === changeID)).toBe(true);
    expect((await undo(next, changeID)).kind).toBe("undone");
  });

  it("旧会话与同步盘的新改动均阻止撤销", async () => {
    const { s, p, session, changeID, contents } = await setup();
    expect((await undo(s, changeID, session)).kind).toBe("sessionMismatch");
    await p.writeText(s.folder.url("companies"), JSON.stringify(s.data.companies.map(c => ({ ...c, notes: "外部改动" }))));
    const before = await contents();
    expect((await undo(s, changeID)).kind).toBe("externalChange");
    expect(await contents()).toEqual(before);
  });

  it("撤销写盘失败时恢复所有集合，原请求可以重试", async () => {
    const { s, p, changeID, contents } = await setup();
    const before = await contents(), write = p.writeText.bind(p);
    let fail = true;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      await write(path, text);
      if (fail && path === s.folder.url("documents")) { fail = false; throw new Error("模拟写入中断"); }
    });
    expect((await undo(s, changeID)).kind).toBe("saveFailed");
    expect(await contents()).toEqual(before);
    expect(s.company("c1")!.registeredAddress).toBe("新地址");
    expect((await undo(s, changeID)).kind).toBe("undone");
    expect((await restart()).company("c1")!.registeredAddress).toBe(previous);
  });
});

describe("预约实际生效和撤销依据", () => {
  it.each(["2026-02-10", "2026-03-10"])("跨日生效后逐条恢复实际前值，第二笔生效日为 %s", async secondDay => {
    const { s } = await filingFixture();
    s.commit(d => { d.companies[0].registeredAddress = previous; });
    const a = await save(s, "formal", "甲址", "2026-03-10");
    const b = await save(s, "formal", "乙址", secondDay);
    const [first, last] = secondDay === "2026-02-10" ? [b, a] : [a, b];
    const firstAddress = first === b ? "乙址" : "甲址";
    const now = await restart("2026-03-11");
    await now.flushWrites();
    expect(now.company("c1")!.registeredAddress).toBe(last === a ? "甲址" : "乙址");
    expect(await undo(now, first.changeID)).toEqual({ kind: "conflict", reason: "addressChanged" });
    const next = await restart(now.today);
    expect((await undo(next, last.changeID)).kind).toBe("undone");
    expect(next.company("c1")!.registeredAddress).toBe(firstAddress);
    expect(next.applyDuePendingChanges()).toBe(0);
    expect((await undo(next, first.changeID)).kind).toBe("undone");
    expect((await restart(now.today)).company("c1")!.registeredAddress).toBe(previous);
  });

  it("预约生效前修改了地址，取消预约保留当前地址", async () => {
    const { s, changeID } = await setup("future");
    s.commit(d => { d.companies[0].registeredAddress = "核实过的地址"; });
    await s.flushWrites();
    expect((await undo(s, changeID)).kind).toBe("undone");
    expect((await restart("2026-04-01")).company("c1")!.registeredAddress).toBe("核实过的地址");
  });

  it.each(["生效日", "记录前值", "记录后值", "重复标识", "标记清单", "新版本", "后续更名"] as const)(
    "出现%s变化时整笔停止，不能清除其他变更需要的文件标记", async kind => {
      const { s, changeID, contents } = await setup();
      s.commit(d => {
        const change = d.changes.find(c => c.id === changeID)!;
        if (kind === "生效日") change.effectiveOn = "2026-01-23";
        if (kind === "记录前值") change.addressUndo!.before = "手工改写";
        if (kind === "记录后值") change.addressUndo!.after = "手工改写";
        if (kind === "重复标识") d.changes.push({ ...change });
        if (kind === "标记清单") change.addressUndo!.markedDocumentIDs = ["marked"];
        if (kind === "新版本") d.documents.find(x => x.id === "current")!.supersededBy = "second";
        if (kind === "后续更名") d.changes.push({
          id: "later", companyID: "c1", kind: "nameChange", summary: "公司更名", effectiveOn: s.today, recordedOn: s.today,
        });
      });
      await s.flushWrites();
      const next = await restart(), before = await contents();
      expect(await undo(next, changeID)).toEqual({ kind: "conflict", reason: "missingEvidence" });
      expect(await contents()).toEqual(before);
    });

  it("同一标识并发撤销只生效一次，旧回调不会重写新会话", async () => {
    const { s } = await filingFixture();
    const plan = s.previewAddressChange({ session: s.filingSession, companyID: "c1", mode: "fill", address: "补填" });
    if (plan.kind !== "ready") throw new Error(plan.kind);
    const saved = await plan.confirm();
    if (saved.kind !== "saved") throw new Error(saved.kind);
    await s.load();
    expect((await saved.undo()).kind).toBe("sessionMismatch");
    const results = await Promise.all([undo(s, saved.changeID), undo(s, saved.changeID)]);
    expect(results).toEqual([{ kind: "undone" }, { kind: "conflict", reason: "missingEvidence" }]);
    expect(s.company("c1")!.registeredAddress).toBe("");
  });
});
