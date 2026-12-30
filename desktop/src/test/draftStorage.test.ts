import { describe, expect, it, vi } from "vitest";
import { addDays } from "../domain/day";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import type { FilingDraftRequest, FilingDraftState } from "../state/filingDrafts";
import { Store } from "../state/store";
import { filingFixture } from "./filingFixture";

const a = "hk.address-change|c1|2026-02-09|a";
const b = "hk.address-change|c1|2026-02-09|b";
const body = "本机独有的草稿正文";

async function restart(today = "2026-02-01", root = "/A") {
  const s = new Store(root);
  s.today = today;
  await s.load();
  expect(s.loadFailed).toBe(false);
  return s;
}

// 每次重启都创建新 Store，只有平台文件和模拟系统安全存储被保留。
async function setup() {
  const { p } = await filingFixture();
  const secrets = new Map<string, string>();
  const secretGet = vi.fn(async (key: string) => secrets.get(key) ?? null);
  const secretSet = vi.fn(async (key: string, value: string | null) => {
    if (value === null) secrets.delete(key);
    else secrets.set(key, value);
  });
  Object.assign(p, { secretGet, secretSet });
  return { p, s: await restart(), secrets, secretGet, secretSet };
}

const request = (s: Store, keys = [a]): FilingDraftRequest =>
  ({ session: s.filingSession, channel: "email", purpose: "handoff", keys });
const obligation = (s: Store, key: string) => s.openObligations.find(o => o.key === key)!;
const flush = (s: Store, retry = false) => s.filingDrafts.flush(s.filingSession, retry);

function ready(state: FilingDraftState) {
  if (state.kind !== "ready") throw new Error(state.kind);
  return state.draft;
}

function edit(s: Store, keys = [a]) {
  const draft = ready(s.filingDrafts.open(request(s, keys)));
  return ready(s.filingDrafts.save(draft, body));
}

function list(s: Store) {
  const result = s.filingDrafts.list(s.filingSession);
  if (result.kind !== "listed") throw new Error(result.kind);
  return result.requests;
}

describe("申报草稿本机存储", () => {
  it("旧版单件跟进邮件已手工编辑时，升级后保留原文并要求复核新模板", async () => {
    const { s, p, secrets } = await setup();
    const annual = s.openObligations.find(o => o.rule.id === "hk.annual-return")!;
    const follow = ready(s.filingDrafts.open({ ...request(s, [annual.key]), purpose: "followUp" }));
    ready(s.filingDrafts.save(follow, body));
    expect((await flush(s)).kind).toBe("saved");
    const [[key, raw]] = secrets;
    const legacy = JSON.parse(raw);
    legacy.drafts[0].source.generatedText = "麻烦确认所需材料和时间安排，谢谢。";
    secrets.set(key, JSON.stringify(legacy));
    const next = await restart();
    const [entry] = list(next);
    expect(await next.filingDrafts.copy(entry)).toMatchObject({
      kind: "needsReview", changes: ["template"], draft: { text: body },
      current: { generatedText: expect.stringContaining("进展如何") },
    });
    expect(p.clipboard).toBe("");
  });

  it("替换时旧密文暂时无法删除，下一次打开仍不能恢复旧正文", async () => {
    const { s, secretSet, secrets } = await setup();
    edit(s);
    await flush(s);
    secretSet.mockRejectedValueOnce(new Error("文件被占用"));
    await s.load(true);
    expect(await flush(s)).toEqual({ kind: "saveFailed" });
    expect(secrets.size).toBe(1);
    const next = await restart();
    expect(list(next)).toEqual([]);
    expect(secrets.size).toBe(0);
  });

  it("整包恢复中断后重载保留错误提示，不沿用替换前的编辑", async () => {
    const { s, p } = await setup();
    await p.writeText(s.fileURL(s.data.documents[0]), "已归档");
    await exportBackup(s, "/out/archive.zip");
    const backup = await readBackup("/out/archive.zip");
    edit(s);
    await flush(s);
    const write = p.writeText.bind(p);
    vi.spyOn(p, "writeText").mockImplementation(async (path, value) => {
      if (path === s.folder.url("documents")) throw new Error("模拟磁盘中断");
      return write(path, value);
    });
    await restoreBackup(s, backup);
    expect(s.errorMessage).toContain("模拟磁盘中断");
    expect(s.loadFailed).toBe(false);
    expect(list(s)).toEqual([]);
  });
  it("重启只恢复编辑过的草稿，索引、档案、偏好与档案副本均不携带正文", async () => {
    const { p, s, secrets } = await setup();
    ready(s.filingDrafts.open(request(s, [b])));
    const edited = edit(s);
    expect(await flush(s)).toEqual({ kind: "saved" });
    expect(secrets.size).toBe(1);
    const next = await restart();
    const requests = list(next);
    expect(requests).toMatchObject([{ session: next.filingSession, keys: [a], edited: true }]);
    expect(requests[0].revision).not.toBe(edited.revision);
    expect(ready(next.filingDrafts.open(requests[0])).text).toBe(body);
    expect(next.filingDrafts.save(edited, "过时的修改")).toEqual({ kind: "sessionMismatch" });
    expect(JSON.stringify([requests, next.data, [...p.prefs]])).not.toContain(body);
    for (const file of p.files.values()) expect(new TextDecoder().decode(file.data)).not.toContain(body);
    await p.copyTree("/A", "/B");
    expect(list(await restart(s.today, "/B"))).toEqual([]);
  });

  it("重启后按实时收件人与改期结果复核，保留原文并阻止直接复制", async () => {
    const { p, s } = await setup();
    edit(s);
    await flush(s);
    s.setObligationParty(obligation(s, a), "special");
    s.reschedule(obligation(s, a), "2026-02-15");
    await s.flushWrites();
    const next = await restart();
    const state = await next.filingDrafts.copy(list(next)[0]);
    expect(state).toMatchObject({
      kind: "needsReview", changes: expect.arrayContaining(["recipient", "due"]), draft: { text: body },
      current: { recipient: { partyID: "special" }, items: [{ key: a, due: "2026-02-15" }] },
    });
    expect(p.clipboard).toBe("");
  });

  it("整封合写草稿在最后一件办结满 90 天才从本机移除", async () => {
    const { s, secrets } = await setup();
    edit(s, [a, b]);
    await flush(s);
    s.complete(obligation(s, a), undefined, { toast: false });
    await s.flushWrites();
    const later = await restart(addDays(s.today, 91));
    expect(list(later)).toHaveLength(1);
    later.complete(obligation(later, b), undefined, { toast: false });
    await later.flushWrites();
    const retained = await restart(addDays(later.today, 89));
    expect(retained.filingDrafts.open(request(retained, [a, b]))).toMatchObject({
      kind: "blocked", reason: "notOpen", draft: { text: body },
    });
    const expired = await restart(addDays(later.today, 90));
    expect(list(expired)).toEqual([]);
    await flush(expired);
    expect(secrets.size).toBe(0);
  });

  it("安全存储暂时无法读取时不覆盖原内容，恢复后仍能读回", async () => {
    const { s, secretGet, secretSet, secrets } = await setup();
    edit(s);
    await flush(s);
    const before = new Map(secrets);
    secretGet.mockRejectedValueOnce(new Error("安全存储不可用"));
    secretSet.mockClear();
    const locked = await restart();
    expect(await flush(locked)).toEqual({ kind: "readFailed" });
    edit(locked, [b]);
    expect(await flush(locked, true)).toEqual({ kind: "readFailed" });
    expect(secretSet).not.toHaveBeenCalled();
    expect(secrets).toEqual(before);
    const next = await restart();
    expect(ready(next.filingDrafts.open(list(next)[0])).text).toBe(body);
  });

  it("损坏的草稿不能当成空白列表覆盖", async () => {
    const { s, secrets, secretSet } = await setup();
    edit(s);
    await flush(s);
    const [key] = secrets.keys();
    const broken = JSON.stringify({ version: 1, drafts: [{ edited: true, text: body }] });
    secrets.set(key, broken);
    secretSet.mockClear();
    const next = await restart();
    expect(list(next)).toEqual([]);
    edit(next);
    expect(await flush(next, true)).toEqual({ kind: "readFailed" });
    expect(secretSet).not.toHaveBeenCalled();
    expect(secrets.get(key)).toBe(broken);
  });

  it("平台不提供安全存储时明确返回仅内存，不能回退到普通文件或偏好", async () => {
    const { s, p } = await filingFixture();
    edit(s);
    expect(await flush(s, true)).toEqual({ kind: "memoryOnly" });
    expect(ready(s.filingDrafts.open(request(s))).text).toBe(body);
    expect(JSON.stringify([...p.prefs])).not.toContain(body);
    for (const file of p.files.values()) expect(new TextDecoder().decode(file.data)).not.toContain(body);
    expect(list(await restart())).toEqual([]);
  });

  it("保存失败保留编辑，主动重试成功后可以重启、丢弃并永久移除", async () => {
    const { s, secretSet, secrets } = await setup();
    secretSet.mockRejectedValueOnce(new Error("写入失败"));
    const edited = edit(s);
    expect(await flush(s)).toEqual({ kind: "saveFailed" });
    expect(ready(s.filingDrafts.validate(edited)).text).toBe(body);
    expect(secrets.size).toBe(0);
    expect(await flush(s, true)).toEqual({ kind: "saved" });
    const next = await restart();
    expect(next.filingDrafts.discard(list(next)[0])).toEqual({ kind: "discarded" });
    expect(await flush(next)).toEqual({ kind: "saved" });
    expect(list(await restart())).toEqual([]);
  });

  it("外部同步真实触发重载，写入失败的最新编辑优先于旧存档，并重新核对联系人", async () => {
    const { p, s, secretSet } = await setup();
    const first = edit(s);
    await flush(s);
    secretSet.mockRejectedValueOnce(new Error("空间不足"));
    const latest = ready(s.filingDrafts.save(first, "尚未写盘的新版本"));
    expect(await flush(s)).toEqual({ kind: "saveFailed" });
    const parties = s.data.parties.map(party => party.id === "default" ? { ...party, email: "new@example.test" } : party);
    await p.writeText("/A/data/parties.json", JSON.stringify(parties));
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 1, 1, 12));
      await s.reloadIfChangedElsewhere();
    } finally { vi.useRealTimers(); }
    expect(s.filingSession).not.toBe(latest.session);
    expect(s.filingDrafts.validate(latest)).toEqual({ kind: "sessionMismatch" });
    expect(s.filingDrafts.open(list(s)[0])).toMatchObject({
      kind: "needsReview", changes: ["recipient"], draft: { text: latest.text },
      current: { recipient: { email: "new@example.test" } },
    });
    expect(await flush(s, true)).toEqual({ kind: "saved" });
    const next = await restart();
    expect(next.filingDrafts.open(list(next)[0])).toMatchObject({ kind: "needsReview", draft: { text: latest.text } });
  });

  it("显式替换同目录档案会清除旧草稿，重启不会重新出现", async () => {
    const { s } = await setup();
    const old = edit(s);
    await flush(s);
    await s.load(true);
    expect(s.filingDrafts.validate(old)).toEqual({ kind: "sessionMismatch" });
    expect(list(s)).toEqual([]);
    await flush(s);
    expect(list(await restart())).toEqual([]);
  });
});
