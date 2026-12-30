import { describe, expect, it, vi } from "vitest";
import { emptyArchive, newPerson, ref, type Document } from "../domain/models";
import { ungrouped, type Store } from "../state/store";
import { getWorkbench, getWorkQueue, setWorkQueueCollapsed } from "../state/workbench";
import { filingFixture } from "./filingFixture";

const annual = "hk.annual-return|c1|2026-02-12";
const change = "hk.address-change|c1|2026-02-09|";

function read(s: Store, horizon?: number, group?: string | null) {
  const result = getWorkbench(s, { session: s.filingSession, group, horizon });
  if (result.kind !== "ready") throw new Error(result.kind);
  return result;
}

describe("只读工作台", () => {
  it("待办默认展开，本机收起偏好只属于当前目录", async () => {
    const { s } = await filingFixture();
    const session = s.filingSession;
    expect(getWorkQueue(s, { session })).toMatchObject({ collapsed: false });
    expect(setWorkQueueCollapsed(s, session, true).kind).toBe("saved");
    expect(getWorkQueue(s, { session })).toMatchObject({ collapsed: true });
    await s.changeDataRoot("/B");
    expect(setWorkQueueCollapsed(s, session, true).kind).toBe("sessionMismatch");
    expect(getWorkQueue(s, { session: s.filingSession })).toMatchObject({ collapsed: false });
  });

  it("继续写只列已编辑的邮件，不显示正文，旧入口不会重新创建已删除的草稿", async () => {
    const { s } = await filingFixture();
    const request = { session: s.filingSession, keys: [change + "a"], channel: "email" as const, purpose: "handoff" as const };
    const state = s.filingDrafts.open(request);
    if (state.kind !== "ready") throw new Error(state.kind);
    expect(read(s).drafts).toEqual([]);
    s.filingDrafts.save(state.draft, "不能进入总览");
    const [entry] = read(s).drafts;
    expect(entry).toMatchObject({ ...request, edited: true, updatedAt: expect.any(Number) });
    expect(JSON.stringify(entry)).not.toContain("不能进入总览");
    expect(s.filingDrafts.discard(entry).kind).toBe("discarded");
    expect(s.filingDrafts.validate(entry).kind).toBe("conflict");
    expect(read(s).drafts).toEqual([]);
  });
  it("按调整后的截止日分组，窗口外仍可跟进，同日变更按完整键区分", async () => {
    const { s } = await filingFixture();
    const before = s.data, persist = vi.spyOn(s, "persist");
    const full = read(s);
    expect(full).toMatchObject({ session: s.filingSession, group: null, horizon: 30 });
    const follow = { companyID: "c1", key: annual };
    expect(full.filings.followUps.rows).toEqual([follow]);
    expect(full.filings.all).toEqual({ count: 3, companyCount: 1, rows: full.filings.upcoming.rows });
    expect(read(s, 7).filings.all.rows).toEqual([follow]);
    expect(read(s, 8).filings.upcoming.rows.map(r => r.key).sort()).toEqual([change + "a", change + "b"]);
    expect(read(s, 9).filings.upcoming.rows).toContainEqual(follow);
    expect(read(s, -1).horizon).toBe(0);
    expect(read(s, 500).horizon).toBe(365);
    expect(read(s, NaN).horizon).toBe(30);
    expect(s.data).toBe(before);
    expect(persist).not.toHaveBeenCalled();
    expect(s.canUndo).toBe(false);
  });

  it("零天也显示逾期和今天，办结后从对应清单和合集移除", async () => {
    const { s } = await filingFixture();
    const event = (id: string) => s.openObligations.find(o => o.key === change + id)!;
    s.reschedule(event("a"), "2026-01-31");
    s.reschedule(event("b"), s.today);
    expect(read(s, 0).filings).toMatchObject({
      overdue: { count: 1, rows: [{ key: change + "a" }] },
      dueToday: { count: 1, rows: [{ key: change + "b" }] },
      upcoming: { count: 0 }, followUps: { count: 1 }, all: { count: 3 },
    });
    s.complete(event("a"), undefined, { toast: false });
    expect(read(s, 0).filings).toMatchObject({ overdue: { count: 0 }, all: { count: 2 } });
    await s.flushWrites();
  });

  it("品牌与未归入品牌同时限制申报和档案，关闭合规只隐藏申报", async () => {
    const { s } = await filingFixture();
    const company = s.data.companies[0];
    s.commit(d => {
      d.companies.push({ ...company, id: "c2", trackingSince: "2026-01-01" });
      d.groups.push({ id: "g", name: "品牌", tops: [], extraCompanyIDs: ["c1"], notes: "" });
      d.library.archiveItems = { HK: ["common.receipt"] };
    });
    await s.flushWrites();
    await s.checkFiles(true);
    const all = read(s);
    expect(all.filings.all).toMatchObject({ count: 4, companyCount: 2 });
    expect(all.files.missing).toMatchObject({ count: 2, companyCount: 2 });
    const first = read(s, 30, "g"), second = read(s, 30, ungrouped);
    expect(first.group).toBe("g");
    expect(first.filings.all.count).toBe(3);
    expect(first.files.fileMissing.rows.map(r => r.companyID)).toEqual(["c1"]);
    expect(second.filings.all.rows.map(r => r.companyID)).toEqual(["c2"]);
    expect(second.filings.followUps.count).toBe(0);
    expect(second.files.missing.rows.map(r => r.companyID)).toEqual(["c2"]);
    vi.spyOn(s, "complianceOn", "get").mockReturnValue(false);
    const off = read(s);
    for (const list of Object.values(off.filings)) expect(list).toEqual({ count: 0, companyCount: 0, rows: [] });
    expect(off.files).toEqual(all.files);
  });

  it("缺件按条目，提醒逐份计，排除个人、非在管公司、不适用条目和旧版", async () => {
    const { s, p } = await filingFixture();
    const person = newPerson("个人姓名");
    const source = s.data.documents[0], type = s.data.library.documentTypes[0], company = s.data.companies[0];
    const make = (id: string, patch: Partial<Document> = {}): Document => ({
      ...source, id, typeID: "proof", filePath: "files/" + id + ".txt", notes: "内部备注", ...patch,
    });
    const docs = [
      make("gone", { issueDate: s.today }), make("late", { expiryDate: "2026-01-31" }),
      make("soon", { expiryDate: "2026-03-03" }), make("today", { expiryDate: s.today }),
      make("fresh", { expiryDate: "2026-03-04" }), make("update", { needsUpdate: true }), make("unknown"),
      make("old", { supersededBy: "fresh" }), make("hidden", { typeID: "na" }),
      make("personal", { owner: ref("person", person.id) }), make("closed", { owner: ref("company", "c2") }),
    ];
    for (const doc of docs) if (doc.id !== "gone") await p.writeText(s.fileURL(doc), "内容");
    s.commit(d => {
      const ids = ["proof", "absent", "na"];
      d.library.documentTypes.push(...ids.map(id => ({ ...type, id, validity: "expiryOnDocument" as const })));
      d.library.archiveItems = { HK: ids };
      d.companies[0].archive = { ...emptyArchive(), custody: { na: "na" } };
      d.companies.push({ ...company, id: "c2", status: "dissolved" });
      d.people.push(person);
      d.documents = docs;
    });
    await s.flushWrites();
    await s.checkFiles(true);
    const result = read(s, 0), { missing, ...alerts } = result.files;
    expect(missing.rows).toEqual([{ companyID: "c1", typeID: "proof" }, { companyID: "c1", typeID: "absent" }]);
    expect({ companies: missing.companyCount, items: missing.count }).toEqual(s.missingSummary(null));
    expect(alerts.fileMissing.rows).toEqual([{ companyID: "c1", typeID: "proof", documentID: "gone" }]);
    expect(alerts.expiring.rows.map(r => r.documentID).sort()).toEqual(["soon", "today"]);
    const counts = s.companyFileAlerts(s.company("c1")!);
    expect(counts).toEqual({ expired: 1, expiring: 2, needsUpdate: 1, unknown: 1, fileMissing: 1 });
    for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
      expect(alerts[key]).toMatchObject({ count: counts[key], companyCount: 1 });
      expect(alerts[key].rows).toHaveLength(counts[key]);
    }
    expect(JSON.stringify(result)).not.toMatch(/个人姓名|示例一号|内部备注|等待回执|files\//);
  });

  it("失效会话、未知品牌和暂不可用状态不读取清单", async () => {
    const { s } = await filingFixture();
    const session = s.filingSession;
    const open = vi.spyOn(s, "openObligations", "get"), archive = vi.spyOn(s, "archive");
    expect(getWorkbench(s, { session: "invalid" })).toEqual({ kind: "sessionMismatch" });
    expect(getWorkbench(s, { session, group: "deleted" })).toEqual({ kind: "invalidScope" });
    for (const flag of ["isImporting", "isLoading", "loadFailed"] as const) {
      s[flag] = true;
      expect(getWorkbench(s, { session })).toEqual({ kind: "unavailable" });
      s[flag] = false;
    }
    expect(open).not.toHaveBeenCalled();
    expect(archive).not.toHaveBeenCalled();
  });
});
