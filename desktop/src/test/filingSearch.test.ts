import { describe, expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { copySearchValue, resolveSearchTarget, searchWorkspace, type WorkspaceSearchRequest } from "../state/globalSearch";
import { ungrouped } from "../state/store";
import { filingFixture } from "./filingFixture";

const annual = "hk.annual-return|c1|2026-02-12";
const change = "hk.address-change|c1|2026-02-09|";

async function setup() {
  const { s, p } = await filingFixture();
  s.commit(d => {
    d.companies[0].name = "遠瀾貿易";
    d.companies[0].aliases = ["Harbor HK"];
    d.library.rules.find(r => r.id === "hk.annual-return")!.localName = "Annual Return";
  });
  await s.flushWrites();
  const session = s.filingSession;
  const search = (query: string, extra: Partial<WorkspaceSearchRequest> = {}) => {
    const result = searchWorkspace(s, { session, query, kinds: ["filing"], ...extra });
    if (result.kind !== "ready") throw new Error(result.kind);
    return result;
  };
  return { s, p, session, search };
}

describe("全局搜索中的申报事项", () => {
  it("默认范围包含申报，按事项名、当地名称、公司名与别名跨字段匹配，只返回当期", async () => {
    const { s, session, search } = await setup();
    const all = searchWorkspace(s, { session, query: "周年申报表" });
    expect(all).toMatchObject({ kind: "ready", hits: [{
      kind: "filing", id: annual, key: annual, ownerKey: "company:c1", title: "周年申报表",
      actions: ["open"], copyFields: ["title"],
    }] });
    for (const q of ["ＡＮＮＵＡＬ return", "远澜 周年", "Harbor 申报", "HK return"]) {
      expect(search(q).hits.map(h => h.id)).toEqual([annual]);
    }
    expect(search("远澜").total).toBe(3);
    expect(search("周年申报表", { kinds: ["company"] }).total).toBe(0);
  });

  it("同日同名的两笔变更按完整键分别打开，限制条数不改变总数，撤掉一笔后旧结果失效", async () => {
    const { s, search } = await setup();
    expect(search("地址变更", { limit: 1 })).toMatchObject({ total: 2, hits: [expect.anything()] });
    const { hits } = search("地址变更");
    expect(hits.map(h => h.id).sort()).toEqual([change + "a", change + "b"]);
    for (const hit of hits) {
      expect(hit).toMatchObject({ key: hit.id, sameName: true });
      expect(resolveSearchTarget(s, hit)).toMatchObject({ kind: "ready", target: { kind: "filing", key: hit.id } });
    }
    const a = hits.find(h => h.id === change + "a")!;
    const b = hits.find(h => h.id === change + "b")!;
    s.commit(d => { d.changes = d.changes.filter(c => c.id !== "a"); });
    expect(resolveSearchTarget(s, a).kind).toBe("notFound");
    expect(search("地址变更").hits.map(h => h.id)).toEqual([b.id]);
    expect(resolveSearchTarget(s, b)).toMatchObject({ target: { kind: "filing", key: b.id } });
  });

  it("同名公司按品牌和未归组范围隔离，移出品牌后阻止旧命中跳转，品牌失效不扩大范围", async () => {
    const { s, session, search } = await setup();
    s.commit(d => {
      d.companies.push({ ...s.data.companies[0], id: "c2", trackingSince: "2026-01-01" });
      d.groups.push({ id: "g", name: "品牌", tops: [ref("company", "c1")], extraCompanyIDs: [], notes: "" });
    });
    expect(search("周年").total).toBe(2);
    const { hits } = search("周年", { group: "g" });
    expect(hits).toMatchObject([{ key: annual, group: "g", ownerKey: "company:c1" }]);
    expect(search("周年", { group: ungrouped }).hits).toMatchObject([{ ownerKey: "company:c2" }]);
    s.commit(d => { d.groups[0].tops = []; });
    expect(resolveSearchTarget(s, hits[0]).kind).toBe("notFound");
    s.commit(d => { d.groups = []; });
    expect(resolveSearchTarget(s, hits[0]).kind).toBe("invalidScope");
    expect(searchWorkspace(s, { session, query: "周年", group: "g", kinds: ["filing"] }).kind).toBe("invalidScope");
  });

  it("改期刷新展示日期但保留原键，办结后不能误开下一期", async () => {
    const { s, p, search } = await setup();
    const [before] = search("周年").hits;
    expect(before.subtitle).toContain("遠瀾貿易");
    expect(before.subtitle).toMatch(/2026[年-]0?2[月-]10/);
    s.reschedule(s.openObligations.find(o => o.key === annual)!, "2026-03-19");
    expect(resolveSearchTarget(s, before).kind).toBe("changed");
    expect((await copySearchValue(s, before, "title")).kind).toBe("changed");
    expect(p.clipboard).toBe("");
    const [current] = search("周年").hits;
    expect(current.subtitle).toMatch(/2026[年-]0?3[月-]19/);
    expect(resolveSearchTarget(s, current)).toMatchObject({ target: { kind: "filing", key: annual } });
    s.complete(s.openObligations.find(o => o.key === annual)!, undefined, { toast: false });
    expect(resolveSearchTarget(s, current).kind).toBe("notFound");
    expect(search("周年").hits).toMatchObject([{ key: "hk.annual-return|c1|2027-02-12" }]);
  });

  it("相关性相同时按当前截止日排序后截断，改期或撤销后顺序随之更新", async () => {
    const { s, search } = await setup();
    const first = () => search("远澜", { limit: 1 }).hits[0].id;
    expect(first()).toBe(change + "a");
    s.reschedule(s.openObligations.find(o => o.key === annual)!, "2026-02-03");
    expect(first()).toBe(annual);
    s.reschedule(s.openObligations.find(o => o.key === annual)!);
    expect(first()).toBe(change + "a");
  });

  it("重复变更或联系记录造成事项键歧义时，只移除有歧义的结果", async () => {
    const { s, search } = await setup();
    const [previous] = search("周年").hits;
    s.commit(d => {
      d.records.push({ ...s.data.records.find(r => r.key === annual)! });
      d.changes.push({ ...s.data.changes.find(c => c.id === "a")! });
    });
    expect(search("远澜").hits.map(h => h.id)).toEqual([change + "b"]);
    expect(resolveSearchTarget(s, previous).kind).toBe("notFound");
  });

  it("仅开放当前事项与标题，不检索备注、变更摘要、私密数据或读取文件，拒绝错配的键和过期会话", async () => {
    const { s, p, search } = await setup();
    const data = s.data, prefs = structuredClone(p.prefs);
    const read = vi.spyOn(p, "readBytes"), persist = vi.spyOn(s, "persist");
    for (const word of ["等待回执", "地址变更一", "修正错字", "本期专员", "receipt.txt"]) expect(search(word).total).toBe(0);
    const [hit] = search("周年申报表").hits;
    expect(resolveSearchTarget(s, hit, "filings").kind).toBe("invalidAction");
    expect(resolveSearchTarget(s, hit, "packet").kind).toBe("invalidAction");
    const forged = { ...hit, key: change + "a" };
    expect(resolveSearchTarget(s, forged).kind).not.toBe("ready");
    expect(read).not.toHaveBeenCalled();
    expect((await copySearchValue(s, hit, "registrationNumber")).kind).toBe("invalidAction");
    expect((await copySearchValue(s, hit, "title")).kind).toBe("copied");
    expect(p.clipboard).toBe("周年申报表");
    expect(s.data).toBe(data);
    expect(p.prefs).toEqual(prefs);
    expect(read).not.toHaveBeenCalledWith(s.fileURL(s.data.documents[0]));
    expect(persist).not.toHaveBeenCalled();
    s.resetFilingSession();
    expect(resolveSearchTarget(s, hit).kind).toBe("sessionMismatch");
    expect((await copySearchValue(s, hit, "title")).kind).toBe("sessionMismatch");
  });
});
