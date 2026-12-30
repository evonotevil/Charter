import { describe, expect, it, vi } from "vitest";
import * as D from "../domain/day";
import { lastConfirmedContact } from "../domain/filingFollowUp";
import { upcomingReminders } from "../services/packets";
import { getWorkQueue } from "../state/workbench";
import type { Contact, ObligationRecord } from "../domain/models";
import type { Store } from "../state/store";
import { filingFixture } from "./filingFixture";

const primary: Contact = { id: "main", name: "甲", role: "", email: "a@example.test", phone: "" };
const alternate: Contact = { id: "other", name: "乙", role: "", email: "b@example.test", phone: "1234" };

function open(s: Store, purpose: "handoff" | "followUp" = "handoff") {
  const rule = purpose === "handoff" ? "hk.address-change" : "hk.annual-return";
  const keys = s.openObligations.filter(o => o.rule.id === rule).map(o => o.key);
  const state = s.filingDrafts.open({ session: s.filingSession, keys, purpose, channel: "email" });
  if (state.kind !== "ready") throw new Error(state.kind);
  return state.draft;
}

describe("确认申报的实际联系日和对接人", () => {
  it("整批记录指定对接人、实际联系日和确认时刻，不写正文和联系方式，整批可撤销", async () => {
    const { s, p } = await filingFixture();
    s.commit(d => { d.parties[0].contacts = [primary, alternate]; });
    const saved = s.filingDrafts.save(open(s), "草稿私密正文");
    if (saved.kind !== "ready") throw new Error(saved.kind);
    const before = s.data.records;
    const at = "2026-02-01T09:15:30.000Z";
    const clock = vi.spyOn(D, "nowStamp").mockReturnValue(at);
    const options = { contactedOn: "2026-01-30", contactID: alternate.id };
    const first = s.confirmFilingContact(saved.draft, options);
    clock.mockRestore();
    expect(await s.confirmFilingContact(saved.draft, options)).toMatchObject({ kind: "blocked", reason: "purposeChanged" });
    const result = await first;
    if (result.kind !== "recorded") throw new Error(result.kind);
    const text = await p.readText("/A/data/obligations.json");
    for (const value of ["草稿私密正文", alternate.name, alternate.email, alternate.phone]) expect(text).not.toContain(value);
    const records: ObligationRecord[] = JSON.parse(text);
    expect(saved.draft.keys).toHaveLength(2);
    for (const key of saved.draft.keys) {
      const record = records.find(r => r.key === key)!;
      expect(record.handedOffOn).toBe(options.contactedOn);
      expect(record.log).toEqual([{ action: "sent", at, partyID: "default", channel: "邮件", ...options }]);
    }
    expect(result.undo()).toEqual({ kind: "undone" });
    await s.flushWrites();
    expect(s.data.records).toEqual(before);
  });

  it.each([
    { label: "默认主对接人", contacts: [primary, alternate], name: "", expected: primary.id },
    { label: "旧档案的单一联系人", contacts: undefined, name: "旧联系人", expected: "default-c" },
    { label: "仅有经办方的旧档案", contacts: undefined, name: "", expected: undefined },
  ])("无参确认兼容$label，联系日默认为当天", async ({ contacts, name, expected }) => {
    const { s } = await filingFixture();
    s.commit(d => { d.parties[0].contacts = contacts; d.parties[0].contactName = name; });
    const draft = open(s);
    expect((await s.confirmFilingContact(draft)).kind).toBe("recorded");
    const log = s.data.records.find(r => r.key === draft.keys[0])!.log![0];
    expect(log.contactedOn).toBe(s.today);
    expect(log.contactID).toBe(expected);
  });

  it("非法、宽松写法和未来日期全部拒绝，档案与草稿均不变", async () => {
    const { s } = await filingFixture();
    const draft = open(s), before = s.data;
    for (const contactedOn of ["", "2026-1-01", "2026/01/01", " 2026-01-30", "2025-02-29", "2026-02-02"]) {
      expect(await s.confirmFilingContact(draft, { contactedOn })).toEqual({ kind: "invalid", reason: "date" });
    }
    expect(s.data).toBe(before);
    expect(s.filingDrafts.validate(draft)).toEqual({ kind: "ready", draft });
  });

  it("提交时复核对接人，拒绝空值、已移除、跨方或重复的 ID，不回退到主对接人", async () => {
    const { s } = await filingFixture();
    s.commit(d => { d.parties[0].contacts = [primary, alternate]; });
    const draft = open(s);
    const invalid = async (contactID?: string) => {
      const before = s.data.records;
      expect(await s.confirmFilingContact(draft, { contactID })).toEqual({ kind: "invalid", reason: "contact" });
      expect(s.data.records).toBe(before);
    };
    await invalid("");
    s.commit(d => { d.parties[0].contacts = [primary]; });
    await invalid(alternate.id);
    s.commit(d => { d.parties[1].contacts = [alternate]; });
    await invalid(alternate.id);
    s.commit(d => { d.parties[0].contacts = [primary, alternate]; });
    await invalid(alternate.id);
    s.commit(d => { d.parties[0].contacts = [primary, { ...alternate, id: primary.id }]; });
    await invalid(primary.id);
    await invalid();
    await s.flushWrites();
  });

  it("补录更早联系保留真实日期，不提前跟进，旧版本再次提交仍需复核", async () => {
    const { s } = await filingFixture();
    const draft = open(s, "followUp");
    const contactedOn = "2026-01-20";
    expect((await s.confirmFilingContact(draft, { contactedOn })).kind).toBe("recorded");
    expect(await s.confirmFilingContact(draft, { contactedOn })).toMatchObject({ kind: "needsReview", changes: ["contacted"] });
    await s.load();
    const o = s.openObligations.find(o => o.key === draft.keys[0])!;
    expect(o.record?.log?.at(-1)).toMatchObject({ action: "sent", contactedOn });
    expect(o.record?.handedOffOn).toBe("2026-01-29");
    expect(s.filingFollowUp(o)).toMatchObject({ since: "2026-01-29", due: "2026-02-01", needsFollowUp: true });
  });

  it("补录较近的联系后从实际联系日起算，重试保存不重复追加日志", async () => {
    const { s } = await filingFixture();
    s.commit(d => { d.parties.find(p => p.id === "special")!.contacts = [primary, alternate]; });
    await s.flushWrites();
    const draft = open(s, "followUp");
    const options = { contactedOn: "2026-01-31", contactID: alternate.id };
    vi.spyOn(s.folder, "save").mockRejectedValueOnce(new Error("空间不足"));
    expect((await s.confirmFilingContact(draft, options)).kind).toBe("saveFailed");
    await s.retrySave();
    await s.load();
    const o = s.openObligations.find(o => o.key === draft.keys[0])!;
    expect(o.record?.log).toHaveLength(2);
    expect(o.record?.log?.at(-1)).toMatchObject({ action: "sent", ...options });
    expect(s.filingFollowUp(o)).toMatchObject({ since: options.contactedOn, due: "2026-02-03", needsFollowUp: false });
    const queue = getWorkQueue(s, { session: s.filingSession });
    if (queue.kind !== "ready") throw new Error(queue.kind);
    expect(queue.rows.waiting).toMatchObject([{ key: o.key, followUp: { due: "2026-02-03" } }]);
    expect(upcomingReminders(s, 0).find(r => r.id.startsWith("charter.follow|" + o.key))?.at)
      .toBe(new Date(`2026-02-03T00:00:00`).setHours(s.data.settings.notificationHour, s.data.settings.notificationMinute));
  });

  it("只有日志时按本轮最近的实际日期计算，旧 sent 仍可按确认时刻推算", async () => {
    const { s } = await filingFixture();
    const at = "2026-02-01T12:00:00.000Z";
    const record: ObligationRecord = { ...s.data.records[1], status: "waiting", handedOffOn: undefined, log: [
      { action: "sent", at, contactedOn: "2026-02-01" },
      { action: "reverted", at },
      { action: "sent", at: new Date("2026-01-29T09:00:00").toISOString() },
      { action: "sent", at, contactedOn: "2026-01-27" },
    ] };
    expect(lastConfirmedContact(record)).toBe("2026-01-29");
    record.log!.push({ action: "sent", at, contactedOn: "2026-01-31" }, { action: "sent", at, contactedOn: "2026-01-28" });
    expect(lastConfirmedContact(record)).toBe("2026-01-31");
  });
});
