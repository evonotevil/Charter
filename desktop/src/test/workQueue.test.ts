import { describe, expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { ungrouped, type Store } from "../state/store";
import { getWorkbench, getWorkQueue } from "../state/workbench";
import { filingFixture } from "./filingFixture";

const annual = "hk.annual-return|c1|2026-02-12";
const change = "hk.address-change|c1|2026-02-09|";
const find = (s: Store, key: string) => s.openObligations.find(o => o.key === key)!;

function read(s: Store, group?: string) {
  const result = getWorkQueue(s, { session: s.filingSession, group });
  if (result.kind !== "ready") throw new Error(result.kind);
  for (const key of Object.keys(result.counts) as (keyof typeof result.counts)[]) {
    expect(result.rows[key]).toHaveLength(result.counts[key]);
  }
  expect(result.preview).toEqual(result.items.slice(0, 3));
  return result;
}

async function withFiles() {
  const { s, p } = await filingFixture();
  const company = s.data.companies[0], type = s.data.library.documentTypes[0];
  const docs = ["z", "a", "gone", "personal"].map(id => ({
    ...s.data.documents[0], id, typeID: "proof", expiryDate: "2026-01-30", filePath: "files/" + id,
    owner: id === "personal" ? ref("person", "p1") : ref("company", "c1"),
    addedOn: id === "gone" ? s.today : "2026-01-01", notes: "内部备注",
  }));
  for (const doc of docs.slice(0, 2)) await p.writeText(s.fileURL(doc), "内容");
  s.commit(d => {
    d.companies.push({ ...company, id: "c2", trackingSince: "2026-01-01" });
    d.groups.push({ id: "brand", name: "一组", tops: [], extraCompanyIDs: ["c1"], notes: "" });
    d.library.documentTypes.push({ ...type, id: "proof" }, { ...type, id: "empty" });
    d.library.archiveItems = { HK: ["proof", "empty"] };
    d.documents = docs;
  });
  await s.flushWrites();
  await s.checkFiles(true);
  return s;
}

describe("总览工作队列", () => {
  it("按优先级合并五类任务，同类文件按标识稳定排序，缺件按公司去重", async () => {
    const s = await withFiles();
    s.reschedule(find(s, change + "a"), "2026-01-31");
    await s.flushWrites();
    const before = s.data, persist = vi.spyOn(s, "persist");
    const result = read(s, "brand");
    expect(result.items.map(r => r.kind)).toEqual(["overdue", "expiredFile", "expiredFile", "followUp", "dueSoon", "missingSource"]);
    expect(result.rows.expiredFile.map(r => r.documentID)).toEqual(["a", "z"]);
    expect(result.rows.missingSource).toEqual([{ kind: "missingSource", companyID: "c1", documentID: "gone" }]);
    expect(result.rows.missingCompanies).toEqual([{ companyID: "c1" }]);
    expect(s.missingSummary("brand")).toEqual({ companies: 1, items: 2 });
    expect(result.rows.followUp[0]).toMatchObject({ key: annual, due: "2026-02-10", followUp: { due: s.today } });
    expect(result.rows.dueSoon.map(r => r.key)).toEqual([change + "b"]);
    expect(JSON.stringify(result)).not.toMatch(/内部备注|示例一号|等待回执|files\/|personal/);
    expect(s.data).toBe(before);
    expect(persist).not.toHaveBeenCalled();
  });

  it("今天与第 30 天在窗口内，第 31 天只在已到跟进日时出现", async () => {
    const { s } = await filingFixture();
    s.reschedule(find(s, change + "a"), s.today);
    s.reschedule(find(s, change + "b"), "2026-03-03");
    s.reschedule(find(s, annual), "2026-03-04");
    const queue = read(s);
    expect(queue.rows.dueSoon.map(r => r.due)).toEqual([s.today, "2026-03-03"]);
    expect(queue.rows.followUp.map(r => r.key)).toEqual([annual]);
    s.reschedule(find(s, change + "b"), "2026-03-04");
    expect(read(s).counts.dueSoon).toBe(1);
    await s.flushWrites();
  });

  it("已联系未到跟进日只进入等待，逾期优先于等待和跟进，原始计数独立保留", async () => {
    const { s } = await filingFixture();
    s.reschedule(find(s, annual), "2026-01-30");
    expect(read(s).counts).toMatchObject({ overdue: 1, followUp: 0, waiting: 0 });
    expect(getWorkbench(s, { session: s.filingSession })).toMatchObject({
      filings: { overdue: { count: 1 }, followUps: { count: 1 }, all: { count: 3 } },
    });
    s.confirmSent([find(s, annual)], undefined, "邮件");
    expect(read(s).counts).toMatchObject({ overdue: 1, followUp: 0, waiting: 0 });
    s.reschedule(find(s, annual), s.today);
    const waiting = read(s);
    expect(waiting.rows.waiting).toMatchObject([{ key: annual, followUp: { due: "2026-02-04" } }]);
    expect(waiting.items.map(r => "key" in r && r.key)).toEqual([change + "a", change + "b"]);
    s.complete(find(s, annual), undefined, { toast: false });
    expect(read(s).counts.waiting).toBe(0);
    await s.flushWrites();
  });

  it("同日同名变更按完整键排序，不随读取先后变化", async () => {
    const { s } = await filingFixture();
    const initial = read(s);
    expect(initial.rows.dueSoon.map(r => r.key)).toEqual([change + "a", change + "b"]);
    s.commit(d => { d.changes.reverse(); });
    expect(read(s)).toEqual(initial);
    await s.flushWrites();
  });

  it("品牌同时过滤文件与申报，失效范围不可扩大，关闭合规只显示文件任务", async () => {
    const s = await withFiles();
    const session = s.filingSession;
    const other = read(s, ungrouped);
    expect(other.items.map(r => r.companyID)).toEqual(["c2"]);
    expect(other.rows.missingCompanies).toEqual([{ companyID: "c2" }]);
    expect(read(s).counts.missingCompanies).toBe(2);
    vi.spyOn(s, "complianceOn", "get").mockReturnValue(false);
    expect(read(s).items.map(r => r.kind)).toEqual(["expiredFile", "expiredFile", "missingSource"]);
    const archive = vi.spyOn(s, "archive");
    expect(getWorkQueue(s, { session: "old" })).toEqual({ kind: "sessionMismatch" });
    expect(getWorkQueue(s, { session, group: "removed" })).toEqual({ kind: "invalidScope" });
    s.isLoading = true;
    expect(getWorkQueue(s, { session })).toEqual({ kind: "unavailable" });
    expect(archive).not.toHaveBeenCalled();
  });
});
