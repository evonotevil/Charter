import { describe, expect, it, vi } from "vitest";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import type { CalendarView } from "../state/calendarView";
import { Router } from "../state/router";

const first = "hk.address-change|c1|2026-02-09|a";
const second = "hk.address-change|c1|2026-02-09|b";

function setup() {
  const p = new MemoryPlatform("{}");
  setPlatform(p);
  const r = new Router();
  r.syncNavigationSession("A");
  r.go("due");
  return { r, p };
}

function view(key = first): CalendarView {
  return {
    filters: { group: "g", company: "c1", party: "p", range: 90 },
    picked: [first, second], key, scroll: 361, status: "followUp",
  };
}

describe("申报日历导航历史", () => {
  it("页面对象携带的编辑器、草稿正文和业务详情不会进入导航历史", () => {
    const { r } = setup();
    const page = { ...view(), filters: { ...view().filters, notes: "内部说明" }, body: "邮件正文", onEdit: () => {} };
    expect(r.saveCalendarView("A", r.navigationID, page)).toBe(true);
    r.openCompany("c1");
    expect(r.backTarget?.calendar).toStrictEqual(view());
  });

  it("日历、公司、人员逐级往返，保留独立快照，历史恢复不写本机偏好", () => {
    const { r, p } = setup();
    const saved = view();
    const notify = vi.fn();
    r.subscribe(notify);
    expect(r.saveCalendarView("A", r.navigationID, saved)).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    saved.filters.party = "changed";
    saved.picked.length = 0;
    r.openCompany("c1", 3);
    expect(r.calendarView).toBeUndefined();
    expect(r.backTarget?.calendar).toEqual(view());
    r.backTarget!.calendar!.filters.group = "changed";
    r.history[0].calendar!.picked.pop();
    r.openPerson("person");
    const writes = vi.spyOn(p, "prefSet");
    r.back();
    expect(r.section).toBe("companies");
    expect(r.companyTab).toBe(3);
    expect(r.selectedCompanyID).toBe("c1");
    r.back();
    expect(r.calendarView).toEqual(view());
    expect(r.selectedObligationKey).toBe(first);
    r.calendarView!.picked.length = 0;
    expect(r.calendarView).toEqual(view());
    r.forward();
    expect(r.section).toBe("companies");
    r.forward();
    expect(r.selectedPersonID).toBe("person");
    expect(r.forwardTarget).toBeNull();
    expect(writes).not.toHaveBeenCalled();
  });

  it("同日同名的两件申报各有视角，重复打开同一键不入栈，改动选择后前进可带回最新快照", () => {
    const { r } = setup();
    const originalID = r.navigationID;
    r.saveCalendarView("A", originalID, view());
    r.openDue(first);
    expect(r.navigationID).toBe(originalID);
    expect(r.backTarget).toBeNull();
    r.openDue(second);
    expect(r.selectedObligationKey).toBe(second);
    expect(r.calendarView).toBeUndefined();
    const otherID = r.navigationID;
    const other = { ...view(second), status: "waiting" as const, picked: [second], scroll: 21 };
    r.saveCalendarView("A", otherID, other);
    r.back();
    expect(r.calendarView).toEqual(view());
    expect(r.saveCalendarView("A", originalID, other)).toBe(false);
    expect(r.saveCalendarView("A", otherID, other)).toBe(false);
    expect(r.forwardTarget?.calendar).toEqual(other);
    r.forwardTarget!.calendar!.filters.range = 0;
    const edited = { ...view(), scroll: 904, picked: [] };
    r.saveCalendarView("A", r.navigationID, edited);
    r.forward();
    expect(r.navigationID).not.toBe(otherID);
    expect(r.calendarView).toEqual(other);
    r.back();
    expect(r.calendarView).toEqual(edited);
  });

  it("临时放宽的筛选只随这次历史恢复，侧栏切走不留下临时目标", () => {
    const { r } = setup();
    const adjusted = { ...view(), originalFilters: { ...view().filters, company: "different" } };
    r.saveCalendarView("A", r.navigationID, adjusted);
    r.openSettings("reminders");
    adjusted.originalFilters.company = "mutated";
    r.back();
    expect(r.calendarView?.originalFilters?.company).toBe("different");
    expect(r.selectedObligationKey).toBe(first);
    r.go("structure");
    r.go("due");
    expect(r.calendarView).toBeUndefined();
    expect(r.selectedObligationKey).toBeNull();
    expect(r.forwardTarget).toBeNull();
    expect(r.backTarget).toBeNull();
  });

  it("打开某家公司的申报时清掉旧目标；尚未消费的公司范围可前进恢复", () => {
    const { r } = setup();
    r.saveCalendarView("A", r.navigationID, view());
    r.openDue(undefined, { companyID: "c2" });
    expect(r.selectedObligationKey).toBeNull();
    expect(r.dueCompanyScope).toBe("c2");
    r.back();
    expect(r.dueCompanyScope).toBeNull();
    expect(r.calendarView).toEqual(view());
    r.forward();
    expect(r.dueCompanyScope).toBe("c2");
    expect(r.calendarView).toBeUndefined();
    const scoped = { ...view(), key: null, picked: [], filters: { ...view().filters, company: "c2" } };
    r.saveCalendarView("A", r.navigationID, scoped);
    r.back(); r.forward();
    expect(r.dueCompanyScope).toBeNull();
    expect(r.calendarView).toEqual(scoped);
  });

  it("新分支丢弃前进历史，侧栏导航清空两侧，栈最多 20 层", () => {
    const { r } = setup();
    for (let i = 0; i < 25; i++) r.openDue(String(i));
    expect(r.history).toHaveLength(20);
    expect(r.history[0].obligationKey).toBe("4");
    for (let i = 0; i < 22; i++) r.back();
    expect(r.backTarget).toBeNull();
    expect(r.selectedObligationKey).toBe("4");
    r.forward();
    expect(r.selectedObligationKey).toBe("5");
    r.openAgent("a");
    expect(r.forwardTarget).toBeNull();
    r.back();
    expect(r.forwardTarget?.section).toBe("agents");
    r.go("due");
    expect(r.backTarget).toBeNull();
    expect(r.forwardTarget).toBeNull();
  });

  it("不接受已卸载页面、旧会话或清空前的回调，重载时清空两侧历史", () => {
    const { r } = setup();
    const initial = r.navigationID;
    r.saveCalendarView("A", initial, view());
    r.syncNavigationSession("A");
    expect(r.navigationID).toBe(initial);
    r.openPerson("person");
    expect(r.saveCalendarView("A", r.navigationID, view())).toBe(false);
    r.openDue(second); r.back();
    expect(r.backTarget?.calendar).toEqual(view());
    expect(r.forwardTarget?.section).toBe("due");
    r.syncNavigationSession("B");
    expect(r.backTarget).toBeNull();
    expect(r.forwardTarget).toBeNull();
    expect(r.selectedObligationKey).toBeNull();
    r.go("due");
    const changed = r.navigationID;
    expect(r.saveCalendarView("A", changed, view())).toBe(false);
    expect(r.saveCalendarView("B", initial, view())).toBe(false);
    expect(r.saveCalendarView("B", changed, view())).toBe(true);
    r.resetSelection();
    expect(r.navigationID).not.toBe(changed);
    expect(r.calendarView).toBeUndefined();
    expect(r.selectedObligationKey).toBeNull();
    r.go("due");
    expect(r.saveCalendarView("B", changed, view())).toBe(false);
  });

  it("旧版未绑定会话时，切换数据根也会清空历史和申报目标", () => {
    setPlatform(new MemoryPlatform("{}"));
    const r = new Router();
    r.syncInboxDataRoot("/A");
    r.openDue(first); r.openPerson("p"); r.back();
    expect(r.backTarget?.section).toBe("companies");
    expect(r.forwardTarget?.section).toBe("people");
    expect(r.selectedObligationKey).toBe(first);
    r.syncInboxDataRoot("/B");
    expect(r.backTarget).toBeNull();
    expect(r.forwardTarget).toBeNull();
    expect(r.selectedObligationKey).toBeNull();
  });

  it("已绑定新会话后，迟到的数据根通知保留新视角", () => {
    const { r } = setup();
    r.syncInboxDataRoot("/A");
    r.syncNavigationSession("B");
    const id = r.navigationID;
    expect(r.saveCalendarView("B", id, view(second))).toBe(true);
    r.syncInboxDataRoot("/B");
    expect(r.calendarView).toEqual(view(second));
    expect(r.saveCalendarView("B", id, view())).toBe(true);
  });

  it("外层页面的延迟滚动不覆盖后续导航，日历列表滚动独立恢复", () => {
    const { r } = setup();
    const page = { scrollTop: 11 };
    const frames: (() => void)[] = [];
    vi.stubGlobal("document", { querySelector: () => page });
    vi.stubGlobal("requestAnimationFrame", (fn: () => void) => frames.push(fn));
    const flush = () => { while (frames.length) frames.shift()!(); };
    try {
      r.saveCalendarView("A", r.navigationID, view());
      r.openCompany("c1");
      page.scrollTop = 37;
      r.back();
      r.openPerson("person");
      page.scrollTop = 84;
      flush();
      expect(page.scrollTop).toBe(84);
      r.back(); flush();
      expect(r.calendarView?.scroll).toBe(361);
      r.forward(); flush();
      expect(page.scrollTop).toBe(84);
    } finally { vi.unstubAllGlobals(); }
  });
});
