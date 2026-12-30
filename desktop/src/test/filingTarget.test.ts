import { describe, expect, it } from "vitest";
import { addDays } from "../domain/day";
import { computeObligations, openObligations } from "../domain/engine";
import { resolveFilingTarget, type FilingContext, type FilingFilters, type FilingTargetRequest } from "../domain/filingTarget";
import { normChange, normCompany, normLibrary, normRecord } from "../domain/normalize";
import fixture from "./fixtures/charter-5.6.1-v1.json";

const today = "2026-02-01";
const current = "hk.annual-return|c1|2026-02-12";
const request: FilingTargetRequest = { session: "A:1", key: current, filters: { group: "", company: "", party: "", range: 90 } };

function context(days?: number): FilingContext {
  const first = normCompany(fixture["data/companies.json"][0]);
  const second = { ...first, id: "c2", name: "示例二号有限公司", trackingSince: "2026-01-01" };
  const records = fixture["data/obligations.json"].map(normRecord);
  if (days !== undefined) records.find(r => r.key === current)!.overrideDue = addDays(today, days);
  const allObligations = computeObligations({
    today, records, companies: [first, second], rules: normLibrary(fixture["templates.json"]).rules,
    documents: [], changes: fixture["data/changes.json"].map(normChange),
  });
  return {
    session: "A:1", today, allObligations, openObligations: openObligations(allObligations), records,
    companyIDsForFilter: group => group === "one" ? new Set(["c1"]) : null,
    responsibleParty: o => o.record?.partyID ? { id: o.record.partyID } : undefined,
  };
}

describe("6.0 申报定位", () => {
  it("同名申报按公司及完整键定位，保留兼容筛选，返回快照与临时筛选相互独立", () => {
    const filters: FilingFilters = { group: "one", company: "c1", party: "special", range: 90 };
    const key = "hk.annual-return|c2|2026-02-12";
    const result = resolveFilingTarget(context(), { ...request, key, filters });
    if (result.kind !== "open") throw new Error(result.kind);
    expect(result.obligation.company.id).toBe("c2");
    expect(result.adjusted).toEqual(["group", "company", "party"]);
    expect(result.filters).toEqual(request.filters);
    expect(result.originalFilters).toEqual(filters);
    expect(result.originalFilters).not.toBe(filters);
    expect(result.originalFilters).not.toBe(result.filters);
    expect(resolveFilingTarget(context(), { ...request, filters })).toMatchObject({ kind: "open", filters, adjusted: [] });
  });

  it("仅移除不兼容的条件，品牌被删除后也能恢复原筛选", () => {
    const filters: FilingFilters = { group: "deleted", company: "c1", party: "special", range: 90 };
    expect(resolveFilingTarget(context(), { ...request, filters })).toMatchObject({
      kind: "open", filters: { ...filters, group: "" }, originalFilters: filters, adjusted: ["group"],
    });
  });

  it("原先已选全部日期时不收窄，跨品牌只临时清除冲突范围", () => {
    const filters: FilingFilters = { group: "one", company: "c2", party: "", range: 0 };
    const key = "hk.annual-return|c2|2026-02-12";
    expect(resolveFilingTarget(context(), { ...request, key, filters })).toMatchObject({
      kind: "open", filters: { ...filters, group: "" }, adjusted: ["group"],
    });
  });

  it.each([[-1, 90], [90, 90], [91, 365], [365, 365], [366, 0]])(
    "按改期后的剩余天数 %i 选择最小兼容范围 %i，保留原始事项键", (days, range) => {
      expect(resolveFilingTarget(context(days), request)).toMatchObject({
        kind: "open", obligation: { key: current, due: addDays(today, days) },
        filters: { range }, adjusted: range === 90 ? [] : ["range"], originalFilters: { range: 90 },
      });
    },
  );

  it("同日事件按变更 ID 区分，缺失后缀时不打开其他行", () => {
    const ctx = context();
    const prefix = "hk.address-change|c1|2026-02-09";
    expect(resolveFilingTarget(ctx, { ...request, key: prefix + "|b" })).toMatchObject({
      kind: "open", obligation: { key: prefix + "|b" },
    });
    expect(resolveFilingTarget(ctx, { ...request, key: prefix })).toEqual({ kind: "notFound" });
  });

  it("区分已完成、仅有完成记录、非当前期及不再生成的未完成项", () => {
    const ctx = context();
    const historical = { ...request, key: "hk.annual-return|c1|2025-02-12" };
    const next = { ...request, key: "hk.annual-return|c1|2027-02-12" };
    expect(resolveFilingTarget(ctx, historical)).toMatchObject({ kind: "completed", obligation: { key: historical.key } });
    expect(resolveFilingTarget(ctx, next)).toMatchObject({ kind: "notCurrent", obligation: { key: next.key } });
    const disabled = { ...ctx, allObligations: [], openObligations: [] };
    expect(resolveFilingTarget(disabled, historical)).toMatchObject({ kind: "completed", record: { receiptDocumentID: "receipt" } });
    expect(resolveFilingTarget(disabled, request)).toEqual({ kind: "notFound" });
  });

  it("非当前期仅附上同公司同规则的唯一当期事项，不改变原目标", () => {
    const ctx = context();
    const next = { ...request, key: "hk.annual-return|c1|2027-02-12" };
    const target = ctx.allObligations.find(o => o.key === next.key)!;
    const active = ctx.openObligations.find(o => o.key === current)!;
    expect(resolveFilingTarget(ctx, next)).toEqual({ kind: "notCurrent", obligation: target, current: active });
    for (const openObligations of [
      ctx.openObligations.filter(o => o.key !== current),
      [...ctx.openObligations, { ...active, key: "another" }],
    ]) {
      expect(resolveFilingTarget({ ...ctx, openObligations }, next)).toEqual({ kind: "notCurrent", obligation: target });
    }
  });

  it("同公司同日的另一笔变更不能充当当期事项", () => {
    const ctx = context();
    const key = "hk.address-change|c1|2026-02-09|a";
    const openObligations = ctx.openObligations.filter(o => o.key !== key);
    expect(resolveFilingTarget({ ...ctx, openObligations }, { ...request, key })).toEqual({
      kind: "notCurrent", obligation: ctx.allObligations.find(o => o.key === key),
    });
  });

  it("不再生成的事项只按唯一历史记录返回仍存在的公司，不猜测键内的公司", () => {
    const ctx = { ...context(), allObligations: [], openObligations: [], hasCompany: (id: string) => id === "c1" };
    const key = "opaque";
    const record = { ...ctx.records.find(r => r.key === current)!, key };
    const stale = { ...request, key };
    expect(resolveFilingTarget({ ...ctx, records: [record] }, stale)).toEqual({ kind: "notFound", companyID: "c1" });
    expect(resolveFilingTarget({ ...ctx, records: [] }, request)).toEqual({ kind: "notFound" });
    expect(resolveFilingTarget({ ...ctx, hasCompany: () => false }, request)).toEqual({ kind: "notFound" });
    const records = [record, { ...record, companyID: "c2" }];
    expect(resolveFilingTarget({ ...ctx, records }, stale)).toEqual({ kind: "notFound" });
  });

  it("优先拒绝其他工作区或旧会话，加载期间不返回旧档案", () => {
    const ctx = { ...context(), unavailable: true };
    for (const session of ["B:1", "A:2", ""]) {
      expect(resolveFilingTarget(ctx, { ...request, session })).toEqual({ kind: "sessionMismatch" });
      expect(resolveFilingTarget({ ...ctx, unavailable: false }, { ...request, session })).toEqual({ kind: "sessionMismatch" });
    }
    expect(resolveFilingTarget(ctx, request)).toEqual({ kind: "unavailable" });
  });
});
