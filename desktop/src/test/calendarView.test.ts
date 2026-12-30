import { describe, expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { restoreCalendarView, type CalendarView } from "../state/calendarView";
import { resolveSearchTarget, searchWorkspace } from "../state/globalSearch";
import { Router } from "../state/router";
import { filingFixture } from "./filingFixture";

const annual = "hk.annual-return|c1|2026-02-12";
const a = "hk.address-change|c1|2026-02-09|a", b = "hk.address-change|c1|2026-02-09|b";
const filters = { group: "", company: "", party: "", range: 90 } as const;
const view: CalendarView = { filters, key: b, picked: [b, a, annual], status: "", scroll: 314.5 };

async function setup() {
  const { s, p } = await filingFixture();
  const session = s.filingSession;
  function restore(edits: Partial<CalendarView> = {}) {
    const result = restoreCalendarView(s, { session, view: { ...view, ...edits } });
    if (result.kind !== "ready") throw new Error(result.kind);
    return result;
  }
  return { s, p, session, restore };
}

describe("按当前档案复核日历历史", () => {
  it("从搜索打开同日的第二笔，去公司页核对后返回，办结的第一笔从多选移除，前进后仍能回到第二笔", async () => {
    const { s, session, restore } = await setup();
    const found = searchWorkspace(s, { session, query: "地址变更", kinds: ["filing"] });
    if (found.kind !== "ready") throw new Error(found.kind);
    const result = resolveSearchTarget(s, found.hits.find(h => h.id === b)!);
    if (result.kind !== "ready" || result.target.kind !== "filing") throw new Error(result.kind);
    const router = new Router();
    router.syncNavigationSession(session);
    router.openDue(result.target.key);
    expect(router.selectedObligationKey).toBe(b);
    expect(router.saveCalendarView(session, router.navigationID, view)).toBe(true);
    router.openCompany("c1");
    s.complete(s.openObligations.find(o => o.key === a)!, undefined, { toast: false });
    router.back();
    const checked = restore(router.calendarView!);
    expect(checked).toEqual({ kind: "ready", view: { ...view, picked: [b, annual] }, removedPicked: [a], unavailableKey: null });
    router.saveCalendarView(session, router.navigationID, checked.view);
    router.forward();
    expect(router.selectedCompanyID).toBe("c1");
    router.back();
    expect(router.calendarView).toEqual(checked.view);
  });

  it("改期或过期的选中项按实际日期筛选，含边界与逾期；淘汰重复和失效键，不补选第一行", async () => {
    const { s, restore } = await setup();
    s.reschedule(s.openObligations.find(o => o.key === b)!, "2026-05-03");
    s.reschedule(s.openObligations.find(o => o.key === a)!, "2026-05-02");
    const picked = [b, a, b, "missing", "missing", annual, a];
    expect(restore({ picked })).toMatchObject({
      view: { key: null, picked: [a, annual] }, removedPicked: [b, "missing"], unavailableKey: b,
    });
    expect(restore({ filters: { ...filters, range: 365 } }).view).toEqual({ ...view, filters: { ...filters, range: 365 } });
    s.today = "2026-05-04";
    expect(restore().view.picked).toContain(a);
  });

  it("联系进度与中介筛选按当前档案重算，跨日进入跟进后不沿用等回复选择", async () => {
    const { s, restore } = await setup();
    const selected = { key: annual, filters: { ...filters, party: "special" } };
    s.today = "2026-01-31";
    expect(restore({ ...selected, status: "waiting" }).view.picked).toEqual([annual]);
    expect(restore({ status: "todo" }).view.picked).toEqual([b, a]);
    s.today = "2026-02-01";
    expect(restore({ ...selected, status: "waiting" }).view).toMatchObject({ key: null, picked: [] });
    expect(restore({ ...selected, status: "followUp" }).view.picked).toEqual([annual]);
    s.setObligationParty(s.openObligations.find(o => o.key === annual)!, "default");
    expect(restore(selected).view.picked).toEqual([]);
  });

  it("临时放宽期间保留两套筛选，目标办结后恢复原筛选，绝不改开下一期", async () => {
    const { s, restore } = await setup();
    const originalFilters = { ...filters, party: "default" };
    const temporary = { originalFilters, key: annual };
    const initial = restore(temporary);
    expect(initial.view.originalFilters).toEqual(originalFilters);
    expect(initial.view.key).toBe(annual);
    initial.view.originalFilters!.party = "changed";
    expect(originalFilters.party).toBe("default");
    s.complete(s.openObligations.find(o => o.key === annual)!, undefined, { toast: false });
    const current = restore(temporary);
    expect(current.view).toEqual({ ...view, key: null, picked: [b, a], filters: originalFilters, scroll: 0 });
    expect(current.unavailableKey).toBe(annual);
  });

  it("品牌成员变动后不跨范围恢复。已删品牌、已删公司、重复中介均停止恢复", async () => {
    const { s, session, restore } = await setup();
    s.commit(d => { d.groups.push({ id: "g", name: "品牌", tops: [ref("company", "c1")], extraCompanyIDs: [], notes: "" }); });
    const group = { ...filters, group: "g" };
    expect(restore({ filters: group }).view.key).toBe(b);
    s.commit(d => { d.groups[0].tops = []; });
    expect(restore({ filters: group }).view).toMatchObject({ key: null, picked: [] });
    s.commit(d => { d.groups = []; d.parties.push({ ...s.data.parties[0] }); });
    for (const invalid of [group, { ...filters, company: "gone" }, { ...filters, party: "default" }]) {
      for (const extra of [{ filters: invalid }, { originalFilters: invalid }]) {
        expect(restoreCalendarView(s, { session, view: { ...view, ...extra } })).toEqual({ kind: "invalidScope" });
      }
    }
  });

  it("恢复只读取内存，不改动原快照、档案、偏好或剪贴板，档案不可用与会话更换时停止", async () => {
    const { s, p, session, restore } = await setup();
    const before = s.data, snapshot = structuredClone(view);
    const write = vi.spyOn(p, "prefSet"), read = vi.spyOn(p, "readBytes");
    const current = restore({ scroll: Number.NaN });
    expect(current.view.scroll).toBe(0);
    current.view.filters.party = "changed";
    current.view.picked.length = 0;
    expect(view).toEqual(snapshot);
    expect(s.data).toBe(before);
    expect(write).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
    expect(p.clipboard).toBe("");
    s.isImporting = true;
    expect(restoreCalendarView(s, { session, view })).toEqual({ kind: "unavailable" });
    s.isImporting = false;
    s.resetFilingSession();
    expect(restoreCalendarView(s, { session, view })).toEqual({ kind: "sessionMismatch" });
  });
});
