import JSZip from "jszip";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { ref, type PacketWatermark } from "../domain/models";
import { normPerson } from "../domain/normalize";
import { sha256Bytes } from "../services/hash";
import { preparePacketExport } from "../services/packetPlan";
import { packetItems } from "../services/packets";
import { defaultWatermark } from "../services/watermark";
import { filingFixture } from "./filingFixture";

const encode = (text: string) => new TextEncoder().encode(text);
const signature = "/ByteRange[0 1 2 3] /Type /Sig";
async function pdf(markers = "") {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.setAuthor("internal");
  const bytes = await doc.save();
  // 与 inspectPDF 的字节标记测试一致。此样例不含真实签名或密钥。
  return markers ? new Uint8Array([...bytes, ...encode("\n% " + markers + "\n")]) : bytes;
}

async function setup(bytes: Uint8Array, extra?: Uint8Array) {
  const { p, s } = await filingFixture();
  const receipt = { ...s.data.documents[0], filePath: "files/receipt.pdf", originalFileName: "receipt.pdf" };
  const other = { ...receipt, id: "extra", addedOn: "2025-04-01", filePath: "files/extra.pdf", originalFileName: "extra.pdf" };
  await p.writeBytes(s.fileURL(receipt), bytes);
  if (extra) await p.writeBytes(s.fileURL(other), extra);
  s.commit(d => { d.documents = extra ? [receipt, other] : [receipt]; });
  await s.flushWrites();
  await s.checkFiles(true);
  const watermark: PacketWatermark = {
    enabled: true, stripMeta: true, skip: [],
    settings: { ...defaultWatermark(), lang: "en", parts: [{ kind: "tag", tag: "recipient" }] },
  };
  const request = { session: s.filingSession, companyID: "c1", templateID: "local-template",
    recipient: "Bank", watermark, extraDocumentIDs: extra ? ["extra"] : [] };
  const openZip = async (path: string) => {
    const zip = await JSZip.loadAsync(await p.readBytes(path));
    return (n: string) => Object.values(zip.files).find(f => f.name.includes("/" + n + " "))!.async("uint8array");
  };
  return { s, p, request, openZip, receipt };
}

function ready(plan: Awaited<ReturnType<typeof preparePacketExport>>) {
  if (plan.kind !== "ready") throw new Error(plan.kind === "invalid" ? plan.reason : plan.kind);
  return plan;
}
const approved = (plan: ReturnType<typeof ready>) => ({ acknowledged: plan.preview.risks.map(r => r.id) });

describe("外发文件的处理例外", () => {
  it("模板件保留签名，同类临时件仍按预览加水印并去除作者", async () => {
    const original = await pdf(signature), extra = await pdf();
    const { s, request, openZip } = await setup(original, extra);
    const plan = ready(await preparePacketExport(s, request));
    expect(plan.preview.files).toMatchObject([
      { signed: true, exception: "signed", watermarkText: "", stripMeta: false },
      { extra: true, signed: false, watermarkText: "Bank", stripMeta: true },
    ]);
    expect(plan.preview.risks.map(r => r.kind)).toEqual(["noWatermark", "notCleaned"]);
    request.watermark.skip.push("extra:extra");
    request.recipient = "Edited";
    const result = await plan.generate(approved(plan));
    if (result.kind !== "generated") throw new Error(result.kind);
    expect(result.result.watermarked).toBe(1);
    const read = await openZip(result.result.path);
    expect(await read("01")).toEqual(original);
    const copy = await PDFDocument.load(await read("02"), { updateMetadata: false });
    expect(copy.getPageCount()).toBe(1);
    expect(copy.getAuthor()).toBe("");
    expect(copy.getPage(0).node.Contents()).toBeDefined();
    expect(s.data.sends[0]).toMatchObject({ recipient: "Bank", materials: [
      { documentID: "receipt", watermarked: false, cleaned: false, exception: "signed" },
      { documentID: "extra", watermarked: true, cleaned: true, sourceSHA256: await sha256Bytes(extra) },
    ] });
  });

  it("选择修改签名副本后仍需确认本次签名失效，保留原件", async () => {
    const bytes = await pdf(signature);
    const { s, p, request, receipt } = await setup(bytes);
    const originalPlan = ready(await preparePacketExport(s, request));
    const plan = ready(await preparePacketExport(s, { ...request, markSignedDocumentIDs: ["receipt"] }));
    expect(await plan.generate(approved(originalPlan))).toMatchObject({ kind: "needsReview", risks: [{ kind: "signatureLoss" }] });
    expect(await plan.generate(approved(plan))).toMatchObject({ kind: "generated", result: { watermarked: 1 } });
    expect(await p.readBytes(s.fileURL(receipt))).toEqual(bytes);
  });

  it("加密且带签名的 PDF 不允许覆盖保护，明确确认后只放入原字节", async () => {
    const bytes = await pdf(signature + " /Encrypt 9 0 R");
    const { s, request, openZip } = await setup(bytes);
    expect((await preparePacketExport(s, { ...request, markSignedDocumentIDs: ["receipt"] })).kind).toBe("invalid");
    const plan = ready(await preparePacketExport(s, request));
    expect(plan.preview.files[0]).toMatchObject({ signed: true, exception: "encrypted", stripMeta: false, watermarkText: "" });
    const out = await plan.generate(approved(plan));
    if (out.kind !== "generated") throw new Error(out.kind);
    expect(await (await openZip(out.result.path))("01")).toEqual(bytes);
    expect(s.data.sends[0].materials?.[0].exception).toBe("encrypted");
  });

  it("拒绝缺少接收方的水印和归档摘要不匹配的原件", async () => {
    const { s, request } = await setup(await pdf());
    expect((await preparePacketExport(s, { ...request, recipient: " " })).kind).toBe("invalid");
    s.commit(d => { d.documents[0].sha256 = "0".repeat(64); });
    await s.flushWrites();
    expect(await preparePacketExport(s, request)).toMatchObject({ kind: "sourceMismatch", documentID: "receipt" });
    expect(s.data.sends).toHaveLength(1);
  });

  it("处理失败不能预选原样、不能只生成目录，确认后可重试并保留原字节", async () => {
    const bytes = encode("bad pdf");
    const { s, p, request, openZip } = await setup(bytes);
    const plan = ready(await preparePacketExport(s, request));
    const id = plan.preview.files[0].id;
    expect((await plan.generate({ failed: { [id]: "asis" } })).kind).toBe("invalid");
    expect(await plan.generate()).toMatchObject({ kind: "processingFailed", failures: [{ id }] });
    expect((await plan.generate({ failed: { [id]: "omit" } })).kind).toBe("empty");
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
    expect(s.data.sends).toHaveLength(1);
    const out = await plan.generate({ failed: { [id]: "asis" } });
    if (out.kind !== "generated") throw new Error(out.kind);
    expect(await (await openZip(out.result.path))("01")).toEqual(bytes);
    expect(s.data.sends[0].materials).toMatchObject([{ watermarked: false, cleaned: false, exception: "failed" }]);
  });

  it("明确省略损坏文件后只记录成功的材料，目录注明未放入的原因", async () => {
    const { s, request } = await setup(await pdf(), encode("bad pdf"));
    const plan = ready(await preparePacketExport(s, request));
    const failed = await plan.generate();
    if (failed.kind !== "processingFailed") throw new Error(failed.kind);
    expect(await plan.generate({ failed: { [failed.failures[0].id]: "omit" } })).toMatchObject({
      kind: "generated", result: { complete: false, missing: 1, files: 1, missingMaterials: [{ reason: "处理失败，未放入" }] },
    });
    expect(s.data.sends[0].materials).toMatchObject([{ documentID: "receipt" }]);
  });

  it("个人证件需要单独确认，不能沿用另一份计划的同名确认", async () => {
    const { s, p, request, receipt } = await setup(await pdf());
    const passport = { ...receipt, id: "pass", owner: ref("person", "p1"), typeID: "passport", filePath: "files/people/pass.pdf" };
    await p.writeBytes(s.fileURL(passport), await pdf());
    s.commit(d => {
      d.library.packets[0].includeDirectorsPassports = true;
      d.library.documentTypes.push({ ...d.library.documentTypes[0], id: "passport", category: "护照", owner: "person" });
      d.documents.push(passport);
      d.people.push(normPerson({ id: "p1", name: "甲" }));
      d.appointments.push({ id: "a1", personID: "p1", companyID: "c1", title: "董事" });
    });
    await s.flushWrites();
    await s.checkFiles(true);
    const first = ready(await preparePacketExport(s, request));
    const second = ready(await preparePacketExport(s, request));
    expect(await second.generate(approved(first))).toMatchObject({ kind: "needsReview", risks: [{ kind: "personal" }] });
    expect(await p.listDir(s.folder.packetsDir)).toEqual([]);
    const without = ready(await preparePacketExport(s, { ...request, excludeDocumentIDs: ["pass"] }));
    expect(await without.generate(approved(without))).toMatchObject({
      kind: "generated", result: { missingMaterials: [{ title: "护照", reason: "未选入" }] },
    });
  });

  it("外发缺件原因不拼入内部备注", async () => {
    const { s } = await filingFixture();
    const type = s.data.library.documentTypes[0];
    vi.spyOn(s, "archive").mockReturnValue([{ type, typeID: type.id, state: { kind: "marked", mark: "external" },
      note: "内部独有内容", custody: "agent", explicit: true, isExtra: false, suggested: true, copies: 0, olderVersions: 0, others: [] }]);
    s.commit(d => { d.documents = []; });
    const [missing] = packetItems(s.data.library.packets[0], s.data.companies[0], s);
    expect(missing.problem).toContain(type.name);
    expect(missing.problem).not.toContain("内部独有内容");
  });
});
