import { describe, expect, it, vi } from "vitest";
import type { Store } from "../state/store";
import { filingFixture } from "./filingFixture";

async function setup(previousAddress = "原地址") {
  const { s, p } = await filingFixture();
  const company = s.company("c1")!;
  const receipt = s.data.documents[0];
  const type = { ...s.data.library.documentTypes[0], id: "hk.br", name: "商业登记证", category: "商业登记" };
  const document = (id: string, companyID = "c1") => ({
    ...receipt, id, typeID: type.id, owner: { kind: "company" as const, id: companyID }, filePath: "files/" + id + ".txt",
  });
  const docs = [
    document("current"), { ...document("marked"), needsUpdate: true },
    { ...document("old"), supersededBy: "current" }, document("other", "c2"),
  ];
  for (const doc of [receipt, ...docs]) await p.writeText(s.fileURL(doc), "示例文件");
  s.commit(d => {
    d.companies[0].registeredAddress = previousAddress;
    d.companies.push({ ...company, id: "c2", name: "另一家公司" });
    d.library.documentTypes.push(type);
    d.documents.push(...docs);
  });
  await s.flushWrites();
  await s.checkFiles(true);
  const request = {
    session: s.filingSession, companyID: "c1", mode: "formal" as const, address: "新地址", effectiveOn: s.today,
  };
  return { s, p, request };
}

function ready(result: ReturnType<Store["previewAddressChange"]>) {
  if (result.kind !== "ready") throw new Error(result.kind);
  return result;
}

describe("注册地址变更", () => {
  it("预览为只读，列出申报和本公司现行受影响文件", async () => {
    const { s, request } = await setup();
    const before = s.data;
    const save = vi.spyOn(s, "persist");
    const saveCollections = vi.spyOn(s.folder, "saveCollections");
    const { preview } = ready(s.previewAddressChange(request));
    expect(preview).toMatchObject({
      previousAddress: "原地址", address: "新地址",
      events: [{ ruleID: "hk.address-change", name: "注册地址变更通知", due: "2026-02-16" }],
    });
    expect(preview.documents.map(d => d.id).sort()).toEqual(["current", "marked"]);
    expect(s.data).toBe(before);
    expect(s.canUndo).toBe(false);
    expect(save).not.toHaveBeenCalled();
    expect(saveCollections).not.toHaveBeenCalled();
  });

  it("补填和更正均留下更正记录，不触发申报或文件更新", async () => {
    const { s, request } = await setup("");
    const before = s.allObligations.map(o => o.key);
    const docs = s.data.documents;
    for (const mode of ["fill", "correction"] as const) {
      const address = mode === "fill" ? "首次填写" : "修正错字";
      const plan = ready(s.previewAddressChange({ session: request.session, companyID: "c1", mode, address }));
      expect(plan.preview).toMatchObject({ events: [], documents: [], change: { correction: true } });
      expect((await plan.confirm()).kind).toBe("saved");
      expect(s.company("c1")!.registeredAddress).toBe(address);
      expect(s.data.changes.at(-1)).toMatchObject({ kind: "addressChange", companyID: "c1", correction: true });
    }
    expect(s.allObligations.map(o => o.key)).toEqual(before);
    expect(s.data.documents).toEqual(docs);
  });

  it("正式变更按预览身份生成申报，保留证据，只有直接归属的现行相关文件被标记", async () => {
    const { s, p, request } = await setup();
    const plan = ready(s.previewAddressChange({ ...request, evidenceDocumentID: "receipt" }));
    const key = "hk.address-change|c1|2026-02-16|" + plan.preview.change.id;
    expect(plan.preview.events[0].key).toBe(key);
    expect((await plan.confirm()).kind).toBe("saved");
    const history = JSON.parse(await p.readText("/A/data/changes.json"));
    expect(history.at(-1)).toMatchObject({
      id: plan.preview.change.id, companyID: "c1", kind: "addressChange", effectiveOn: s.today,
      recordedOn: s.today, evidenceDocumentID: "receipt",
    });
    await s.load();
    expect(s.company("c1")!.registeredAddress).toBe("新地址");
    expect(s.openObligations.filter(o => o.key === key)).toHaveLength(1);
    expect(s.data.documents.filter(d => d.needsUpdate).map(d => d.id).sort()).toEqual(["current", "marked"]);
  });

  it("预览和正式申报都遵守公司的规则覆盖", async () => {
    const { s, request } = await setup();
    s.commit(d => {
      d.companies[0].ruleOverrides = {
        "hk.address-change": { schedule: { kind: "event", event: "addressChange", days: 3 } },
      };
    });
    await s.flushWrites();
    const plan = ready(s.previewAddressChange(request));
    expect(plan.preview.events).toMatchObject([{ due: "2026-02-04" }]);
    expect((await plan.confirm()).kind).toBe("saved");
    expect(s.openObligations.find(o => o.key === plan.preview.events[0].key)?.due).toBe("2026-02-04");
  });

  it("两次未来变更逆序录入，跨过两个生效日后按生效先后应用一次", async () => {
    const { s, request } = await setup();
    for (const [effectiveOn, address] of [["2026-03-10", "三月地址"], ["2026-02-10", "二月地址"]]) {
      const plan = ready(s.previewAddressChange({ ...request, effectiveOn, address }));
      expect(plan.preview.change.pending).toEqual({ field: "registeredAddress", value: address });
      expect((await plan.confirm()).kind).toBe("saved");
      expect(s.company("c1")!.registeredAddress).toBe("原地址");
    }
    expect(s.pendingChanges("c1")).toHaveLength(2);
    s.today = "2026-03-12";
    expect(s.applyDuePendingChanges()).toBe(2);
    expect(s.company("c1")!.registeredAddress).toBe("三月地址");
    expect(s.pendingChanges("c1")).toHaveLength(0);
    expect(s.applyDuePendingChanges()).toBe(0);
    await s.flushWrites();
    await s.load();
    expect(s.company("c1")!.registeredAddress).toBe("三月地址");
    expect(s.data.changes.filter(c => c.appliedOn === "2026-03-12")).toHaveLength(2);
  });

  it("拒绝空地址、未改变的地址及缺失或无效的正式生效日", async () => {
    const { s, request } = await setup();
    const before = s.data;
    for (const patch of [{ address: "  " }, { address: "原地址" }, { effectiveOn: undefined }, { effectiveOn: "2026-02-30" }]) {
      expect(s.previewAddressChange({ ...request, ...patch })).toMatchObject({ kind: "invalid", reason: expect.any(String) });
    }
    expect(s.data).toBe(before);
  });

  it("拒绝不存在、已被替代、属于另一家公司或缺少原件的证据", async () => {
    const { s, p, request } = await setup();
    await p.removeFile(s.fileURL(s.data.documents.find(d => d.id === "receipt")!));
    await s.checkFiles(true);
    for (const evidenceDocumentID of ["unknown", "old", "other", "receipt"]) {
      expect(s.previewAddressChange({ ...request, evidenceDocumentID })).toMatchObject({ kind: "invalid" });
    }
  });

  it("同一路径重新载入使旧请求和待确认预览都失效", async () => {
    const { s, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    await s.load();
    const before = s.data;
    expect(s.previewAddressChange(request).kind).toBe("sessionMismatch");
    expect((await plan.confirm()).kind).toBe("sessionMismatch");
    expect(s.data).toBe(before);
  });
});

describe("注册地址提交前复核", () => {
  it("重复确认只写入一次，不能篡改预览或通过修改原请求更换公司", async () => {
    const { s, request } = await setup();
    const result = ready(s.previewAddressChange(request));
    request.companyID = "c2";
    request.address = "改动过的输入";
    expect(Object.isFrozen(result.preview.change)).toBe(true);
    const replies = await Promise.all([result.confirm(), result.confirm()]);
    expect(replies.map(r => r.kind)).toEqual(["saved", "conflict"]);
    expect(s.company("c1")!.registeredAddress).toBe("新地址");
    expect(s.company("c2")!.registeredAddress).not.toBe("改动过的输入");
    expect(s.data.changes.filter(c => c.id === result.preview.change.id)).toHaveLength(1);
  });

  it("预览后地址、规则、文件版本、依据或日期变化均不能直接确认", async () => {
    const { s, p, request } = await setup();
    const changes = [
      () => s.commit(d => { d.companies[0].registeredAddress = "别人刚输入的地址"; }),
      () => s.commit(d => { d.companies[0].disabledRuleIDs.push("hk.address-change"); }),
      () => s.commit(d => { d.documents.find(x => x.id === "current")!.supersededBy = "marked"; }),
      () => { s.today = "2026-02-02"; },
      () => p.removeFile(s.fileURL(s.data.documents[0])),
    ];
    for (const change of changes) {
      const plan = ready(s.previewAddressChange({ ...request, evidenceDocumentID: "receipt" }));
      await change();
      await s.flushWrites();
      const before = s.data;
      expect((await plan.confirm()).kind).toBe("conflict");
      expect(s.data).toBe(before);
    }
  });

  it("外部修改集合后拒绝覆盖，保留刚写入的档案", async () => {
    const { s, p, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const external = JSON.stringify([{ ...s.company("c1"), registeredAddress: "同步盘新地址" }]);
    await p.writeText("/A/data/companies.json", external);
    expect((await plan.confirm()).kind).toBe("externalChange");
    expect(await p.readText("/A/data/companies.json")).toBe(external);
    expect(s.company("c1")!.registeredAddress).toBe("原地址");
  });

  it("兼容内置在任情况证明、旧在职证明，已注销时不预告申报", async () => {
    const { s, request } = await setup();
    for (const category of ["在任情况证明", "在职证明"]) {
      s.commit(d => {
        d.library.documentTypes.find(t => t.id === "hk.br")!.category = category;
        d.companies[0].status = "dissolved";
      });
      const { preview } = ready(s.previewAddressChange(request));
      expect(preview.documents.map(d => d.id).sort()).toEqual(["current", "marked"]);
      expect(preview.events).toEqual([]);
      expect(s.previewChangeEvents("addressChange", "c1", s.today)).toEqual([]);
    }
    await s.flushWrites();
  });
});

describe("注册地址写入、失败回滚和撤销", () => {
  it("最后一个集合保存失败时恢复全部原文，原预览可重试", async () => {
    const { s, p, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const before = s.data;
    const contents = () => Promise.all(["changes", "companies", "documents"].map(name => p.readText("/A/data/" + name + ".json")));
    const original = await contents();
    const write = p.writeText.bind(p);
    let fail = true;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      await write(path, text);
      if (fail && path.endsWith("/data/documents.json")) { fail = false; throw new Error("模拟写入中断"); }
    });
    expect((await plan.confirm()).kind).toBe("saveFailed");
    expect(s.loadFailed).toBe(false);
    expect(s.data).toBe(before);
    expect(await contents()).toEqual(original);
    expect((await plan.confirm()).kind).toBe("saved");
  });

  it("回滚本身失败时进入保护状态，不接受下一次写入", async () => {
    const { s, p, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const write = p.writeText.bind(p);
    const session = s.filingSession;
    const saved = await p.readText("/A/data/documents.json");
    let queue = true;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      if (path.endsWith("/data/companies.json")) {
        if (queue) {
          queue = false;
          s.commit(d => { d.documents[0].notes = "尚未写入的备注"; });
        }
        throw new Error("文件不可写");
      }
      await write(path, text);
    });
    expect((await plan.confirm()).kind).toBe("recoveryRequired");
    await s.flushWrites();
    await s.reloadIfChangedElsewhere();
    expect(s.filingSession).toBe(session);
    expect(await p.readText("/A/data/documents.json")).toBe(saved);
    expect(s.loadFailed).toBe(true);
    expect((await plan.confirm()).kind).toBe("unavailable");
    expect(s.previewAddressChange(request).kind).toBe("unavailable");
  });

  it("地址提交和撤销后，旧的整表撤销均不能覆盖地址，其他集合仍可撤销", async () => {
    const { s, request } = await setup();
    const separate = s.commit(d => { d.settings.calendarName = "其他改动"; }, { label: "修改设置" });
    const related = s.commit(d => { d.companies[0].notes = "提交前"; }, { label: "旧公司快照" });
    const result = await ready(s.previewAddressChange(request)).confirm();
    if (result.kind !== "saved") throw new Error(result.kind);
    expect(s.hasUndoID(related.undoID!)).toBe(false);
    expect(s.undoID(separate.undoID!)).toBe(true);
    expect(s.company("c1")!.registeredAddress).toBe("新地址");
    const later = s.commit(d => { d.companies[0].notes = "提交后"; }, { label: "新公司快照" });
    expect((await result.undo()).kind).toBe("undone");
    expect(s.hasUndoID(later.undoID!)).toBe(false);
    expect(s.company("c1")).toMatchObject({ registeredAddress: "原地址", notes: "提交后" });
    expect(s.canRedo).toBe(false);
  });

  it("写盘中又出现编辑时回滚这次地址操作，并按顺序写回后续编辑", async () => {
    const { s, p, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const write = p.writeText.bind(p);
    let edit = true;
    vi.spyOn(p, "writeText").mockImplementation(async (path, text) => {
      if (edit && path.endsWith("/data/changes.json")) {
        edit = false;
        s.commit(d => { d.companies[0].notes = "写入期间的编辑"; });
      }
      await write(path, text);
    });
    expect((await plan.confirm()).kind).toBe("conflict");
    await s.flushWrites();
    await s.load();
    expect(s.company("c1")).toMatchObject({ registeredAddress: "原地址", notes: "写入期间的编辑" });
    expect(s.data.changes.some(c => c.id === plan.preview.change.id)).toBe(false);
  });

  it("撤销只恢复本次地址、变更及新增的更新标记，保留其他编辑", async () => {
    const { s, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const result = await plan.confirm();
    if (result.kind !== "saved") throw new Error(result.kind);
    s.commit(d => {
      d.companies[0].notes = "补充资料";
      d.documents[0].notes = "文件备注";
    });
    expect((await result.undo()).kind).toBe("undone");
    expect((await result.undo()).kind).toBe("conflict");
    expect((await plan.confirm()).kind).toBe("conflict");
    await s.load();
    expect(s.company("c1")).toMatchObject({ registeredAddress: "原地址", notes: "补充资料" });
    expect(s.data.documents[0].notes).toBe("文件备注");
    expect(s.data.documents.filter(d => d.needsUpdate).map(d => d.id)).toEqual(["marked"]);
    expect(s.data.changes.some(c => c.id === plan.preview.change.id)).toBe(false);
    expect(s.openObligations.some(o => o.key === plan.preview.events[0].key)).toBe(false);
  });

  it.each([
    ["filing", "filingHandled"], ["address", "addressChanged"], ["document", "missingEvidence"],
  ])("已有后续相关操作 %s 时原会话撤销也说明原因", async (what, reason) => {
    const { s, request } = await setup();
    const plan = ready(s.previewAddressChange(request));
    const result = await plan.confirm();
    if (result.kind !== "saved") throw new Error(result.kind);
    if (what === "filing") s.setObligationNote(s.openObligations.find(o => o.key === plan.preview.events[0].key)!, "已开始办理");
    if (what === "address") s.editCompanyField(s.company("c1")!, "registeredAddress", "后续更正", "注册地址");
    if (what === "document") s.commit(d => { d.documents.find(x => x.id === "current")!.notes = "已复核"; });
    const before = s.data;
    expect(await result.undo()).toEqual({ kind: "conflict", reason });
    expect(s.data).toBe(before);
  });
});
