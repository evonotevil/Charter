import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";
import { buildSnapshot } from "../domain/graph";
import { layoutTree } from "../domain/tree";
import { searchForms, matchesSearch } from "../domain/search";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
const t = (f: () => unknown) => { const a = performance.now(); f(); return performance.now() - a; };

// 5.6.0 RC：大档案（约 1000 家公司）下关键计算的耗时上限
describe("performance at 1000 companies", () => {
  it("stays interactive", async () => {
    const p = new MemoryPlatform(templates); setPlatform(p);
    const s = new Store("/Charter"); await s.load(); await installSampleData(s);
    const base = structuredClone(s.data);
    const N = Math.ceil(1000 / base.companies.length);
    s.commit((d) => {
      for (let k = 1; k < N; k++) {
        const map = new Map<string, string>(); const id = (x: string) => { if (!map.has(x)) map.set(x, `${x}-${k}`); return map.get(x)!; };
        for (const c of base.companies) d.companies.push({ ...structuredClone(c), id: id(c.id), name: `${c.name} ${k}` });
        for (const pp of base.people) d.people.push({ ...structuredClone(pp), id: id(pp.id), name: `${pp.name}${k}` });
        for (const h of base.holdings) d.holdings.push({ ...structuredClone(h), id: id(h.id), companyID: id(h.companyID), holder: { ...h.holder, id: id(h.holder.id) } } as never);
        for (const a of base.appointments) d.appointments.push({ ...structuredClone(a), id: id(a.id), companyID: id(a.companyID), personID: id(a.personID) } as never);
      }
    });
    const n = s.data.companies.length;
    expect(n).toBeGreaterThanOrEqual(1000);
    const r: Record<string, number> = {};
    r.obligations = t(() => s.openObligations);
    r.commit = t(() => s.commit((d) => { d.companies[0].notes = "x"; }));
    const names = new Map(s.data.companies.map((c) => [c.id, c.name] as [string, string]));
    let snap!: ReturnType<typeof buildSnapshot>;
    r.snapshot = t(() => { snap = buildSnapshot({ companies: s.data.companies, holdings: s.data.holdings, scope: null, asOf: s.today, names, savedPositions: new Map(), today: s.today }); });
    r.tree = t(() => layoutTree({ nodes: snap.nodes, holdings: snap.activeHoldings, collapsed: new Set(), names }));
    const terms = searchForms("harbor 5");
    r.search = t(() => s.data.companies.filter((c) => matchesSearch(terms, [c.name, ...(c.aliases ?? [])])));
    r.save = await (async () => { const a = performance.now(); await s.flushWrites(); return performance.now() - a; })();
    console.log(`companies=${n} people=${s.data.people.length} holdings=${s.data.holdings.length}`, JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v)]))));
    for (const k of ["commit", "search"]) expect(r[k]).toBeLessThan(150);
    for (const k of ["obligations", "snapshot", "tree"]) expect(r[k]).toBeLessThan(1500);
  }, 60_000);
});
