import { describe, expect, it } from "vitest";
import { reviewImportRows } from "../domain/importReview";
import { ref } from "../domain/models";
import { normCompany, normLibrary, normPerson } from "../domain/normalize";
import type { CompanyDraft, ImportItem, PendingImport } from "../state/store";

const row = (patch: Partial<ImportItem> = {}): ImportItem => ({
  id: "a", path: "/incoming/a.pdf", recognized: true, include: true, confidence: 0.9, evidence: [],
  owner: ref("company", "existing"), typeID: "receipt", needsReview: false,
  typeUncertain: false, ownerUncertain: false, confirmed: false, ...patch,
});
const company: CompanyDraft = { key: "new", name: "公司", jurisdiction: "HK", registrationNumber: "", create: true };
const draft = (rows: ImportItem[], drafts: CompanyDraft[] = [company]): PendingImport =>
  ({ rows, drafts, deviceID: "device", savedAt: 1, context: null });
function data() {
  return {
    companies: [normCompany({ id: "existing", jurisdiction: "HK", name: "公司" })],
    people: [normPerson({ id: "person", name: "甲" })],
    library: normLibrary({
      jurisdictions: [{ code: "HK" }, { code: "SG" }],
      documentTypes: [
        { id: "receipt", name: "回执", owner: "company" },
        { id: "sg", name: "注册证书", owner: "company", jurisdictions: ["SG"] },
        { id: "id", name: "证件", owner: "person" },
      ],
    }),
  };
}

describe("批量导入逐行复核", () => {
  it("类型和归属分别核对，旧版整行确认和高置信度不能越过仍存疑的字段", () => {
    const disputed = { typeUncertain: true, ownerUncertain: true, confirmed: true };
    const input = draft([
      row({ ...disputed, id: "z" }),
      row({ ...disputed, id: "c", typeConfirmed: true }),
      row({ ...disputed, id: "b", ownerConfirmed: true }),
      row({ ...disputed, id: "d", ownerConfirmed: true, typeConfirmed: true, needsReview: true,
        newCompanyKey: "new", owner: undefined, missing: true, keepBoth: true }),
    ]);
    const before = structuredClone(input);
    expect(reviewImportRows(data(), input)).toEqual([
      { id: "z", issues: ["unconfirmedType", "unconfirmedOwner"] },
      { id: "c", issues: ["unconfirmedOwner"] },
      { id: "b", issues: ["unconfirmedType"] },
      { id: "d", issues: [] },
    ]);
    expect(input).toEqual(before);
  });

  it("未选、未识别、重复和空行标识都不能直接提交", () => {
    const pending = draft([row(), row({ include: false, recognized: false }), row({ id: " " }), row({ id: "b", recognized: false })]);
    expect(reviewImportRows(data(), pending).map(r => r.issues)).toEqual([
      ["duplicateRowID"], ["duplicateRowID", "excluded"], ["invalidRowID"], ["unrecognized"],
    ]);
  });

  it("公司和个人的标识按类别解析，手工确认也不能绕过类型及法域校验", () => {
    const rows = [
      row({ typeID: "id", owner: ref("person", "person") }),
      row({ id: "b", typeID: "id" }), row({ id: "c", owner: ref("person", "person") }),
      row({ id: "d", typeID: "sg", typeConfirmed: true }),
      row({ id: "e", owner: ref("company", "person") }), row({ id: "f", owner: undefined, typeID: "gone" }),
      row({ id: "g", newCompanyKey: "new" }),
    ];
    expect(reviewImportRows(data(), draft(rows)).map(r => r.issues)).toEqual([
      [], ["ownerTypeMismatch"], ["ownerTypeMismatch"], ["jurisdictionMismatch"],
      ["invalidOwner"], ["invalidType", "invalidOwner"], ["invalidOwner"],
    ]);
  });

  it("重复类型、主体和法域标识均不可按顺序猜测", () => {
    const d = data();
    d.companies.push(d.companies[0]);
    d.people.push(d.people[0]);
    d.library.documentTypes.push(d.library.documentTypes[0]);
    d.library.jurisdictions.push(d.library.jurisdictions[0]);
    const rows = [row(), row({ id: "p", typeID: "id", owner: ref("person", "person") }),
      row({ id: "n", owner: undefined, newCompanyKey: "new", typeID: "sg" })];
    expect(reviewImportRows(d, draft(rows)).map(r => r.issues)).toEqual([
      ["duplicateType", "duplicateOwner"], ["duplicateOwner"], ["invalidJurisdiction"],
    ]);
  });

  it("新公司按草稿键关联，校验名称、成立日、法域与启用状态", () => {
    const item = row({ owner: undefined, newCompanyKey: company.key, typeID: "sg" });
    const issues = (...ds: CompanyDraft[]) => reviewImportRows(data(), draft([item], ds))[0].issues;
    expect(issues()).toEqual(["invalidCompanyDraft"]);
    expect(issues(company, company)).toEqual(["duplicateCompanyDraft"]);
    expect(issues({ ...company, create: false })).toEqual(["invalidCompanyDraft"]);
    expect(issues({ ...company, name: " ", incorporationDate: "2025-02-29", jurisdiction: "gone" })).toEqual([
      "invalidCompanyName", "invalidIncorporationDate", "invalidJurisdiction",
    ]);
    expect(issues(company)).toEqual(["jurisdictionMismatch"]);
    expect(issues({ ...company, jurisdiction: "SG" })).toEqual([]);
  });

  it("签发和到期日均可留空，非真实日期、格式错误和倒置须分别报告", () => {
    const rows = [
      row(), row({ id: "b", issueDate: "2024-02-29", expiryDate: "2024-02-29" }),
      row({ id: "c", issueDate: "2025-02-29", expiryDate: "2024/01/01" }),
      row({ id: "d", issueDate: "2026-01-02", expiryDate: "2026-01-01" }),
    ];
    expect(reviewImportRows(data(), draft(rows)).map(r => r.issues)).toEqual([
      [], [], ["invalidIssueDate", "invalidExpiryDate"], ["reversedDates"],
    ]);
  });
});
