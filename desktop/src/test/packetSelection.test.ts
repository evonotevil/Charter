import { describe, expect, it } from "vitest";
import { ref } from "../domain/models";
import { normCompany, normDocument, normLibrary, normPerson } from "../domain/normalize";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { selectPacketItems, type PacketSelectionOptions } from "../services/packetSelection";
import { Store } from "../state/store";
import files from "./fixtures/charter-5.6.1-v1.json";

function fixture() {
  setPlatform(new MemoryPlatform("{}"));
  const s = new Store("/A");
  s.today = "2026-02-01";
  const c = normCompany(files["data/companies.json"][0]);
  const receipt = normDocument(files["data/documents.json"][0]);
  const extra = { ...receipt, id: "letter", filePath: "files/letter.pdf", typeID: "letter", issueDate: "2025-12-15" };
  const library = normLibrary(files["templates.json"]);
  const type = library.documentTypes[0];
  library.documentTypes.push({ ...type, id: "letter", category: "证明", validity: "monthsAfterIssue", validityMonths: 12 });
  const template = library.packets[0];
  template.maxAgeMonths = 1;
  s.data = { ...s.data, companies: [c], documents: [receipt, extra], library };
  const select = (options?: PacketSelectionOptions) => selectPacketItems(s, c, template, options);
  return { s, c, receipt, extra, type, template, select };
}

describe("文件包本次选件", () => {
  it("临时件也遵守签发时限，主动放入保留提醒，排除与放入均不影响下一次", () => {
    const { s, select } = fixture();
    const before = structuredClone(s.data);
    const extra = { extraDocumentIDs: ["letter"] };
    expect(select(extra)).toMatchObject({ kind: "selected", items: [
      { included: true }, { extra: true, included: false, maxAgeMonths: 1, problem: "签发已超过 1 个月" },
    ] });
    expect(select({ ...extra, includeDocumentIDs: ["letter"], excludeDocumentIDs: ["receipt"] })).toMatchObject({
      kind: "selected", items: [{ included: false }, { included: true, problem: "签发已超过 1 个月" }],
    });
    expect(select()).toMatchObject({ kind: "selected", items: [{ included: true }] });
    expect(s.data).toEqual(before);
  });

  it("已知缺源的模板件和临时件仅列缺件，不能显式放入", () => {
    const { s, select } = fixture();
    s.missingFiles = new Set(["receipt", "letter"]);
    const extra = { extraDocumentIDs: ["letter"] };
    const missing = { included: false, problem: "源文件不可用" };
    expect(select(extra)).toMatchObject({ kind: "selected", items: [missing, missing] });
    for (const id of s.missingFiles) expect(select({ ...extra, includeDocumentIDs: [id] }).kind).toBe("invalid");
  });

  it("同类有多份现行文件时优先选符合要求的文件，避免因缺源或过期误报缺件", () => {
    const { s, receipt, select } = fixture();
    s.data.documents.push({ ...receipt, id: "current", filePath: "files/current.txt" });
    s.missingFiles = new Set([receipt.id]);
    expect(select()).toMatchObject({ items: [{ included: true, document: { id: "current" } }] });
    s.missingFiles.clear();
    receipt.expiryDate = "2022-01-01";
    expect(select()).toMatchObject({ items: [{ included: true, document: { id: "current" } }] });
  });

  it("按法域跳过不适用的类别，保留缺件", () => {
    const { s, template, type, select } = fixture();
    s.data.library.documentTypes.push({ ...type, id: "jp", category: "日本证明", jurisdictions: ["JP"] });
    template.categories = ["日本证明", "其他"];
    expect(select()).toMatchObject({
      kind: "selected", skipped: [{ category: "日本证明" }], items: [{ category: "其他", included: false }],
    });
  });

  it("只按模板加入在任董事的护照，同名按人区分，不能临时带入个人证件", () => {
    const { s, template, type, c, receipt, select } = fixture();
    template.includeDirectorsPassports = true;
    s.data.library.documentTypes.push({ ...type, id: "pass", category: "护照", owner: "person" });
    for (const id of ["a", "b", "former"]) {
      s.data.people.push(normPerson({ id, name: "同名" }));
      s.data.appointments.push({ id, companyID: c.id, personID: id, title: "董事", to: id === "former" ? "2024-12-31" : undefined });
      s.data.documents.push({ ...receipt, id, owner: ref("person", id), typeID: "pass", filePath: "files/" + id + ".pdf" });
    }
    expect(select({ excludeDocumentIDs: ["a"] })).toMatchObject({ kind: "selected", items: [
      { isPersonal: false }, { ownerID: "a", included: false }, { ownerID: "b", included: true },
    ] });
    expect(select({ extraDocumentIDs: ["former"] }).kind).toBe("invalid");
    template.includeDirectorsPassports = false;
    expect(select({ extraDocumentIDs: ["b"] }).kind).toBe("invalid");
  });

  it("拒绝重复、冲突、过期的选项以及未列入本次清单的 ID", () => {
    const { s, extra, select } = fixture();
    for (const options of [
      { extraDocumentIDs: ["receipt"] }, { extraDocumentIDs: ["letter", "letter"] }, { extraDocumentIDs: ["unknown"] },
      { includeDocumentIDs: ["letter"] }, { excludeDocumentIDs: ["unknown"] },
      { includeDocumentIDs: ["receipt"], excludeDocumentIDs: ["receipt"] },
    ]) expect(select(options).kind).toBe("invalid");
    s.data.documents.push({ ...extra, id: "receipt" });
    expect(select().kind).toBe("invalid");
  });

  it("拒绝旧版、错误归属、非法路径或重复原件", () => {
    for (const change of [
      { supersededBy: "new" }, { owner: ref("company", "c2") }, { typeID: "unknown" },
      { filePath: "files/../other.pdf" }, { filePath: "trash/other.pdf" }, { filePath: "files/示例/receipt.txt" },
    ]) {
      const { extra, select } = fixture();
      Object.assign(extra, change);
      expect(select({ extraDocumentIDs: ["letter"] }).kind).toBe("invalid");
    }
  });

  it("清单标识冲突不能让临时件继承其他文件的水印例外", () => {
    const { template, type, c, extra, select } = fixture();
    type.category = "extra:a";
    template.categories = [type.category];
    extra.id = "a|" + c.name;
    expect(select({ extraDocumentIDs: [extra.id] }).kind).toBe("invalid");
  });

  it("类型归属不匹配或类型 ID 重复时均不能导出", () => {
    const { s, type, select } = fixture();
    type.owner = "person";
    expect(select().kind).toBe("invalid");
    s.data.library.documentTypes = [...s.data.library.documentTypes, { ...type, owner: "company" }];
    expect(select().kind).toBe("invalid");
  });
});
