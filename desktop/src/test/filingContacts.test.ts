import { describe, expect, it } from "vitest";
import { computeObligations, openObligations, type Obligation } from "../domain/engine";
import { groupFilingContacts } from "../domain/filingContacts";
import { normChange, normCompany, normLibrary, normParty, normRecord } from "../domain/normalize";
import fixture from "./fixtures/charter-5.6.1-v1.json";

function sample() {
  const all = computeObligations({
    today: "2026-02-01", companies: fixture["data/companies.json"].map(normCompany),
    rules: normLibrary(fixture["templates.json"]).rules, documents: [],
    records: fixture["data/obligations.json"].map(normRecord), changes: fixture["data/changes.json"].map(normChange),
  });
  const open = openObligations(all);
  const [a, b] = ["a", "b"].map(id => open.find(o => o.key.endsWith("|" + id))!);
  const annual = open.find(o => o.rule.id === "hk.annual-return")!;
  const [party, other] = fixture["data/parties.json"].map(normParty);
  return { open, annual, a, b, party, other };
}

describe("6.0 批量申报联络", () => {
  it("按实际经办方 ID 区分同名中介，同一中介的交办与跟进分开", () => {
    const { open, a, b, annual, party, other } = sample();
    other.name = party.name;
    b.record = normRecord({ key: b.key, status: "drafted" });
    const context = { openObligations: open, responsibleParty: (o: Obligation) => o === a ? other : party };
    const { groups, excluded } = groupFilingContacts(context, [annual.key, b.key, a.key, b.key]);
    expect(excluded).toEqual([]);
    expect(groups).toEqual([
      { party, purpose: "followUp", obligations: [annual] },
      { party, purpose: "handoff", obligations: [b] },
      { party: other, purpose: "handoff", obligations: [a] },
    ]);
    expect(groups[0].party).toBe(party);
    expect(groups[0].obligations[0]).toBe(annual);
  });

  it("兼容 waiting，与已交办事项按改期日及完整键排序，不改变传入顺序", () => {
    const { a, b, annual, party } = sample();
    for (const o of [a, b]) o.record = normRecord({ key: o.key, status: "waiting" });
    annual.due = "2026-02-08";
    const keys = Object.freeze([b.key, a.key, annual.key]);
    const context = { openObligations: Object.freeze([b, annual, a]), responsibleParty: () => party };
    expect(groupFilingContacts(context, keys).groups).toEqual([
      { party, purpose: "followUp", obligations: [annual, a, b] },
    ]);
  });

  it("拒绝已完成、下期和残缺事件键，单列未分配的事项，未点选的不加入", () => {
    const { open, a, b, annual, party } = sample();
    const context = { openObligations: open, responsibleParty: (o: Obligation) => o === a ? undefined : party };
    const previous = "hk.annual-return|c1|2025-02-12";
    const next = "hk.annual-return|c1|2027-02-12";
    const partial = "hk.address-change|c1|2026-02-09";
    expect(groupFilingContacts(context, [a.key, previous, next, next, partial, b.key, a.key])).toEqual({
      groups: [{ party, purpose: "handoff", obligations: [b] }],
      excluded: [
        { key: a.key, reason: "unassigned" }, { key: previous, reason: "notOpen" },
        { key: next, reason: "notOpen" }, { key: partial, reason: "notOpen" },
      ],
    });
    annual.record!.status = "done";
    expect(groupFilingContacts(context, [annual.key])).toEqual({ groups: [], excluded: [{ key: annual.key, reason: "notOpen" }] });
    expect(groupFilingContacts(context, [])).toEqual({ groups: [], excluded: [] });
  });
});
