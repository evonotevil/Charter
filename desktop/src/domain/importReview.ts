import { parseDay } from "./day";
import { typeAppliesTo } from "./models";
import type { Data, PendingImport } from "../state/store";

export type ImportIssue =
  | "invalidRowID" | "duplicateRowID" | "excluded" | "unrecognized"
  | "unconfirmedType" | "unconfirmedOwner" | "invalidType" | "duplicateType"
  | "invalidOwner" | "duplicateOwner" | "ownerTypeMismatch"
  | "invalidCompanyDraft" | "duplicateCompanyDraft" | "invalidCompanyName"
  | "invalidJurisdiction" | "jurisdictionMismatch" | "invalidIncorporationDate"
  | "invalidIssueDate" | "invalidExpiryDate" | "reversedDates";

const present = (s: unknown): s is string => typeof s === "string" && !!s.trim();
const validDate = (d: unknown) => d === undefined || (typeof d === "string" && parseDay(d) === d);

// 缺失或空标识查不到，重复标识返回 null。不能让同名或重复记录中的最后一条胜出。
function index<T>(items: readonly T[], key: (item: T) => string) {
  const byID = new Map<string, T | null>();
  for (const item of items) {
    const id = key(item);
    if (present(id)) byID.set(id, byID.has(id) ? null : item);
  }
  return byID;
}

/** 对导入草稿逐行给出阻止归档的原因。保留输入顺序，不修改用户选择，不使用缓存的文件状态。 */
export function reviewImportRows(
  data: Pick<Data, "companies" | "people" | "library">, draft: PendingImport,
): { id: string; issues: ImportIssue[] }[] {
  const rows = index(draft.rows, r => r.id);
  const drafts = index(draft.drafts ?? [], d => d.key);
  const companies = index(data.companies, c => c.id);
  const people = index(data.people, p => p.id);
  const types = index(data.library.documentTypes, t => t.id);
  const jurisdictions = index(data.library.jurisdictions, j => j.code);

  return draft.rows.map(row => {
    const { id, owner, newCompanyKey, issueDate, expiryDate } = row;
    const issues: ImportIssue[] = [];
    if (!present(id)) issues.push("invalidRowID");
    else if (rows.get(id) === null) issues.push("duplicateRowID");
    if (row.include !== true) {
      issues.push("excluded");
      return { id, issues };
    }
    if (row.recognized !== true) issues.push("unrecognized");
    // 早期草稿的 confirmed 标志和识别置信度都不能代替某一字段的单独确认。
    if (row.typeUncertain && row.typeConfirmed !== true) issues.push("unconfirmedType");
    if (row.ownerUncertain && row.ownerConfirmed !== true) issues.push("unconfirmedOwner");

    const type = row.typeID ? types.get(row.typeID) : undefined;
    if (type === null) issues.push("duplicateType");
    else if (!type || !present(type.name)) issues.push("invalidType");

    const checkJurisdiction = (code: string) => {
      if (!jurisdictions.get(code)) issues.push("invalidJurisdiction");
      else if (type?.owner === "company" && !typeAppliesTo(type, code)) issues.push("jurisdictionMismatch");
    };
    if (newCompanyKey !== undefined && owner) {
      issues.push("invalidOwner");
    } else if (newCompanyKey !== undefined) {
      const company = drafts.get(newCompanyKey);
      if (company === null) issues.push("duplicateCompanyDraft");
      else if (company?.create !== true) issues.push("invalidCompanyDraft");
      else {
        if (!present(company.name)) issues.push("invalidCompanyName");
        if (!validDate(company.incorporationDate)) issues.push("invalidIncorporationDate");
        checkJurisdiction(company.jurisdiction);
      }
    } else if (owner?.kind === "company") {
      const company = companies.get(owner.id);
      if (company === null) issues.push("duplicateOwner");
      else if (!company || !present(company.name)) issues.push("invalidOwner");
      else checkJurisdiction(company.jurisdiction);
    } else if (owner?.kind === "person") {
      const person = people.get(owner.id);
      if (person === null) issues.push("duplicateOwner");
      else if (!person || !present(person.name)) issues.push("invalidOwner");
    } else issues.push("invalidOwner");

    const kind = newCompanyKey !== undefined ? "company" : owner?.kind;
    if (type && kind && type.owner !== kind) issues.push("ownerTypeMismatch");

    const issued = validDate(issueDate), expires = validDate(expiryDate);
    if (!issued) issues.push("invalidIssueDate");
    if (!expires) issues.push("invalidExpiryDate");
    if (issued && expires && issueDate && expiryDate && expiryDate < issueDate) issues.push("reversedDates");
    return { id, issues };
  });
}
