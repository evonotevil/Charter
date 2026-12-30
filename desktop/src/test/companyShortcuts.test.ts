import { describe, expect, it, vi } from "vitest";
import { getCompanyShortcuts, updateCompanyShortcuts, type CompanyShortcutUpdate } from "../state/companyShortcuts";
import { ungrouped } from "../state/store";
import { filingFixture } from "./filingFixture";

async function setup() {
  const { s, p } = await filingFixture();
  const first = s.data.companies[0];
  s.commit(d => {
    for (let i = 2; i <= 7; i++) d.companies.push({ ...first, id: "c" + i, name: "示例公司" + i });
    d.groups.push({ id: "one", name: "第一组", tops: [], extraCompanyIDs: ["c1", "c2"], notes: "" });
  });
  await s.flushWrites();
  const session = s.filingSession;
  const update = (action: CompanyShortcutUpdate["action"], companyID: string) =>
    updateCompanyShortcuts(s, { session, companyID, action });
  const get = (group?: string | null) => getCompanyShortcuts(s, { session, group });
  return { p, s, get, update, session };
}

describe("本机公司快捷入口", () => {
  it("最近按访问顺序去重并保留五家，固定与移除最近相互独立", async () => {
    const { update, get, p, s } = await setup();
    const before = s.data;
    const persist = vi.spyOn(s, "persist");
    for (const id of ["c1", "c2", "c3", "c4", "c5", "c6", "c4"]) expect(update("visit", id).kind).toBe("saved");
    for (const id of ["c4", "c2", "c4"]) update("pin", id);
    expect(get()).toMatchObject({ kind: "ready", pinned: ["c2", "c4"], recent: ["c4", "c6", "c5", "c3", "c2"] });
    update("unpin", "c2");
    update("forget", "c4");
    const expected = { pinned: ["c4"], recent: ["c6", "c5", "c3", "c2"] };
    expect(get()).toMatchObject(expected);
    expect(JSON.parse(p.prefs.get("companyShortcuts:/A")!)).toEqual(expected);
    expect(s.data).toBe(before);
    expect(persist).not.toHaveBeenCalled();
    expect(s.canUndo).toBe(false);
  });

  it("品牌和未分组范围只改变可见项，跨品牌访问不会清掉其他公司的入口", async () => {
    const { update, get, p } = await setup();
    for (const id of ["c1", "c3", "c2"]) { update("visit", id); update("pin", id); }
    const before = structuredClone(p.prefs);
    expect(get("one")).toMatchObject({ kind: "ready", group: "one", pinned: ["c2", "c1"], recent: ["c2", "c1"] });
    expect(get(ungrouped)).toMatchObject({ pinned: ["c3"], recent: ["c3"] });
    expect(get("deleted").kind).toBe("invalidScope");
    expect(p.prefs).toEqual(before);
    update("visit", "c7");
    expect(get(null)).toMatchObject({ pinned: ["c2", "c3", "c1"], recent: ["c7", "c2", "c3", "c1"] });
  });

  it("不沿用旧版全局偏好，同 ID 的不同档案各自保留，重载后旧会话失效", async () => {
    const { p, s, get, update } = await setup();
    p.prefSet("recentCompanies", '["c1","c2"]');
    expect(get()).toMatchObject({ recent: [], pinned: [] });
    update("visit", "c1");
    update("pin", "c2");
    await p.writeText("/B/data/companies.json", JSON.stringify(s.data.companies));
    await s.changeDataRoot("/B");
    expect(get().kind).toBe("sessionMismatch");
    expect(update("pin", "c1").kind).toBe("sessionMismatch");
    expect(getCompanyShortcuts(s, { session: s.filingSession })).toMatchObject({ pinned: [], recent: [] });
    updateCompanyShortcuts(s, { session: s.filingSession, action: "pin", companyID: "c1" });
    await s.changeDataRoot("/A");
    expect(getCompanyShortcuts(s, { session: s.filingSession })).toMatchObject({ pinned: ["c2"], recent: ["c1"] });
    const old = s.filingSession;
    await s.load();
    expect(updateCompanyShortcuts(s, { session: old, action: "forget", companyID: "c1" }).kind).toBe("sessionMismatch");
    expect(p.prefGet("recentCompanies")).toBe('["c1","c2"]');
  });

  it("忽略损坏字段、重复及无效 ID，不在读取时改写偏好", async () => {
    const { p, get, update } = await setup();
    const key = "companyShortcuts:/A";
    for (const raw of ["{", "null", '["c1"]', '{"recent":3,"pinned":{}}']) {
      p.prefSet(key, raw);
      expect(get()).toMatchObject({ recent: [], pinned: [] });
      expect(p.prefGet(key)).toBe(raw);
    }
    const raw = JSON.stringify({ pinned: ["c3", "c3", "missing"], recent: ["", 2, "c2", {}, null, "c2", "c3"], note: "内部备注" });
    p.prefSet(key, raw);
    const result = get();
    if (result.kind !== "ready") throw new Error(result.kind);
    expect(result).toMatchObject({ pinned: ["c3"], recent: ["c2", "c3"] });
    result.recent.length = 0;
    expect(get()).toMatchObject({ recent: ["c2", "c3"] });
    expect(p.prefGet(key)).toBe(raw);
    expect(update("visit", "c1").kind).toBe("saved");
    expect(JSON.parse(p.prefGet(key)!)).toEqual({ pinned: ["c3"], recent: ["c1", "c2", "c3"] });
  });

  it("已删除、空白或指向多家公司的 ID 都不能成为入口", async () => {
    const { s, p, get, update } = await setup();
    update("visit", "c1"); update("pin", "c2");
    const first = s.data.companies[0];
    s.commit(d => {
      d.companies = d.companies.filter(c => c.id !== "c2");
      d.companies.push({ ...first, name: "重复 ID" }, { ...first, id: " " });
    });
    await s.flushWrites();
    const before = structuredClone(p.prefs);
    expect(get()).toMatchObject({ pinned: [], recent: [] });
    for (const id of ["c1", "c2", "", " "]) expect(update("pin", id).kind).toBe("invalidCompany");
    expect(p.prefs).toEqual(before);
  });

  it("档案不可用时不访问偏好", async () => {
    const { s, p, get, update } = await setup();
    const read = vi.spyOn(p, "prefGet");
    const write = vi.spyOn(p, "prefSet");
    s.isImporting = true;
    expect(get().kind).toBe("unavailable");
    expect(update("visit", "c1").kind).toBe("unavailable");
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it("读取异常、写入异常及静默写入失败均不报告保存成功", async () => {
    const { p, get, update } = await setup();
    update("pin", "c1");
    const fail = () => { throw new Error("无法访问本机偏好"); };
    vi.spyOn(p, "prefGet").mockImplementationOnce(fail).mockImplementationOnce(fail);
    const write = vi.spyOn(p, "prefSet");
    expect(get().kind).toBe("storageFailed");
    expect(update("visit", "c2").kind).toBe("storageFailed");
    expect(write).not.toHaveBeenCalled();
    write.mockImplementationOnce(fail).mockImplementationOnce(() => {});
    expect(update("unpin", "c1").kind).toBe("storageFailed");
    expect(update("visit", "c2").kind).toBe("storageFailed");
    expect(get()).toMatchObject({ pinned: ["c1"], recent: [] });
  });
});
