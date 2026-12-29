import { describe, expect, it } from "vitest";
import { computeObligations, eventDeadlines, openObligations } from "../domain/engine";
import { companyStatuses, type ChangeRecord, type Company, type RuleTemplate } from "../domain/models";
import { normChange, normCompany, normLibrary } from "../domain/normalize";
import fixture from "./fixtures/charter-5.6.1-v1.json";

const company = normCompany(fixture["data/companies.json"][0]);
const rules = normLibrary(fixture["templates.json"]).rules;
const addressRule = rules.find(r => r.id === "hk.address-change")!;
const [a, b, correction] = fixture["data/changes.json"].map(normChange);

function events(c: Company, changes: ChangeRecord[], templates = rules) {
  return computeObligations({
    companies: [c], rules: templates, changes, today: "2026-02-01", documents: [], records: [],
  }).filter(o => o.rule.schedule.kind === "event");
}

function checkPreview(c: Company, expected: [RuleTemplate, string][], templates = rules, change = a) {
  expect(eventDeadlines(change.kind, c, change.effectiveOn, templates)).toEqual(expected);
  expect(events(c, [change], templates).map(o => [o.rule, o.originalDue])).toEqual(expected);
}

describe("正式变更预览与实际申报", () => {
  it("同日两笔正式变更分别生成申报，跳过更正、补录、未知日期和其他公司", () => {
    const generated = events(company, [
      a, b, correction, { ...a, id: "old", backfill: true }, { ...a, id: "unknown", effectiveUnknown: true },
      { ...a, id: "elsewhere", companyID: "c2" },
    ]);
    expect(openObligations(generated).map(o => o.key).sort()).toEqual([
      "hk.address-change|c1|2026-02-09|a", "hk.address-change|c1|2026-02-09|b",
    ]);
  });

  it("以生效日而非截止日判断追踪起点，含起点当天", () => {
    checkPreview({ ...company, trackingSince: "2026-01-26" }, []);
    checkPreview({ ...company, trackingSince: a.effectiveOn }, [[addressRule, "2026-02-09"]]);
  });

  it("未来生效的变更即使超出周期申报的 400 天范围也纳入预览和清单", () => {
    checkPreview(company, [[addressRule, "2028-01-16"]], rules, {
      ...a, effectiveOn: "2028-01-01", pending: { field: "registeredAddress", value: "新址" },
    });
  });

  it.each(companyStatuses)("公司状态 %s 下预览与清单一致", status => {
    const eligible = ["active", "dormant", "dissolving"].includes(status);
    checkPreview({ ...company, status }, eligible ? [[addressRule, "2026-02-09"]] : []);
  });

  it("排除停用、公司禁用、法域或实体类型不适用的规则", () => {
    checkPreview(company, [], [{ ...addressRule, enabled: false }]);
    checkPreview({ ...company, disabledRuleIDs: [addressRule.id] }, []);
    checkPreview({ ...company, jurisdiction: "JP" }, []);
    checkPreview(company, [], [{ ...addressRule, entityForms: ["公众有限公司"] }]);
  });

  it("先取公司覆盖的日程，再判断事件类型并调整周末", () => {
    const annual: RuleTemplate = { ...rules[0], adjust: "nextBusinessDay" };
    const schedule = { kind: "event", event: "addressChange", days: 6 } as const;
    checkPreview({
      ...company, ruleOverrides: {
        [annual.id]: { schedule },
        [addressRule.id]: { schedule: { kind: "event", event: "directorChange", days: 15 } },
      },
    }, [[{ ...annual, schedule }, "2026-02-02"]], [annual, addressRule]);
  });
});
