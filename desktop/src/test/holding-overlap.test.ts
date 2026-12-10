import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
async function fresh() { const p = new MemoryPlatform(templates); setPlatform(p); const s = new Store("/Charter"); await s.load(); await installSampleData(s); return s; }

describe("beta.20 在公司卡片上改股权后再加股东", () => {
  it("100% 改成 10%（股权变更）后，可以再补录一位生效日期未知的股东", async () => {
    const s = await fresh();
    const c = s.data.companies.find((x) => s.directShareholders(x.id).length === 1 && s.directShareholders(x.id)[0].percent === 100)!;
    expect(c).toBeTruthy();
    const h = s.directShareholders(c.id)[0];
    expect(s.applyHoldingChanges(c.id, [{ h, percent: 10 }], "change", s.today)).toBe(true);
    const p = s.data.people.find((x) => !(h.holder.kind === "person" && h.holder.id === x.id))!;
    const ok = s.recordHolding({ companyID: c.id, backfill: true, effectiveOn: undefined, asOf: undefined, evidence: undefined, verified: false, percent: 10, isNominee: false, holder: { kind: "existing", ref: { kind: "person", id: p.id } } } as any);
    expect(ok).toBe(true);
    expect(s.directShareholders(c.id).reduce((a, x) => a + x.percent, 0)).toBe(20);
  });
  it("真正超过 100% 仍然拦下", async () => {
    const s = await fresh();
    const c = s.data.companies.find((x) => s.directShareholders(x.id).length === 1 && s.directShareholders(x.id)[0].percent === 100)!;
    const h = s.directShareholders(c.id)[0];
    const p = s.data.people.find((x) => !(h.holder.kind === "person" && h.holder.id === x.id))!;
    const ok = s.recordHolding({ companyID: c.id, backfill: true, effectiveOn: undefined, asOf: undefined, evidence: undefined, verified: false, percent: 10, isNominee: false, holder: { kind: "existing", ref: { kind: "person", id: p.id } } } as any);
    expect(ok).toBe(false);
  });
});
