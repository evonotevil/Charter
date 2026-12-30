import { parseDay } from "../domain/day";
import type { Store } from "./store";

function duplicates<T>(rows: readonly T[], key: (row: T) => string) {
  const seen = new Set<string>(), repeated = new Set<string>();
  for (const row of rows) {
    const value = key(row);
    if (seen.has(value)) repeated.add(value);
    seen.add(value);
  }
  return repeated;
}

/** 搜索和历史恢复都只允许打开可唯一定位的当期申报。引擎会合并重复键，须先核对全量来源。 */
export function scopedOpenFilings(s: Store, companyIDs: ReadonlySet<string> | null) {
  const companies = duplicates(s.data.companies, c => c.id);
  const records = duplicates(s.data.records, r => r.key);
  const filings = duplicates(s.allObligations, o => o.key);
  return s.openObligations.filter(({ key, company, rule, record, due }) =>
    !!company.id?.trim() && !!rule.id?.trim() && !!rule.name?.trim() && !!company.name?.trim() &&
    (!companyIDs || companyIDs.has(company.id)) && !companies.has(company.id) &&
    !filings.has(key) && !records.has(key) && (!record || (record.companyID === company.id && record.ruleID === rule.id)) &&
    typeof due === "string" && parseDay(due) === due);
}
