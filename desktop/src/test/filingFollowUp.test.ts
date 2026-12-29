import { describe, expect, it, vi } from "vitest";
import { lastConfirmedContact } from "../domain/filingFollowUp";
import type { ObligationRecord } from "../domain/models";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { startReminderLoop, upcomingReminders } from "../services/packets";
import { Store } from "../state/store";
import files from "./fixtures/charter-5.6.1-v1.json";

const key = "hk.annual-return|c1|2026-02-12";
const filters = { group: "", company: "other", party: "annual", range: 90 as const };
async function setup() {
  const p = new MemoryPlatform(JSON.stringify(files["templates.json"]));
  setPlatform(p);
  for (const [name, rows] of Object.entries(files)) {
    if (name.startsWith("data/")) await p.writeText("/A/" + name, JSON.stringify(rows));
  }
  const s = new Store("/A");
  s.today = "2026-02-01";
  await s.load();
  const current = () => s.openObligations.find(o => o.key === key)!;
  const reminder = () => upcomingReminders(s, 0).find(r => r.id.startsWith("charter.follow|" + key));
  return { p, s, current, reminder };
}

describe("申报跟进与通知共用一套日期", () => {
  it("事项、规则、公司三个层级决定间隔，工作台与通知的时间一致", async () => {
    const { s, current, reminder } = await setup();
    s.saveSettings(x => { x.notificationHour = 14; x.notificationMinute = 35; });
    expect(s.dueFollowUps().map(x => x.obligation.key)).toEqual([key]);
    expect(s.dueFollowUps("deleted-brand")).toEqual([]);
    expect(reminder()?.at).toBe(new Date("2026-02-01T14:35:00").getTime());
    s.resetObligationParty(current());
    expect(s.filingFollowUp(current())).toMatchObject({ due: "2026-02-05", days: 7 });
    expect(s.waitingTooLong(current())).toBe(false);
    expect(s.dueFollowUps()).toEqual([]);
    expect(reminder()?.at).toBe(new Date("2026-02-05T14:35:00").getTime());
    s.commit(d => { delete d.companies[0].rulePartyIDs["hk.annual-return"]; });
    expect(s.filingFollowUp(current())).toMatchObject({ due: "2026-02-12", days: 14 });
    expect(reminder()?.at).toBe(new Date("2026-02-12T14:35:00").getTime());
    await s.flushWrites();
  });

  it("复制催办文字不顺延，重新确认联系后开启新一轮提醒，办结停止", async () => {
    const { s, current, reminder } = await setup();
    const initial = reminder()!;
    s.nudge(current(), "消息");
    expect(current().record?.log?.at(-1)?.action).toBe("copied");
    expect(reminder()).toEqual(initial);
    expect(s.waitingTooLong(current())).toBe(true);
    s.confirmSent([current()], undefined, "消息");
    expect(s.filingFollowUp(current())).toEqual({ since: s.today, due: "2026-02-04", days: 3, needsFollowUp: false });
    expect(reminder()!.id).not.toBe(initial.id);
    s.complete(current(), undefined, { toast: false });
    expect(reminder()).toBeUndefined();
    expect(s.dueFollowUps()).toEqual([]);
    await s.flushWrites();
  });

  it("旧版已经通知的催办不补发，新一轮到期只提醒一次", async () => {
    const { p, s, current, reminder } = await setup();
    p.prefSet("sentReminders", JSON.stringify(["charter.follow|" + key]));
    const clock = vi.spyOn(Date, "now");
    const check = async () => {
      clock.mockReturnValue(reminder()!.at + 1000);
      const stop = startReminderLoop(s);
      stop();
      await Promise.resolve();
    };
    try {
      await check();
      expect(p.notes.filter(n => n.title.startsWith("需要催办"))).toHaveLength(0);
      s.confirmSent([current()]);
      await check();
      await check();
      expect(p.notes.filter(n => n.title.startsWith("需要催办"))).toHaveLength(1);
    } finally {
      clock.mockRestore();
      await s.flushWrites();
    }
  });

  it("兼容 waiting，跳过旧版仅复制的催办日志及退回前的联系", async () => {
    const { current } = await setup();
    const record: ObligationRecord = { ...current().record!, status: "waiting", handedOffOn: undefined, log: [
      { action: "sent", at: new Date("2026-01-29T09:00:00").toISOString() },
      { action: "nudged", at: new Date("2026-01-31T09:00:00").toISOString() },
    ] };
    expect(lastConfirmedContact(record)).toBe("2026-01-29");
    record.log!.push({ action: "reverted", at: "2026-02-01T08:00:00Z" });
    expect(lastConfirmedContact(record)).toBeUndefined();
    expect(lastConfirmedContact({ ...record, status: "drafted", handedOffOn: "2026-02-01" })).toBeUndefined();
  });

  it("草稿及待发送状态不产生跟进，旧间隔缺失或无效时回退到 14 天", async () => {
    const { s, current, reminder } = await setup();
    s.revertToPending(current());
    expect(reminder()).toBeUndefined();
    s.draft([current()], s.party("annual")!, "邮件");
    expect(reminder()).toBeUndefined();
    s.confirmSent([current()]);
    for (const days of [-1, Number.MAX_SAFE_INTEGER]) {
      s.commit(d => { d.parties.find(p => p.id === "annual")!.followUpDays = days; });
      expect(s.filingFollowUp(current())).toMatchObject({ days: 14, due: "2026-02-15" });
    }
    await s.flushWrites();
  });
});

describe("申报会话隔离", () => {
  it("相同事项键在另一目录或重载后不能被旧请求打开", async () => {
    const { p, s } = await setup();
    const request = { key, session: s.filingSession, filters };
    expect(s.resolveFilingTarget(request)).toMatchObject({ kind: "open", adjusted: ["company", "party"] });
    await p.copyTree("/A", "/B");
    await s.changeDataRoot("/B");
    expect(s.resolveFilingTarget(request)).toEqual({ kind: "sessionMismatch" });
    const second = { ...request, session: s.filingSession };
    expect(s.resolveFilingTarget(second).kind).toBe("open");
    await s.load();
    expect(s.resolveFilingTarget(second).kind).toBe("sessionMismatch");
    s.loadFailed = true;
    expect(s.resolveFilingTarget({ ...request, session: s.filingSession }).kind).toBe("unavailable");
    expect(s.dueFollowUps()).toEqual([]);
    expect(upcomingReminders(s, 0)).toEqual([]);
  });

  it("旧档案的撤销不能改写新档案中的同名记录", async () => {
    const { p, s, current } = await setup();
    const { undo } = s.complete(current(), undefined, { toast: false });
    await s.flushWrites();
    await p.copyTree("/A", "/B");
    await s.changeDataRoot("/B");
    const records = s.data.records;
    undo();
    expect(s.toast?.kind).toBe("failure");
    expect(s.data.records).toBe(records);
    expect(records.find(r => r.key === key)?.status).toBe("done");
  });

  it("根据操作前的最新记录撤销，一次还原全批，保留无关事项的后续改动", async () => {
    const { s, current } = await setup();
    const [a, b] = s.openObligations.filter(o => o.rule.id === "hk.address-change");
    s.setObligationNote(a, "提交前补充");
    s.confirmSent([a, b]);
    const undo = s.toast!.action!;
    s.setObligationNote(current(), "无关编辑");
    undo();
    expect(s.data.records.find(r => r.key === a.key)).toMatchObject({ status: "pending", note: "提交前补充" });
    expect(s.data.records.find(r => r.key === b.key)).toBeUndefined();
    expect(current().record?.note).toBe("无关编辑");
    await s.flushWrites();
  });

  it("批量交办后若其中一条另有编辑，整批撤销停止", async () => {
    const { s } = await setup();
    const batch = s.openObligations.filter(o => o.rule.id === "hk.address-change");
    s.confirmSent(batch);
    const undo = s.toast!.action!;
    s.setObligationNote(batch[1], "补充说明");
    const records = s.data.records;
    undo();
    expect(s.toast?.kind).toBe("failure");
    expect(s.data.records).toBe(records);
    expect(batch.map(o => records.find(r => r.key === o.key)?.status)).toEqual(["handedOff", "handedOff"]);
    await s.flushWrites();
  });
});
