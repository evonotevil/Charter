import { describe, expect, it, vi } from "vitest";
import type { FilingDraftRequest, FilingDraftState } from "../state/filingDrafts";
import { filingFixture } from "./filingFixture";

async function setup() {
  const { p, s } = await filingFixture();
  const [a, b] = s.openObligations.filter(o => o.rule.id === "hk.address-change");
  const annual = s.openObligations.find(o => o.rule.id === "hk.annual-return")!;
  const request: FilingDraftRequest = { session: s.filingSession, keys: [a.key], purpose: "handoff", channel: "email" };
  return { p, s, drafts: s.filingDrafts, a, b, annual, request };
}

function ready(state: FilingDraftState) {
  if (state.kind !== "ready") throw new Error(state.kind);
  return state.draft;
}

describe("申报联络草稿与会话隔离", () => {
  it("撤销仅返回冲突的完整键，旧会话返回 stale，不弹重复提示", async () => {
    const { drafts, request, s, a, b } = await setup();
    const draft = ready(drafts.open({ ...request, keys: [a.key, b.key] }));
    const result = await s.confirmFilingContact(draft);
    if (result.kind !== "recorded") throw new Error(result.kind);
    s.setObligationNote(b, "后续记录");
    const toast = vi.spyOn(s, "showToast");
    expect(result.undo()).toEqual({ kind: "conflict", keys: [b.key] });
    await s.load();
    expect(result.undo()).toEqual({ kind: "stale" });
    expect(toast).not.toHaveBeenCalled();
  });
  it("按完整事项集合、用途和渠道隔离，顺序或重复选择不影响恢复", async () => {
    const { drafts, request, a, b } = await setup();
    const group = { ...request, keys: [a.key, b.key] };
    const draft = ready(drafts.open(group));
    const edited = ready(drafts.save(draft, "  重写的正文\n"));
    expect(ready(drafts.open({ ...request, keys: [b.key, a.key, b.key] }))).toEqual(edited);
    for (const another of [request, { ...request, keys: [b.key] }, { ...group, channel: "message" as const }]) {
      expect(ready(drafts.open(another)).text).not.toEqual(edited.text);
    }
    const list = drafts.list(request.session);
    if (list.kind !== "listed") throw new Error(list.kind);
    expect(list.requests).toHaveLength(4);
    expect(JSON.stringify(list)).not.toContain("重写的正文");
    expect(drafts.open({ ...group, purpose: "followUp" })).toMatchObject({ kind: "blocked", reason: "purposeChanged" });
  });

  it("仅复制最后保存的原文，保留业务状态、跟进与偏好，复制失败仍可重试", async () => {
    const { drafts, request, p, s, annual } = await setup();
    const data = s.data;
    const prefs = structuredClone(p.prefs);
    const persist = vi.spyOn(s, "persist");
    const copy = vi.spyOn(p, "copyText").mockRejectedValueOnce(new Error("剪贴板不可用"));
    const initial = ready(drafts.open({ ...request, keys: [annual.key], purpose: "followUp" }));
    const empty = ready(drafts.save(initial, "   "));
    expect(await drafts.copy(empty)).toEqual({ kind: "emptyText" });
    expect(copy).not.toHaveBeenCalled();
    const edited = ready(drafts.save(empty, "  私密草稿\n"));
    expect(await drafts.copy(edited)).toEqual({ kind: "copyFailed" });
    expect(await drafts.copy(edited)).toEqual({ kind: "copied" });
    expect(p.clipboard).toBe("  私密草稿\n");
    expect(s.data).toBe(data);
    expect(s.waitingTooLong(annual)).toBe(true);
    expect(p.prefs).toEqual(prefs);
    expect(persist).not.toHaveBeenCalled();
    expect(ready(drafts.open(edited))).toEqual(edited);
  });

  it("批次混有失效事项、不同经办方或不同用途时不生成部分邮件", async () => {
    const { drafts, s, request, a, b, annual } = await setup();
    const batch = { ...request, keys: [a.key, b.key] };
    expect(drafts.open({ ...request, keys: [] })).toMatchObject({ kind: "blocked", reason: "empty" });
    expect(drafts.open({ ...request, keys: [a.key, "missing"] })).toMatchObject({ kind: "blocked", reason: "notOpen" });
    s.setObligationParty(b, "special");
    expect(drafts.open(batch)).toMatchObject({ kind: "blocked", reason: "mixed" });
    expect(drafts.open({ ...request, keys: [b.key, annual.key] })).toMatchObject({ kind: "blocked", reason: "mixed" });
    s.setObligationParty(b, "deleted");
    expect(drafts.open(batch)).toMatchObject({ kind: "blocked", reason: "unassigned" });
    expect(drafts.list(request.session)).toEqual({ kind: "listed", requests: [] });
    await s.flushWrites();
  });

  it("改期即使改变顺序也按键复核，保留原文，明确接受后才能继续复制", async () => {
    const { drafts, request, a, b, s, p } = await setup();
    const batch = { ...request, keys: [a.key, b.key] };
    const edited = ready(drafts.save(ready(drafts.open(batch)), "保留我的文字"));
    s.reschedule(b, "2026-02-02");
    const state = await drafts.copy(edited);
    if (state.kind !== "needsReview") throw new Error(state.kind);
    expect(state.changes).toEqual(["due"]);
    expect(state.draft.text).toBe("保留我的文字");
    expect(state.current.items[0]).toMatchObject({ key: b.key, due: "2026-02-02" });
    expect(p.clipboard).toBe("");
    const saved = drafts.save(state.draft, "我核对后的新版本");
    expect(saved.kind).toBe("needsReview");
    if (saved.kind !== "needsReview") throw new Error(saved.kind);
    const accepted = ready(drafts.save(saved.draft, saved.draft.text, saved.current));
    expect((await drafts.copy(accepted)).kind).toBe("copied");
    expect(p.clipboard).toBe("我核对后的新版本");
    await s.flushWrites();
  });

  it("主联系人优先，邮箱变化需复核，复核期间再变化时拒绝过期确认", async () => {
    const { drafts, request, s, p } = await setup();
    s.commit(d => {
      d.parties[0].email = "old@example.test";
      d.parties[0].contacts = [{ id: "p", name: "甲", email: "", role: "", phone: "" }];
    });
    const original = ready(drafts.open(request));
    expect(original.source.recipient).toMatchObject({ contactName: "甲", email: "" });
    expect(original.text).toContain("甲，您好");
    const email = (value: string) => s.commit(d => { d.parties[0].contacts![0].email = value; });
    email("a@example.test");
    const state = drafts.open(request);
    if (state.kind !== "needsReview") throw new Error(state.kind);
    expect(state.changes).toEqual(["recipient"]);
    email("b@example.test");
    const revised = drafts.save(original, "复核中补写的内容", state.current);
    expect(revised).toMatchObject({ kind: "needsReview", draft: { text: "复核中补写的内容" },
      current: { recipient: { email: "b@example.test" } } });
    if (revised.kind !== "needsReview") throw new Error(revised.kind);
    expect((await drafts.copy(revised.draft)).kind).toBe("needsReview");
    expect((await s.confirmFilingContact(revised.draft)).kind).toBe("needsReview");
    expect(s.data.records).toHaveLength(2);
    expect(p.clipboard).toBe("");
    await s.flushWrites();
  });

  it("已完成项不再允许复制，仍能找回原文和丢弃草稿", async () => {
    const { drafts, request, s, a } = await setup();
    const draft = ready(drafts.save(ready(drafts.open(request)), "办结前的正文"));
    s.complete(a, undefined, { toast: false });
    expect(await drafts.copy(draft)).toMatchObject({ kind: "blocked", reason: "notOpen", draft: { text: draft.text } });
    expect(await s.confirmFilingContact(draft)).toMatchObject({ kind: "blocked", reason: "notOpen" });
    expect(s.data.records.find(r => r.key === a.key)?.status).toBe("done");
    expect(drafts.discard(draft)).toEqual({ kind: "discarded" });
    expect(drafts.open(request)).toMatchObject({ kind: "blocked", draft: undefined });
    await s.flushWrites();
  });

  it("无关备注不影响催办，确认新联系后旧催办文字必须重新核对", async () => {
    const { drafts, request, s, annual } = await setup();
    const draft = ready(drafts.open({ ...request, keys: [annual.key], purpose: "followUp" }));
    s.setObligationNote(annual, "仅内部备注");
    expect(ready(drafts.open(draft))).toEqual(draft);
    s.confirmSent([annual]);
    expect(await drafts.copy(draft)).toMatchObject({ kind: "needsReview", changes: ["contacted"] });
    await s.flushWrites();
  });

  it("并发旧编辑、丢弃后再创建、修改返回快照均无法覆盖最新原文", async () => {
    const { drafts, request } = await setup();
    const first = ready(drafts.open(request));
    const second = ready(drafts.save(first, "新版"));
    first.source.recipient.contactName = "替换称呼";
    second.text = "外部修改";
    expect(drafts.save(first, "过时的编辑").kind).toBe("conflict");
    expect(drafts.discard(first).kind).toBe("conflict");
    expect((await drafts.copy(first)).kind).toBe("conflict");
    expect((await drafts.copy({ ...second, channel: "message" })).kind).toBe("conflict");
    expect(ready(drafts.open(request)).text).toBe("新版");
    expect(drafts.discard(second).kind).toBe("discarded");
    const fresh = ready(drafts.open(request));
    expect(fresh.revision).not.toBe(first.revision);
    expect(drafts.save(second, "重放编辑").kind).toBe("conflict");
  });

  it("相同目录重载、跨目录切换和加载异常时，不能从旧会话读取或复制正文", async () => {
    const { drafts, s, p, request } = await setup();
    const original = ready(drafts.save(ready(drafts.open(request)), "不应出现在别的档案"));
    s.loadFailed = true;
    expect(drafts.open(request)).toEqual({ kind: "unavailable" });
    expect(await drafts.copy(original)).toEqual({ kind: "unavailable" });
    await s.load();
    expect(drafts.list(s.filingSession)).toMatchObject({ kind: "listed", requests: [{ edited: true, session: s.filingSession }] });
    expect(drafts.open(request)).toEqual({ kind: "sessionMismatch" });
    const again = ready(drafts.open({ ...request, session: s.filingSession }));
    expect(again.text).toBe(original.text);
    expect(again.revision).not.toBe(original.revision);
    await p.copyTree("/A", "/B");
    await s.changeDataRoot("/B");
    expect(drafts.list(again.session)).toEqual({ kind: "sessionMismatch" });
    expect(drafts.list(s.filingSession)).toEqual({ kind: "listed", requests: [] });
    expect(drafts.save(again, "延迟触发的修改")).toEqual({ kind: "sessionMismatch" });
    expect(await drafts.copy(original)).toEqual({ kind: "sessionMismatch" });
    expect(await s.confirmFilingContact(again)).toEqual({ kind: "sessionMismatch" });
    expect(p.clipboard).toBe("");
  });

  it("系统复制完成前修改了正文，结果标明剪贴板里是之前的版本", async () => {
    const { p, drafts, request } = await setup();
    const draft = ready(drafts.open(request));
    const copying = drafts.copy(draft);
    const newer = ready(drafts.save(draft, "新的正文"));
    expect(await copying).toEqual({ kind: "copiedPrevious" });
    expect(p.clipboard).toBe(draft.text);
    expect(ready(drafts.open(request))).toEqual(newer);
  });
});

describe("明确确认申报联络", () => {
  it("按当期事项提交一批，不重复记录、不写正文、不办结，撤销只影响这一批", async () => {
    const { p, s, drafts, request, a, b, annual } = await setup();
    const draft = ready(drafts.save(ready(drafts.open({ ...request, keys: [b.key, a.key, b.key] })), "机密原文"));
    const before = s.data.records;
    const first = s.confirmFilingContact(draft);
    const repeated = s.confirmFilingContact(draft);
    expect(await repeated).toMatchObject({ kind: "blocked", reason: "purposeChanged" });
    const result = await first;
    if (result.kind !== "recorded") throw new Error(result.kind);
    const saved = await p.readText("/A/data/obligations.json");
    expect(saved).not.toContain("机密原文");
    expect(JSON.parse(saved)).toHaveLength(before.length + 2);
    for (const key of draft.keys) {
      const record = s.openObligations.find(o => o.key === key)?.record;
      expect(record).toMatchObject({ status: "handedOff", partyID: "default", handedOffOn: s.today });
      expect(record?.log).toEqual([expect.objectContaining({ action: "sent", channel: "邮件", partyID: "default" })]);
    }
    expect(s.openObligations.find(o => o.key === annual.key)?.record).toBe(annual.record);
    expect(result.undo()).toEqual({ kind: "undone" });
    await s.flushWrites();
    expect(s.data.records).toEqual(before);
  });

  it("催办确认把跟进顺延，同日再次使用原版本会触发复核", async () => {
    const { s, drafts, request, annual } = await setup();
    const draft = ready(drafts.open({ ...request, keys: [annual.key], purpose: "followUp", channel: "message" }));
    expect((await s.confirmFilingContact(draft)).kind).toBe("recorded");
    const current = s.openObligations.find(o => o.key === annual.key)!;
    expect(current.record?.log?.at(-1)).toMatchObject({ action: "sent", channel: "消息" });
    expect(s.filingFollowUp(current)?.due).toBe("2026-02-04");
    const review = drafts.open(draft);
    if (review.kind !== "needsReview") throw new Error(review.kind);
    const next = ready(drafts.save(review.draft, "再次联系", review.current));
    expect((await s.confirmFilingContact(next)).kind).toBe("recorded");
    expect(await s.confirmFilingContact(next)).toMatchObject({ kind: "needsReview", changes: ["contacted"] });
  });

  it("组内经办方变动时整批停止，无部分写入", async () => {
    const { drafts, request, s, a, b } = await setup();
    const draft = ready(drafts.open({ ...request, keys: [a.key, b.key] }));
    s.setObligationParty(a, "annual");
    const before = s.data.records;
    expect(await s.confirmFilingContact(draft)).toMatchObject({ kind: "blocked", reason: "mixed" });
    expect(s.data.records).toBe(before);
    await s.flushWrites();
  });

  it("保存失败明确返回，重试保存不重复追加日志", async () => {
    const { s, p, drafts, request, a } = await setup();
    const draft = ready(drafts.open(request));
    vi.spyOn(s.folder, "save").mockRejectedValueOnce(new Error("磁盘不足"));
    expect((await s.confirmFilingContact(draft)).kind).toBe("saveFailed");
    expect(s.unsaved.has("records")).toBe(true);
    expect((await s.confirmFilingContact(draft)).kind).toBe("blocked");
    await s.retrySave();
    expect(s.unsaved.has("records")).toBe(false);
    const saved = JSON.parse(await p.readText("/A/data/obligations.json"));
    expect(saved.find((row: {key: string}) => row.key === a.key).log).toHaveLength(1);
  });
});
