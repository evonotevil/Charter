// 6.0 Round 2：适配层、工作台、搜索和本机视角。对模拟实现和 v6/backend 的真实接口都应通过。
import { beforeEach, describe, expect, it } from "vitest";
import * as D from "../domain/day";
import { contactsOf } from "../domain/models";
import { MemoryPlatform } from "../platform/memory";
import { platform, setPlatform } from "../platform/platform";
import { joinDraft, pastDrafts, portsOf, sayUndo, unfinished, type FilingFilters, type WorkQueue } from "../screens/v6ports";
import { batchHint, describe as line } from "../screens/v6queue";
import { searchSections, type Scope } from "../screens/v6search";
import { landOn, liveScope, viewMemory } from "../screens/v6view";
import { installSampleData } from "../state/sample";
import { Store } from "../state/store";
import templates from "../assets/charter-templates.json?raw";

const all: FilingFilters = { group: "", company: "", party: "", range: 0 };
let s: Store;
beforeEach(async () => {
  setPlatform(new MemoryPlatform(templates));
  s = new Store("/R2"); await s.load(); await installSampleData(s, { quiet: true });
});
const pending = () => s.openObligations.filter((o) => s.responsibleParty(o) && !portsOf(s).followUp(o));

describe("打开申报", () => {
  it("筛选挡住目标时放宽并指明是哪几项，原筛选不变", () => {
    const o = s.openObligations[0], other = s.data.companies.find((c) => c.id !== o.company.id)!;
    const r = portsOf(s).resolve(o.key, { ...all, company: other.id, range: 90 });
    expect(r.kind).toBe("open");
    if (r.kind !== "open") return;
    expect(r.obligation.key).toBe(o.key); expect(r.filters.company).toBe(""); expect(r.adjusted).toContain("company"); expect(r.originalFilters.company).toBe(other.id);
  });
  it("已完成和不存在的不换成别的事项", () => {
    const o = s.openObligations[0]; s.complete(o, undefined, { toast: false });
    expect(portsOf(s).resolve(o.key, all).kind).toBe("completed"); expect(portsOf(s).resolve("x|y|2020-01-01", all).kind).toBe("notFound");
  });
});

describe("草稿与联系", () => {
  const start = () => { const p = portsOf(s), o = pending()[0], r = p.drafts.open({ session: p.session, keys: [o.key], purpose: "handoff", channel: "email" }); if (r.kind !== "ready") throw new Error(r.kind); return { p, o, d: r.draft }; };
  it("只打开没改过的不算没写完", () => {
    const { p, d } = start(); expect(d.edited).toBe(false); expect(unfinished(p, null)).toHaveLength(0);
    p.drafts.save(d, d.text + "补一句"); expect(unfinished(p, null)).toHaveLength(1);
  });
  it("两件申报的草稿互不影响", () => {
    const { p, d } = start(); p.drafts.save(d, "甲的内容");
    const b = p.drafts.open({ session: p.session, keys: [pending()[1].key], purpose: "handoff", channel: "email" });
    expect(b.kind === "ready" && b.draft.text).not.toContain("甲的内容");
  });
  it("补记昨天的联系：按实际日期算跟进；未来日期和别家的人都不收，草稿不动", async () => {
    const { p, o, d } = start(), now = () => s.openObligations.find((x) => x.key === o.key)!, party = s.responsibleParty(o)!;
    const other = s.data.parties.find((x) => x.id !== party.id && contactsOf(x).length)!;
    expect(await p.confirm(d, { contactedOn: D.addDays(s.today, 1) })).toEqual({ kind: "invalid", reason: "date" });
    expect(await p.confirm(d, { contactID: contactsOf(other)[0].id })).toEqual({ kind: "invalid", reason: "contact" });
    expect(p.followUp(now())).toBeUndefined(); expect(p.drafts.validate(d).kind).toBe("ready");
    const day = D.addDays(s.today, -1), r = await p.confirm(d, { contactedOn: day, contactID: contactsOf(party)[0].id });
    expect(r.kind).toBe("recorded"); expect(p.followUp(now())?.since).toBe(day);
    if (r.kind === "recorded") expect(r.undo().kind).toBe("undone"); expect(p.followUp(now())).toBeUndefined();
  });
  it("发出后留作上次写的，不再列为没写完；撤销后回到没写完", async () => {
    const { p, o, d } = start(), e = p.drafts.save(d, "手写"); if (e.kind !== "ready") throw new Error(e.kind);
    const r = await p.confirm(e.draft); expect(unfinished(p, null)).toHaveLength(0); expect(pastDrafts(p, o.key).map((x) => x.text)).toEqual(["手写"]);
    if (r.kind === "recorded") expect(r.undo().kind).toBe("undone"); expect(pastDrafts(p, o.key)).toHaveLength(0); expect(unfinished(p, null)).toHaveLength(1);
  });
  it("丢弃过的草稿不会被继续写重建", () => {
    const { p, d } = start(), e = p.drafts.save(d, "手写"); if (e.kind !== "ready") throw new Error(e.kind);
    p.drafts.discard(e.draft); expect(p.drafts.validate(e.draft).kind).toBe("conflict"); expect(unfinished(p, null)).toHaveLength(0);
  });
  it("联系记下后事项又被改过，撤销报冲突并指明是哪件", async () => {
    const { p, o, d } = start(), r = await p.confirm(d); if (r.kind !== "recorded") throw new Error(r.kind);
    s.complete(s.openObligations.find((x) => x.key === o.key)!, undefined, { toast: false });
    const u = r.undo(); expect(u).toEqual({ kind: "conflict", keys: [o.key] });
    let seen = ""; sayUndo(s, u, (k) => { seen = k; }); expect(s.toast?.actionTitle).toBe("看这件"); s.toast?.action?.(); expect(seen).toBe(o.key);
  });
  it("存盘状态只在确认后才算已保存", async () => { const { p, d } = start(); p.drafts.save(d, "手写"); expect((await p.drafts.flush(p.session)).kind).not.toBe("saving"); expect((await p.drafts.flush("别的会话")).kind).toBe("sessionMismatch"); });
  it("详情和弹窗共用一份草稿：关掉弹窗不丢弃，全关掉才丢弃没改过的", () => {
    const { p, d } = start(), a = joinDraft(p, "x", () => {}), b = joinDraft(p, "x", () => {});
    b.leave(d); expect(p.drafts.validate(d).kind).toBe("ready"); a.leave(d); expect(p.drafts.validate(d).kind).toBe("conflict");
  });
  it("一处改了字，另一处跟上；改过的草稿全关掉也留着；没经过编辑器的改动仍是冲突", () => {
    const { p, d } = start(); let told = 0; const a = joinDraft(p, "y", () => { told++; }), b = joinDraft(p, "y", () => { throw new Error("不该通知自己"); });
    const e = p.drafts.save(d, "弹窗里改的"); b.tell(); expect(told).toBe(1); if (e.kind !== "ready") throw new Error(e.kind);
    expect(p.drafts.save(d, "旧版本").kind).toBe("conflict"); b.leave(e.draft); a.leave(e.draft); expect(p.drafts.validate(e.draft).kind).toBe("ready");
  });
  it("旧版本不能覆盖新版本", () => { const { p, d } = start(); p.drafts.save(d, "新的"); expect(p.drafts.save(d, "旧窗口").kind).toBe("conflict"); });
  it("复制不改状态；确认后开始算跟进日，申报仍未完成；撤销还原", async () => {
    const { p, o, d } = start(); const now = () => s.openObligations.find((x) => x.key === o.key)!;
    expect((await p.drafts.copy(d)).kind).toBe("copied"); expect(p.followUp(now())).toBeUndefined();
    const r = await p.confirm(d); expect(r.kind).toBe("recorded");
    expect(p.followUp(now())).toMatchObject({ since: s.today, needsFollowUp: false }); expect(now()).toBeTruthy();
    if (r.kind === "recorded") r.undo(); expect(p.followUp(now())).toBeUndefined();
  });
  it("复制失败如实返回", async () => { const { p, d } = start(); platform().copyText = () => Promise.reject(new Error("x")); expect((await p.drafts.copy(d)).kind).toBe("copyFailed"); });
  it("换了中介要先核对，原文不动", () => {
    const { p, o, d } = start(); p.drafts.save(d, "手写"); s.setObligationParty(o, s.data.parties.find((x) => x.id !== s.responsibleParty(o)!.id)!.id);
    const r = p.drafts.open({ session: p.session, keys: [o.key], purpose: "handoff", channel: "email" });
    expect(r.kind).toBe("needsReview"); if (r.kind === "needsReview") { expect(r.draft.text).toBe("手写"); expect(r.changes).toContain("recipient"); }
  });
  it("按中介分组，没有中介的单列", () => {
    const g = portsOf(s).group(s.openObligations.map((o) => o.key));
    expect(new Set(g.groups.map((x) => x.party.id + x.purpose)).size).toBe(g.groups.length);
    expect(g.groups.reduce((n, x) => n + x.obligations.length, 0) + g.excluded.length).toBe(s.openObligations.length);
  });
});

describe("工作台", () => {
  const q = () => { const r = portsOf(s).queue(null); if (r.kind !== "ready") throw new Error(r.kind); return r as WorkQueue; };
  const has = (k: string) => q().items.some((i) => i.key === k);
  it("最急的在前，数字与点开的公司一致", () => {
    const r = q(); expect(r.items[0].kind).toBe("overdue");
    expect(r.counts.overdue).toBe(s.openObligations.filter((o) => o.due < s.today).length);
    for (const row of r.rows.dueSoon) expect(s.openObligations.some((o) => o.company.id === row.companyID && o.due >= s.today && D.daysBetween(s.today, o.due) <= 30)).toBe(true);
    expect(r.preview).toEqual(r.items.slice(0, 3)); expect(line(s, r.items[0])?.badge).toMatch(/^逾期/);
  });
  it("缺源文件排在最后，不挤掉急事", () => { const k = q().items.map((i) => i.kind), at = k.indexOf("missingSource"); if (at >= 0) expect(k.slice(at).every((x) => x === "missingSource")).toBe(true); });
  it("已删除的品牌不会变成全库", () => { expect(portsOf(s).queue("没有这个品牌").kind).toBe("invalidScope"); });
  it("收起后记住", () => { portsOf(s).setCollapsed(true); expect(q().collapsed).toBe(true); portsOf(s).setCollapsed(false); expect(q().collapsed).toBe(false); });
  it("最近和常用各自独立", () => {
    const p = portsOf(s), [a, b] = s.data.companies; p.updateShortcut(a.id, "visit"); p.updateShortcut(b.id, "visit"); p.updateShortcut(a.id, "pin"); p.updateShortcut(a.id, "forget");
    expect(p.shortcuts(null)).toMatchObject({ pinned: [a.id], recent: [b.id] });
  });
  it("联系过、没到跟进日的不再占位置，只计入等回复", async () => {
    const p = portsOf(s), o = pending().find((x) => x.due >= s.today && D.daysBetween(s.today, x.due) <= 30)!;
    expect(has(o.key)).toBe(true);
    const d = p.drafts.open({ session: p.session, keys: [o.key], purpose: "handoff", channel: "email" }); if (d.kind === "ready") await p.confirm(d.draft);
    expect(has(o.key)).toBe(false); expect(q().counts.waiting).toBe(1);
    s.today = D.addDays(s.today, s.followUpDays(s.responsibleParty(o)!.id)); s.emit();
    const later = q().items.find((i) => i.key === o.key); expect(later && "followUp" in later && later.followUp?.needsFollowUp).toBe(true); // 届时可能已逾期，仍要提示跟进
  });
  it("同一中介两件以上才提示一起写", () => { const h = batchHint(s, q().items); expect(h && h.keys.length).toBeGreaterThan(1); expect(batchHint(s, q().items.slice(0, 1))).toBeNull(); });
});

describe("搜索", () => {
  const searchAll = (_: Store, t: string, scope: Scope) => searchSections(s, portsOf(s), t, scope);
  const kinds = (t: string) => searchAll(s, t, "all").map((x) => x.scope);
  it("编号、繁体、组合词都能找到", () => {
    const c = s.data.companies.find((x) => x.registrationNumber)!;
    expect(searchAll(s, c.registrationNumber, "company")[0].hits[0].id).toBe(`company:${c.id}`);
    expect(kinds("遠瀾")).toContain("company"); expect(searchAll(s, "远澜控股 申报表", "filing")[0].hits.length).toBeGreaterThan(0); expect(kinds("明德")).toContain("party");
  });
  it("给了品牌时申报也只在品牌内找", () => { const g = s.data.groups[0], ids = s.companyIDsForFilter(g.id)!; for (const x of searchSections(s, portsOf(s), "年", "filing", g.id)[0]?.hits ?? []) expect(x.kind === "filing" && ids.has(x.o.company.id)).toBe(true); });
  it("空词不返回，限定范围只返回那一类", () => { expect(searchAll(s, "  ", "all")).toEqual([]); expect(searchAll(s, "远澜", "company").every((x) => x.scope === "company")).toBe(true); });
});

describe("本机视角", () => {
  it("看得见就不动筛选；范围或联系进度挡住时放宽并留住原来的；失效的不改筛选", () => {
    const p = portsOf(s), o = s.openObligations.filter((x) => x.due >= s.today).sort((a, b) => a.due.localeCompare(b.due))[0], own = { filters: { group: "", company: "", party: "", range: 365 } as FilingFilters, status: "todo" as const };
    expect(landOn(p.resolve(o.key, own.filters), own, () => "todo")).toMatchObject({ key: o.key, back: null, scope: own });
    expect(landOn(p.resolve(o.key, own.filters), own, () => "waiting")).toMatchObject({ key: o.key, back: own, scope: { status: "" } });
    const far = s.openObligations.find((x) => D.daysBetween(s.today, x.due) > 90)!, near = { ...own, filters: { ...own.filters, range: 90 as const } };
    expect(landOn(p.resolve(far.key, near.filters), near, () => "todo")).toMatchObject({ key: far.key, back: near, scope: { status: "todo" } });
    expect(landOn(p.resolve("没有|这件|2026-01-01", own.filters), own, () => "")).toMatchObject({ key: null, back: null, scope: own, miss: { kind: "notFound" } });
  });
  it("品牌、公司、中介已经不在时去掉那一项，其余条件保留", () => {
    expect(liveScope(s, { status: "waiting", filters: { group: "没有", company: "没有", party: "没有", range: 90 } })).toEqual({ status: "waiting", filters: { group: "", company: "", party: "", range: 90 } });
  });
  it("换档案后不沿用上一份的筛选", () => { const m = viewMemory(s); m.home = { chip: "overdue", query: "x", scroll: 1 }; expect(viewMemory(new Store("/Other")).home).toBeUndefined(); });
});
