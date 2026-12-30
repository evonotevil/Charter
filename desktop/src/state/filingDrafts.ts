// 旧会话句柄始终失效。本机已编辑草稿可在重载后按新会话重新核对。
import { groupFilingContacts, type FilingContactGroup } from "../domain/filingContacts";
import { lastConfirmedContact } from "../domain/filingFollowUp";
import { filingDraftText } from "../domain/filingDraftText";
import { draftStorageKey, expiredDrafts, readDrafts, type DraftStorageStatus, type StoredDraft } from "./draftStorage";
import { uuid } from "../domain/models";
import { platform } from "../platform/platform";
import type { Store } from "./store";

export interface FilingDraftRequest {
  session: string;
  keys: readonly string[];
  purpose: FilingContactGroup["purpose"];
  channel: "email" | "message";
}

function sourceOf(s: Store, { party, obligations, purpose }: FilingContactGroup, channel: FilingDraftRequest["channel"]) {
  // contacts 第一位为主联系人。旧档案沿用单一联系人字段，不能把两人的联系方式拼在一起。
  const primary = party.contacts?.[0];
  const recipient = {
    partyID: party.id, partyName: party.name, contactID: primary?.id,
    contactName: primary ? primary.name : party.contactName,
    email: primary ? primary.email : party.email,
    phone: primary ? primary.phone : party.phone,
  };
  const items = obligations.map(o => ({
    key: o.key, company: o.company.name, rule: o.rule.name, due: o.due,
    contactedOn: lastConfirmedContact(o.record),
    confirmations: o.record?.log?.filter(e => e.action === "sent").length ?? 0,
  }));
  const follow = purpose === "followUp";
  const generatedText = filingDraftText(s, recipient, obligations, follow, channel);
  return { recipient, items, generatedText };
}

export type FilingDraftSource = ReturnType<typeof sourceOf>;
export interface FilingDraftHandle extends FilingDraftRequest {
  revision: string;
}
export interface FilingDraft extends FilingDraftHandle {
  source: FilingDraftSource;
  text: string;
  edited: boolean;
  updatedAt?: number;
}

type Unavailable = { kind: "sessionMismatch" } | { kind: "unavailable" };
type DraftChange = "recipient" | "due" | "details" | "contacted" | "template";
type BlockedReason = "empty" | "unassigned" | "notOpen" | "mixed" | "purposeChanged";
export type FilingDraftState =
  | Unavailable
  | { kind: "conflict" }
  | { kind: "blocked"; reason: BlockedReason; draft?: FilingDraft }
  | { kind: "needsReview"; draft: FilingDraft; current: FilingDraftSource; changes: DraftChange[] }
  | { kind: "ready"; draft: FilingDraft };

function changesSince(before: FilingDraftSource, current: FilingDraftSource): DraftChange[] {
  const changes = new Set<DraftChange>();
  const a = before.recipient, b = current.recipient;
  if (a.partyID !== b.partyID || a.partyName !== b.partyName || a.contactID !== b.contactID ||
    a.contactName !== b.contactName || a.email !== b.email || a.phone !== b.phone) changes.add("recipient");
  // 改期会改变邮件中事项的顺序，始终按完整键核对。
  const old = new Map(before.items.map(item => [item.key, item]));
  if (old.size !== current.items.length) changes.add("details");
  for (const item of current.items) {
    const prev = old.get(item.key);
    if (!prev) { changes.add("details"); continue; }
    if (prev.due !== item.due) changes.add("due");
    if (prev.company !== item.company || prev.rule !== item.rule) changes.add("details");
    if (prev.contactedOn !== item.contactedOn || prev.confirmations !== item.confirmations) changes.add("contacted");
  }
  if (before.generatedText !== current.generatedText && !changes.size) changes.add("template");
  return [...changes];
}

const identity = (r: Pick<FilingDraftRequest, "channel" | "purpose" | "keys">) =>
  JSON.stringify([r.channel, r.purpose, [...new Set(r.keys)].sort()]);

/** 界面拿到的是独立快照。并发编辑时，旧窗口的保存、复制或删除不能覆盖新版草稿。 */
export class FilingDrafts {
  private readonly entries = new Map<string, FilingDraft>();
  private storageKey?: string;
  private folder?: Store["folder"];
  private storage: DraftStorageStatus = "memoryOnly";
  private writes = Promise.resolve();
  constructor(private readonly context: () => Store) {}

  private check(session: string): Unavailable | undefined {
    const s = this.context();
    if (session !== s.filingSession) return { kind: "sessionMismatch" };
    if (s.isLoading || s.loadFailed) return { kind: "unavailable" };
  }

  /** 工作区材料替换或清空后，不得重新载入替换前的本机草稿。 */
  reset(replaced: boolean) {
    if (replaced) {
      this.entries.clear();
      this.persist(true);
      return;
    }
    for (const [id, d] of this.entries) {
      if (!d.edited) this.entries.delete(id);
      else { d.session = this.context().filingSession; d.revision = uuid(); }
    }
  }

  /** 保留同一档案中未及落盘的编辑。读取异常时拒绝用新列表覆盖旧密文。 */
  async reload(session: string, replaced: boolean) {
    const s = this.context();
    const key = await draftStorageKey(s.folder);
    await this.writes;
    if (session !== s.filingSession) return;
    const reuse = !replaced && key === this.storageKey && (key !== undefined || this.folder === s.folder) &&
      (this.storage !== "readFailed" || [...this.entries.values()].some(d => d.edited));
    this.folder = s.folder;
    if (!reuse) {
      // 替换档案时若密文文件被占用，下次启动要继续清理，不能把旧正文载入新档案。
      if (key) {
        try { replaced ||= platform().prefGet(key + "-clear") === "1"; }
        catch { this.storageKey = undefined; this.storage = "readFailed"; this.entries.clear(); return; }
      }
      const result = replaced ? { status: "memoryOnly" as const, drafts: [] } : await readDrafts(key);
      if (session !== s.filingSession) return;
      this.storageKey = key;
      this.storage = result.status;
      this.entries.clear();
      if (replaced) {
        this.persist(true);
        await this.writes;
        return;
      }
      for (const d of result.drafts) this.entries.set(identity(d), { ...d, session, revision: uuid() });
    } else this.reset(false);
    this.prune();
  }

  prune() {
    if (!this.entries.size) return;
    const s = this.context();
    const expired = expiredDrafts(s.data.records, s.today);
    const before = this.entries.size;
    for (const [id, draft] of this.entries) if (expired(draft)) this.entries.delete(id);
    if (before !== this.entries.size) this.persist();
  }

  private persist(clear = false) {
    const key = this.storageKey, p = platform();
    if (!key || !p.secretSet || !p.secretGet || (!clear && this.storage === "readFailed")) return;
    const drafts: StoredDraft[] = [...this.entries.values()].filter(d => d.edited)
      .map(({ session, revision, ...stored }) => stored);
    const raw = drafts.length ? JSON.stringify({ version: 1, drafts }) : null;
    if (clear) {
      // 本机偏好只记录待清理标记，不含正文、公司、联系人或目录。
      try { p.prefSet(key + "-clear", "1"); } catch { /* 仍应尝试移除旧密文 */ }
    }
    this.storage = "saving";
    const job = this.writes.then(async () => {
      if (job !== this.writes && key === this.storageKey) return;
      try {
        await p.secretSet!(key, raw);
        if (job === this.writes && p.prefGet(key + "-clear") === "1") {
          p.prefSet(key + "-clear", null);
          if (p.prefGet(key + "-clear") !== null) throw new Error("本机清理标记未能移除");
        }
        if (job === this.writes && key === this.storageKey) this.storage = "saved";
      } catch {
        if (job === this.writes && key === this.storageKey) this.storage = "saveFailed";
      }
    });
    this.writes = job;
  }

  /** 保存正文后等待本机写盘。只返回状态，不把正文或联系人传进提示和日志。 */
  async flush(session: string, retry = false) {
    const error = this.check(session);
    if (error) return error;
    if (retry && this.storage === "saveFailed") this.persist();
    await this.writes;
    return this.check(session) ?? { kind: this.storage };
  }

  /** 继续工作入口仅返回索引，打开时重新校验当前档案。 */
  list(session: string) {
    const error = this.check(session);
    if (error) return error;
    const requests = [...this.entries.values()].map(({ keys, purpose, channel, revision, edited, updatedAt }) =>
      ({ session, keys: [...keys], purpose, channel, revision, edited, updatedAt }));
    return { kind: "listed" as const, requests };
  }

  open(request: FilingDraftRequest): FilingDraftState {
    const error = this.check(request.session);
    if (error) return error;
    const id = identity(request);
    const saved = this.entries.get(id);
    const { groups, excluded } = groupFilingContacts(this.context(), request.keys);
    const block = (reason: BlockedReason): FilingDraftState => ({ kind: "blocked", reason, draft: structuredClone(saved) });
    if (excluded.length) return block(excluded[0].reason);
    if (!groups.length) return block("empty");
    if (groups.length !== 1) return block("mixed");
    if (groups[0].purpose !== request.purpose) return block("purposeChanged");
    const current = sourceOf(this.context(), groups[0], request.channel);
    if (saved) {
      const changes = changesSince(saved.source, current);
      const draft = structuredClone(saved);
      return changes.length ? { kind: "needsReview", draft, current, changes } : { kind: "ready", draft };
    }
    const draft: FilingDraft = {
      session: request.session, channel: request.channel, purpose: request.purpose,
      keys: groups[0].obligations.map(o => o.key), revision: uuid(), source: current, text: current.generatedText, edited: false,
    };
    this.entries.set(id, draft);
    return { kind: "ready", draft: structuredClone(draft) };
  }

  private resolve(handle: FilingDraftHandle) {
    const error = this.check(handle.session);
    if (error) return error;
    const entry = this.entries.get(identity(handle));
    return entry && entry.revision === handle.revision ? { kind: "found" as const, entry } : { kind: "conflict" as const };
  }

  /** 涉及业务写入和剪贴板之前，必须用已保存的版本和实时来源核对。 */
  validate(handle: FilingDraftHandle): FilingDraftState {
    const found = this.resolve(handle);
    return found.kind === "found" ? this.open(found.entry) : found;
  }

  /** 普通编辑只更新正文。用户核对后传回所见来源，核对期间再次变更则继续等待复核。 */
  save(handle: FilingDraftHandle, text: string, reviewed?: FilingDraftSource): FilingDraftState {
    const found = this.resolve(handle);
    if (found.kind !== "found") return found;
    const { entry } = found;
    // 保存这段文字所依据的版本。open 会与最新来源比较，不能把核对中途的变化当作已接受。
    if (reviewed) entry.source = structuredClone(reviewed);
    if (entry.text !== text) {
      entry.edited = true;
      entry.updatedAt = Date.now();
    }
    entry.text = text;
    entry.revision = uuid();
    if (entry.edited) this.persist();
    return this.open(entry);
  }

  discard(handle: FilingDraftHandle) {
    const found = this.resolve(handle);
    if (found.kind !== "found") return found;
    this.entries.delete(identity(found.entry));
    if (found.entry.edited) this.persist();
    return { kind: "discarded" as const };
  }

  async copy(handle: FilingDraftHandle) {
    const state = this.validate(handle);
    if (state.kind !== "ready") return state;
    if (!state.draft.text.trim()) return { kind: "emptyText" as const };
    try { await platform().copyText(state.draft.text); }
    catch { return { kind: "copyFailed" as const }; }
    // 系统剪贴板写入已生效，等待期间若切换档案或修改草稿，只能说明复制了之前的版本。
    if (this.validate(state.draft).kind !== "ready") return { kind: "copiedPrevious" as const };
    return { kind: "copied" as const };
  }
}
