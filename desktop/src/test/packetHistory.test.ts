import { describe, expect, it } from "vitest";
import type { PacketMaterial, SendRecord } from "../domain/models";
import { comparePacketHistory } from "../domain/packetHistory";
import fixture from "./fixtures/charter-5.6.1-v1.json";

const legacy = fixture["data/sends.json"][0];
function material(documentID: string, patch: Partial<PacketMaterial> = {}): PacketMaterial {
  return { documentID, sourceSHA256: "a".repeat(64), watermarked: false, cleaned: false, flattened: false, converted: false, ...patch };
}
function record(...materials: PacketMaterial[]): SendRecord {
  return { ...legacy, materials, files: materials.length, watermarked: materials.filter(m => m.watermarked).length, flattened: materials.some(m => m.flattened) };
}

describe("文件包历史对比", () => {
  it("按 ID 比较实际入包文件，区分源内容和处理方式变化，不返回私密字段", () => {
    const before = record(material("old"), material("same"), material("both"), material("source"), material("processing"));
    const after = { ...record(
      material("processing", { exception: "signed" }), material("source", { sourceSHA256: "b".repeat(64) }),
      material("new"), material("both", { sourceSHA256: "c".repeat(64), watermarked: true, flattened: true }),
      material("same", { sourceSHA256: "A".repeat(64) }),
    ), recipient: "另一位接收方" };
    const copy = structuredClone([before, after]);
    expect(comparePacketHistory(before, after)).toEqual({
      kind: "compared", added: ["new"], removed: ["old"], sourceChanged: ["source", "both"],
      processingChanged: ["processing", "both"], recipientChanged: true,
    });
    expect([before, after]).toEqual(copy);
  });

  it("用途改名、输出位置和顺序变化不会影响源文件比较", () => {
    const before = record(material("a"), material("b"));
    const after = { ...record(material("b"), material("a")), packetName: "新名称", path: "/new.zip" };
    expect(comparePacketHistory(before, after)).toEqual({
      kind: "compared", added: [], removed: [], sourceChanged: [], processingChanged: [], recipientChanged: false,
    });
  });

  it("旧摘要或不同公司、用途无法直接比较", () => {
    const current = record(material("a"));
    expect(comparePacketHistory(legacy, current)).toEqual({ kind: "unavailable", reason: "missingMaterials" });
    expect(comparePacketHistory(current, { ...current, companyID: "c2" })).toEqual({ kind: "unavailable", reason: "differentCompany" });
    expect(comparePacketHistory(current, { ...current, packetID: "t2" })).toEqual({ kind: "unavailable", reason: "differentTemplate" });
  });

  it("拒绝重复 ID、无效摘要、处理结果缺失和与摘要计数冲突的明细", () => {
    const current = record(material("a"));
    for (const invalid of [
      record(material("a"), material("a")), record(material("a", { sourceSHA256: "bad" })),
      record(material("a", { cleaned: undefined })), { ...current, files: 2 }, { ...current, watermarked: 1 },
    ]) expect(comparePacketHistory(invalid, current)).toEqual({ kind: "unavailable", reason: "invalidRecord" });
  });
});
