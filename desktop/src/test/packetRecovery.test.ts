import { describe, expect, it, vi } from "vitest";
import { preparePacketExport } from "../services/packetPlan";
import { filingFixture } from "./filingFixture";

async function setup(withMissing = false) {
  const { p, s } = await filingFixture();
  const receipt = s.data.documents[0], source = s.fileURL(receipt);
  await p.writeText(source, "fixture receipt");
  if (withMissing) {
    s.commit(d => {
      d.library.documentTypes.push({ ...d.library.documentTypes[0], id: "letter", name: "证明", category: "证明" });
      d.documents.push({ ...receipt, id: "missing", typeID: "letter", filePath: "files/示例/missing.txt", originalFileName: "missing.txt" });
    });
    await s.flushWrites();
  }
  await s.checkFiles(true);
  const plan = await preparePacketExport(s, {
    session: s.filingSession, companyID: "c1", templateID: "local-template",
    extraDocumentIDs: withMissing ? ["missing"] : [],
  });
  if (plan.kind !== "ready") throw new Error(plan.kind);
  const history = () => s.folder.load("sends");
  const outputs = () => p.listDir(s.folder.packetsDir);
  return { p, s, source, plan, history, outputs };
}

describe("文件包生成中断与恢复", () => {
  it("处理过程中取消不发布、不记历史，原计划可以再试", async () => {
    const { plan, outputs, history, s } = await setup();
    const controller = new AbortController();
    const result = await plan.generate({
      signal: controller.signal,
      onProgress: done => { if (done > 0) controller.abort(); },
    });
    expect(result.kind).toBe("cancelled");
    expect(await outputs()).toEqual([]);
    expect(s.data.sends).toHaveLength(1);
    expect(await history()).toHaveLength(1);
    expect((await plan.generate()).kind).toBe("generated");
    expect(await outputs()).toHaveLength(1);
  });

  it("连点生成只发布一次，成功后不再复用计划", async () => {
    const { plan, outputs, history } = await setup();
    const first = plan.generate();
    expect((await plan.generate()).kind).toBe("busy");
    expect((await first).kind).toBe("generated");
    expect((await plan.generate()).kind).toBe("alreadyGenerated");
    expect(await outputs()).toHaveLength(1);
    expect(await history()).toHaveLength(2);
  });

  it.each(["sessionMismatch", "changed"])("材料处理后会话或公司变动，发布前返回 %s", async expected => {
    const { s, plan, outputs, history } = await setup();
    const result = await plan.generate({
      onItem: (_, state) => {
        if (state !== "done") return;
        if (expected === "sessionMismatch") s.resetFilingSession();
        else s.commit(d => { d.companies[0].name = "示例公司新名称"; });
      },
    });
    await s.flushWrites();
    expect(result.kind).toBe(expected);
    expect(await outputs()).toEqual([]);
    expect(s.data.sends).toHaveLength(1);
    expect(await history()).toHaveLength(1);
  });

  it.each(["sends", "templates"])("生成中同步盘改写 %s.json，发布前复核并保留外部版本", async name => {
    const { s, p, plan, source, outputs } = await setup();
    const target = name === "sends" ? s.folder.url(name) : s.folder.templatesFile;
    const synced = (await p.readText(target)) + "\n";
    // 在首次检查落盘状态之后、发布前模拟外部同步。内存数据与 JSON 语义保持不变。
    const read = p.readBytes.bind(p);
    vi.spyOn(p, "readBytes").mockImplementation(async path => {
      const bytes = await read(path);
      if (path === source) await p.writeText(target, synced);
      return bytes;
    });
    expect((await plan.generate()).kind).toBe("unavailable");
    expect((await plan.saveDefaults({ watermark: true })).kind).toBe("unavailable");
    expect(await p.readText(target)).toBe(synced);
    expect(await outputs()).toEqual([]);
    expect(s.data.sends).toHaveLength(1);
  });

  it("ZIP 已发布但历史写入失败时只重试保存，不重复导出或追加记录", async () => {
    const { s, p, plan, outputs, history } = await setup();
    vi.spyOn(s.folder, "save").mockRejectedValueOnce(new Error("磁盘不足"));
    const result = await plan.generate();
    if (result.kind !== "historyUnconfirmed") throw new Error(result.kind);
    expect((await p.stat(result.path)).exists).toBe(true);
    expect(s.unsaved.has("sends")).toBe(true);
    expect(s.data.sends).toHaveLength(2);
    expect(await history()).toHaveLength(1);
    expect((await plan.generate()).kind).toBe("alreadyGenerated");
    await s.retrySave();
    expect(s.unsaved.has("sends")).toBe(false);
    expect(await history()).toMatchObject([{ id: s.data.sends[0].id, path: result.path }, { id: "package1" }]);
    expect((await plan.generate()).kind).toBe("alreadyGenerated");
    expect(await outputs()).toHaveLength(1);
  });

  it("写 ZIP 期间同步改写历史时保留文件并明确告知，不覆盖他人记录", async () => {
    const { p, s, plan, outputs } = await setup();
    const copy = p.copyFile.bind(p);
    const target = s.folder.url("sends");
    const external = JSON.stringify([{ ...s.data.sends[0], id: "synced" }]);
    vi.spyOn(p, "copyFile").mockImplementationOnce(async (from, to) => {
      await copy(from, to);
      await p.writeText(target, external);
    });
    expect((await plan.generate()).kind).toBe("historyUnconfirmed");
    expect((await plan.generate()).kind).toBe("alreadyGenerated");
    expect(await p.readText(target)).toBe(external);
    expect(s.unsaved.size).toBe(0);
    expect(await outputs()).toHaveLength(1);
  });

  it("预检已知缺源时须明确确认部分包，历史只记录实际放入的材料", async () => {
    const { plan, outputs, history } = await setup(true);
    expect(plan.preview.files).toMatchObject([
      { documentID: "receipt", included: true }, { documentID: "missing", included: false, reason: "源文件不可用" },
    ]);
    expect(await plan.generate()).toMatchObject({ kind: "needsReview", risks: [{ kind: "partial" }] });
    expect(await outputs()).toEqual([]);
    const result = await plan.generate({ acknowledged: plan.preview.risks.map(r => r.id) });
    expect(result).toMatchObject({
      kind: "generated", result: { files: 1, complete: false, missing: 1, missingMaterials: [{ reason: "源文件不可用" }] },
    });
    expect(await history()).toMatchObject([
      { files: 1, missing: 1, materials: [{ documentID: "receipt" }] }, { id: "package1" },
    ]);
  });
});
