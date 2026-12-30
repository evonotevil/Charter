import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import type { PacketWatermark } from "../domain/models";
import { sha256Bytes } from "../services/hash";
import { preparePacketExport } from "../services/packetPlan";
import { defaultWatermark } from "../services/watermark";
import { filingFixture } from "./filingFixture";

const original = "receipt A";
async function setup() {
  const { p, s } = await filingFixture();
  const source = s.fileURL(s.data.documents[0]);
  await p.writeText(source, original);
  await s.checkFiles(true);
  const request = { session: s.filingSession, companyID: "c1", templateID: "local-template" };
  return { p, s, source, request };
}

function ready(plan: Awaited<ReturnType<typeof preparePacketExport>>) {
  if (plan.kind !== "ready") throw new Error(plan.kind);
  return plan;
}
const approved = (plan: ReturnType<typeof ready>) => ({ acknowledged: plan.preview.risks.map(r => r.id) });

describe("一次性外发文件包计划", () => {
  it("审阅只读，临时水印和接收方不改动模板、偏好或另一份计划", async () => {
    const { p, s, request } = await setup();
    const before = s.data;
    const prefs = structuredClone(p.prefs);
    const save = vi.spyOn(s, "persist");
    const saveTemplate = vi.spyOn(s.folder, "saveTemplates");
    const watermark: PacketWatermark = { enabled: true, settings: defaultWatermark(), skip: [], stripMeta: true };
    const once = ready(await preparePacketExport(s, { ...request, watermark, recipient: "临时银行" }));
    const another = ready(await preparePacketExport(s, request));
    expect(once.preview.risks.length).toBeGreaterThan(0); // TXT 无法加水印或清除信息
    expect(another.preview.files).toMatchObject([
      { documentID: "receipt", included: true, watermarkText: "", stripMeta: false },
    ]);
    expect(s.data).toBe(before);
    expect(p.prefs).toEqual(prefs);
    expect(save).not.toHaveBeenCalled();
    expect(saveTemplate).not.toHaveBeenCalled();
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
  });

  it("原样例外未经确认时拒绝生成，不写 ZIP 和导出记录", async () => {
    const { p, s, request } = await setup();
    const before = s.data.sends;
    const watermark: PacketWatermark = { enabled: false, settings: defaultWatermark(), skip: [], stripMeta: true };
    const plan = ready(await preparePacketExport(s, { ...request, watermark }));
    expect(plan.preview.risks.length).toBeGreaterThan(0);
    expect((await plan.generate({ acknowledged: [] })).kind).toBe("needsReview");
    expect(s.data.sends).toBe(before);
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
  });

  it("只把明确选中的类别和水印设置保存为默认，保留旧跳过项，不保存本次接收方和例外", async () => {
    const { p, s, request } = await setup();
    const receipt = s.data.documents[0];
    const extras = ["章程", "合同"].map((category, i) => ({
      type: { ...s.data.library.documentTypes[0], id: "t" + i, name: category, category },
      doc: { ...receipt, id: "d" + i, typeID: "t" + i, filePath: "files/示例/" + i + ".txt" },
    }));
    for (const { doc } of extras) await p.writeText(s.fileURL(doc), doc.id);
    const oldSkip = ["回执|示例一号有限公司"];
    s.commit(d => {
      d.library.packets[0].watermark = { enabled: false, settings: defaultWatermark(), skip: oldSkip, stripMeta: false };
      for (const { type, doc } of extras) {
        d.library.documentTypes.push(type);
        d.documents.push(doc);
      }
    });
    await s.flushWrites();
    await s.checkFiles(true);
    const watermark: PacketWatermark = {
      enabled: true, settings: { ...defaultWatermark(), parts: [{ kind: "text", text: "审阅专用" }] },
      skip: ["extra:d0"], stripMeta: true,
    };
    const plan = ready(await preparePacketExport(s, {
      ...request, watermark, recipient: "临时银行", extraDocumentIDs: ["d0", "d1"],
    }));
    expect(s.data.library.packets[0].categories).toEqual(["回执"]);
    expect((await plan.saveDefaults({ watermark: true, addCategories: ["章程"] })).kind).toBe("saved");
    const saved = JSON.parse(await p.readText(s.folder.templatesFile)).packets[0];
    expect(saved).toEqual(s.data.library.packets[0]);
    expect(saved.categories).toEqual(["回执", "章程"]);
    expect(saved.watermark).toEqual({ ...watermark, skip: oldSkip });
    expect(JSON.stringify(saved)).not.toContain("临时银行");
    expect(s.data.sends).toHaveLength(1);
  });

  it("模板在预览后改变，旧计划不能生成或覆盖新默认值", async () => {
    const { p, s, request } = await setup();
    const watermark: PacketWatermark = { enabled: true, settings: defaultWatermark(), skip: [], stripMeta: true };
    const plan = ready(await preparePacketExport(s, { ...request, watermark, recipient: "示例银行" }));
    s.saveLibrary(l => { l.packets[0].name = "另一个用途"; });
    await s.flushWrites();
    const updated = await p.readText(s.folder.templatesFile);
    expect((await plan.generate(approved(plan))).kind).toBe("changed");
    expect((await plan.saveDefaults({ watermark: true })).kind).toBe("changed");
    expect(await p.readText(s.folder.templatesFile)).toBe(updated);
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
  });

  it("普通原样 ZIP 内含目录和已审阅内容，导出记录已落盘，未标记发送", async () => {
    const { p, s, source, request } = await setup();
    const plan = ready(await preparePacketExport(s, request));
    const out = await plan.generate(approved(plan));
    if (out.kind !== "generated") throw new Error(out.kind);
    expect(out.result).toMatchObject({ complete: true, files: 1, missing: 0, watermarked: 0 });
    const zip = await JSZip.loadAsync(await p.readBytes(out.result.path));
    const entries = Object.values(zip.files).filter(file => !file.dir);
    expect(entries).toHaveLength(2);
    expect(entries.some(file => file.name.endsWith("/00 目录.pdf"))).toBe(true);
    expect(await entries.find(file => file.name.endsWith(".txt"))!.async("string")).toBe(original);
    const records = JSON.parse(await p.readText("/A/data/sends.json"));
    expect(records).toHaveLength(2);
    expect(records[0]).toMatchObject({
      companyID: "c1", packetID: request.templateID, path: out.result.path, files: 1, watermarked: 0,
      materials: [{ documentID: "receipt", sourceSHA256: await sha256Bytes(await p.readBytes(source)), watermarked: false, cleaned: false }],
    });
    expect(records[0].sentOn).toBeUndefined();
    expect(records[1].id).toBe("package1");
    expect(JSON.stringify(records)).not.toContain(original);
  });

  it("同路径同长度替换原件后，纯原样包也必须重新核对", async () => {
    const { p, s, source, request } = await setup();
    const plan = ready(await preparePacketExport(s, request));
    await p.writeText(source, "receipt B");
    expect((await plan.generate(approved(plan))).kind).toBe("changed");
    expect(s.data.sends).toHaveLength(1);
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
  });

  it("生成前与指定记录对比，旧记录提示缺明细，参照记录消失后需重新准备", async () => {
    const { p, s, source, request } = await setup();
    const originalPlan = ready(await preparePacketExport(s, { ...request, compareWithRecordID: "package1" }));
    expect(originalPlan.preview.comparison).toEqual({ kind: "unavailable", reason: "missingMaterials" });
    const first = await originalPlan.generate();
    if (first.kind !== "generated") throw new Error(first.kind);
    await p.writeText(source, "receipt B");
    const next = ready(await preparePacketExport(s, { ...request, compareWithRecordID: first.result.recordID, recipient: "Bank" }));
    expect(next.preview.comparison).toEqual({ kind: "compared", sourceChanged: ["receipt"], recipientChanged: true,
      added: [], removed: [], processingChanged: [] });
    s.commit(d => { d.sends.shift(); });
    await s.flushWrites();
    expect((await next.generate()).kind).toBe("changed");
    expect(await p.listDir(s.folder.packetsDir)).toHaveLength(1);
  });

  it("相同路径重载后旧会话无法生成", async () => {
    const { p, s, request } = await setup();
    const plan = ready(await preparePacketExport(s, request));
    await s.load();
    await s.checkFiles(true);
    expect((await plan.generate(approved(plan))).kind).toBe("sessionMismatch");
    expect(s.data.sends).toHaveLength(1);
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
  });
});
