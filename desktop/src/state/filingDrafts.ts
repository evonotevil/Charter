// 仅本次打开档案期间有效。不使用档案集合、持久偏好或历史日志保存正文。
import { groupFilingContacts, type FilingContactGroup } from "../domain/filingContacts";
import { lastConfirmedContact } from "../domain/filingFollowUp";
import { handoffText, messageText } from "../domain/filingText";
import { uuid } from "../domain/models";
import { platform } from "../platform/platform";
import type { Store } from "./store";

export interface FilingDraftRequest {
  session: string;
  keys: readonly string[];
  purpose: FilingContactGroup["purpose"];
  channel: "email" | "message";
}

function sourceOf({ party, obligations, purpose }: FilingContactGroup, channel: FilingDraftRequest["channel"]) {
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
  const generatedText = channel === "email" ? handoffText(recipient, obligations, follow) : messageText(obligations, follow);
  return { recipient, items, generatedText };
}

export type FilingDraftSource = ReturnType<typeof sourceOf>;
export interface FilingDraftHandle extends FilingDraftRequest {
  revision: string;
}
export interface FilingDraft extends FilingDraftHandle {
  source: FilingDraftSource;
  text: string;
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

type Context = Pick<Store, "filingSession" | "isLoading" | "loadFailed" | "openObligations" | "responsibleParty">;
const identity = (r: FilingDraftRequest) => JSON.stringify([r.channel, r.purpose, [...new Set(r.keys)].sort()]);

/** 界面拿到的是独立快照。并发编辑时，旧窗口的保存、复制或删除不能覆盖新版草稿。 */
export class FilingDrafts {
  private readonly entries = new Map<string, FilingDraft>();
  constructor(private readonly context: () => Context) {}

  private check(session: string): Unavailable | undefined {
    const s = this.context();
    if (session !== s.filingSession) return { kind: "sessionMismatch" };
    if (s.isLoading || s.loadFailed) return { kind: "unavailable" };
  }

  /** Store 更新会话后立即释放旧正文。 */
  dropPreviousSessions() {
    for (const [id, draft] of this.entries) if (draft.session !== this.context().filingSession) this.entries.delete(id);
  }

  /** 继续工作入口仅返回索引，打开时重新校验当前档案。 */
  list(session: string) {
    const error = this.check(session);
    if (error) return error;
    const requests = [...this.entries.values()].map(({ keys, purpose, channel }) => ({ session, keys: [...keys], purpose, channel }));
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
    const current = sourceOf(groups[0], request.channel);
    if (saved) {
      const changes = changesSince(saved.source, current);
      const draft = structuredClone(saved);
      return changes.length ? { kind: "needsReview", draft, current, changes } : { kind: "ready", draft };
    }
    const draft: FilingDraft = {
      session: request.session, channel: request.channel, purpose: request.purpose,
      keys: groups[0].obligations.map(o => o.key), revision: uuid(), source: current, text: current.generatedText,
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
    entry.text = text;
    entry.revision = uuid();
    return this.open(entry);
  }

  discard(handle: FilingDraftHandle) {
    const found = this.resolve(handle);
    if (found.kind !== "found") return found;
    this.entries.delete(identity(found.entry));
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
