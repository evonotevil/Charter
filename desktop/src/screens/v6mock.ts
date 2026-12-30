// 模拟业务层：只供 v6/frontend 单独开发，形状与 v6/backend@bc6512a 一致，规则从简。联调后整份删除，不要在这里补业务逻辑。
import * as D from "../domain/day";
import { obligationDone, obligationStatus, type Obligation } from "../domain/engine";
import { contactsOf, documentLabel, isActiveOn, isHandedOff, uuid } from "../domain/models";
import { defaultTemplate, renderMail } from "../domain/mailTemplate";
import { matchesSearch, searchForms } from "../domain/search";
import { platform } from "../platform/platform";
import { ungrouped, type Store } from "../state/store";
import type { Channel, ContactGroup, CopyResult, Draft, DraftBox, DraftChange, DraftEntry, DraftHandle, DraftRequest, DraftSource, DraftState, FileRow, FilingRow, FollowUp, Grouped, Ports, Purpose, ScopeError, SearchHit, SearchKind, UndoResult, WorkQueue } from "./v6ports";

const identity = (r: DraftRequest) => JSON.stringify([r.channel, r.purpose, [...new Set(r.keys)].sort()]);

export function mockPorts(store: Store): Ports {
  let root = store.folder.root, session = uuid();
  const entries = new Map<string, Draft>();
  const now = () => { if (root !== store.folder.root) { root = store.folder.root; session = uuid(); entries.clear(); } return session; };
  const group = (keys: readonly string[]): Grouped => {
    const out: Grouped = { groups: [], excluded: [] };
    for (const key of new Set(keys)) {
      const o = store.openObligations.find((x) => x.key === key);
      if (!o || obligationDone(o)) { out.excluded.push({ key, reason: "notOpen" }); continue; }
      const party = store.responsibleParty(o);
      if (!party) { out.excluded.push({ key, reason: "unassigned" }); continue; }
      const purpose: Purpose = isHandedOff(obligationStatus(o)) ? "followUp" : "handoff";
      const g = out.groups.find((x) => x.party.id === party.id && x.purpose === purpose);
      if (g) g.obligations.push(o); else out.groups.push({ party, obligations: [o], purpose });
    }
    for (const g of out.groups) g.obligations.sort((a, b) => a.due.localeCompare(b.due) || a.key.localeCompare(b.key));
    return out;
  };
  const sourceOf = (g: ContactGroup, channel: Channel): DraftSource => {
    const c = contactsOf(g.party)[0], one = g.obligations[0], s = store.data.settings;
    const follow = g.purpose === "followUp", many = g.obligations.length > 1;
    const lines = g.obligations.map((o, i) => `${i + 1}. ${o.company.name}：${o.rule.name}，${D.long(o.due)}截止`).join("\n");
    const hello = c?.name ? `${c.name}，您好：` : "您好：";
    const text = channel === "message"
      ? `${follow ? "想跟进以下事项的进展：" : "麻烦协助办理以下事项，办妥后把回执发我："}\n${lines}`
      : !many && !follow ? renderMail(defaultTemplate(s), { 联系人: hello, 公司名: one.company.name, 申报事项: one.rule.name, 截止日: D.long(one.due),
          剩余天数: String(Math.max(0, D.daysBetween(store.today, one.due))), 中介名称: g.party.name, 缺件清单: "", 法域: store.jurisdictionName(one.company.jurisdiction), 我的署名: s.mailSignature ?? "" })
      : [`主题：${follow ? "跟进：" : ""}${many ? `${g.obligations.length} 件申报（最早 ${D.short(one.due)}截止）` : `${one.company.name} ${one.rule.name}`}`, "", hello, "",
          follow ? "想跟进以下事项，请问目前进展如何？" : `麻烦协助办理以下 ${g.obligations.length} 件事项：`, lines, "", "办妥后请把回执发给我，谢谢。", ...(s.mailSignature ? ["", s.mailSignature] : [])].join("\n");
    return {
      recipient: { partyID: g.party.id, partyName: g.party.name, contactID: c?.id, contactName: c?.name ?? "", email: c?.email ?? "", phone: c?.phone ?? "" },
      items: g.obligations.map((o) => ({ key: o.key, company: o.company.name, rule: o.rule.name, due: o.due, contactedOn: o.record?.handedOffOn, confirmations: o.record?.log?.filter((e) => e.action === "sent").length ?? 0 })),
      generatedText: text,
    };
  };
  const check = (s: string): DraftState | undefined => s !== now() ? { kind: "sessionMismatch" } : store.isLoading || store.loadFailed ? { kind: "unavailable" } : undefined;
  const open = (r: DraftRequest): DraftState => {
    const bad = check(r.session); if (bad) return bad;
    const saved = entries.get(identity(r)), g = group(r.keys);
    if (g.excluded.length) return { kind: "blocked", reason: g.excluded[0].reason, draft: saved && structuredClone(saved) };
    if (g.groups.length !== 1) return { kind: "blocked", reason: g.groups.length ? "mixed" : "empty", draft: saved && structuredClone(saved) };
    if (g.groups[0].purpose !== r.purpose) return { kind: "blocked", reason: "purposeChanged", draft: saved && structuredClone(saved) };
    const current = sourceOf(g.groups[0], r.channel);
    if (!saved) {
      const d: Draft = { ...r, keys: g.groups[0].obligations.map((o) => o.key), revision: uuid(), source: current, text: current.generatedText, edited: false };
      entries.set(identity(r), d); return { kind: "ready", draft: structuredClone(d) };
    }
    const changes: DraftChange[] = [], a = saved.source;
    if (JSON.stringify(a.recipient) !== JSON.stringify(current.recipient)) changes.push("recipient");
    if (a.items.some((x) => current.items.find((y) => y.key === x.key)?.due !== x.due)) changes.push("due");
    if (a.items.some((x) => { const y = current.items.find((z) => z.key === x.key); return y?.confirmations !== x.confirmations || y?.contactedOn !== x.contactedOn; })) changes.push("contacted");
    if (!changes.length && a.generatedText !== current.generatedText) changes.push("template");
    const draft = structuredClone(saved);
    return changes.length ? { kind: "needsReview", draft, current, changes } : { kind: "ready", draft };
  };
  const found = (h: DraftHandle) => { const e = entries.get(identity(h)); return e && e.revision === h.revision ? e : undefined; };
  const drafts: DraftBox = {
    open,
    save(h, text, reviewed) {
      const bad = check(h.session); if (bad) return bad;
      const e = found(h); if (!e) return { kind: "conflict" };
      if (reviewed) e.source = structuredClone(reviewed);
      if (e.text !== text) { e.edited = true; e.updatedAt = Date.now(); }
      e.text = text; e.revision = uuid(); return open(e);
    },
    discard(h) { const bad = check(h.session); if (bad) return bad; if (!found(h)) return { kind: "conflict" }; entries.delete(identity(h)); return { kind: "discarded" }; },
    validate(h) { return check(h.session) ?? (found(h) ? open(found(h)!) : { kind: "conflict" }); },
    async flush(s) { return (check(s) as { kind: "sessionMismatch" } | undefined) ?? { kind: "memoryOnly" }; },
    async copy(h) {
      const bad = check(h.session); if (bad) return bad as CopyResult;
      const e = found(h); if (!e) return { kind: "conflict" };
      const st = open(e); if (st.kind !== "ready") return st;
      if (!st.draft.text.trim()) return { kind: "emptyText" };
      try { await platform().copyText(st.draft.text); } catch { return { kind: "copyFailed" }; }
      return found(h) ? { kind: "copied" } : { kind: "copiedPrevious" };
    },
    list: (s) => (check(s) as { kind: "sessionMismatch" } | undefined) ?? { kind: "listed", requests: [...entries.values()].map(({ keys, purpose, channel, revision, edited, updatedAt }): DraftEntry => ({ session, keys, purpose, channel, revision, edited, updatedAt })) },
  };
  const followUp = (o: Obligation): FollowUp | undefined => {
    const since = isHandedOff(obligationStatus(o)) ? o.record?.handedOffOn : undefined;
    if (!since) return undefined;
    const days = store.followUpDays(store.responsibleParty(o)?.id), due = D.addDays(since, days);
    return { since, days, due, needsFollowUp: due <= store.today };
  };
  const pref = (k: string) => `${k}:${store.folder.root}`;
  const scope = (group: string | null): ScopeError | { set: Set<string> } | null => {
    if (store.isLoading || store.loadFailed) return { kind: "unavailable" };
    if (!group) return null;
    const set = group === ungrouped || store.group(group) ? store.companyIDsForFilter(group) : null;
    return set ? { set } : { kind: "invalidScope" };
  };
  const readShortcuts = (): { pinned: string[]; recent: string[] } => { try { const v = JSON.parse(platform().prefGet(pref("companyShortcuts")) ?? "{}"); return { pinned: v.pinned ?? [], recent: v.recent ?? [] }; } catch { return { pinned: [], recent: [] }; } };
  return {
    live: false, get session() { return now(); }, drafts, group, followUp,
    async confirm(h, { contactedOn = store.today, contactID } = {}) {
      const e = found(h), st = e ? open(e) : ({ kind: "conflict" } as const);
      if (st.kind !== "ready") return st;
      const party = store.party(st.draft.source.recipient.partyID), previous = new Map(h.keys.map((k) => [k, store.data.records.find((r) => r.key === k)?.handedOffOn]));
      if (D.parseDay(contactedOn) !== contactedOn || contactedOn > store.today) return { kind: "invalid", reason: "date" };
      if (contactID !== undefined && !(party && contactsOf(party).some((c) => c.id === contactID))) return { kind: "invalid", reason: "contact" };
      const before = new Map(h.keys.map((k) => [k, store.data.records.find((r) => r.key === k)]));
      store.confirmSent(store.openObligations.filter((o) => h.keys.includes(o.key)), party, h.channel === "email" ? "邮件" : "消息");
      store.dismissToast();
      // 补记早先的联系，不把本轮跟进往前推
      if (contactedOn !== store.today) store.commit((d) => { for (const r of d.records) if (h.keys.includes(r.key)) { const p = previous.get(r.key); r.handedOffOn = p && p > contactedOn ? p : contactedOn; } });
      const pick = (k: string) => store.data.records.find((r) => r.key === k), after = new Map(h.keys.map((k) => [k, pick(k)]));
      const undo = (): UndoResult => {
        const keys = h.keys.filter((k) => pick(k) !== after.get(k));
        if (keys.length) return { kind: "conflict", keys };
        store.commit((d) => { d.records = d.records.filter((r) => !before.has(r.key)).concat([...before.values()].filter((r) => !!r) as typeof d.records); });
        return { kind: "undone" };
      };
      await store.flushWrites();
      return { kind: store.loadFailed || store.unsaved.has("records") ? "saveFailed" : "recorded", undo };
    },
    resolve(key, originalFilters) {
      if (store.isLoading || store.loadFailed) return { kind: "unavailable" };
      const obligation = store.allObligations.find((o) => o.key === key), record = obligation?.record ?? store.data.records.find((r) => r.key === key);
      if (record?.status === "done") return { kind: "completed", record, obligation };
      if (!obligation) return { kind: "notFound" };
      if (!store.openObligations.some((o) => o.key === key)) return { kind: "notCurrent", obligation, current: store.openObligations.find((o) => o.company.id === obligation.company.id && o.rule.id === obligation.rule.id) };
      const f = { ...originalFilters }, id = obligation.company.id, left = D.daysBetween(store.today, obligation.due);
      if (f.group && !store.companyIDsForFilter(f.group)?.has(id)) f.group = "";
      if (f.company && f.company !== id) f.company = "";
      if (f.party && store.responsibleParty(obligation)?.id !== f.party) f.party = "";
      if (f.range && left > f.range) f.range = left <= 365 ? 365 : 0;
      return { kind: "open", obligation, filters: f, originalFilters: { ...originalFilters }, adjusted: (["group", "company", "party", "range"] as const).filter((k) => f[k] !== originalFilters[k]) };
    },
    queue: (group) => {
      const ids = scope(group); if (ids && "kind" in ids) return ids;
      const inScope = (id: string) => !ids || ids.set.has(id);
      const rows = { overdue: [] as FilingRow[], followUp: [] as FilingRow[], dueSoon: [] as FilingRow[], waiting: [] as FilingRow[], expiredFile: [] as FileRow[], missingSource: [] as FileRow[], missingCompanies: [] as { companyID: string }[] };
      if (store.complianceOn) for (const o of [...store.openObligations].sort((a, b) => a.due.localeCompare(b.due) || a.key.localeCompare(b.key))) {
        if (!inScope(o.company.id)) continue;
        const f = followUp(o), left = D.daysBetween(store.today, o.due), base = { companyID: o.company.id, key: o.key, due: o.due, followUp: f };
        const kind = left < 0 ? "overdue" : f?.needsFollowUp ? "followUp" : f ? "waiting" : left <= 30 ? "dueSoon" : null;
        if (kind) rows[kind].push({ ...base, kind });
      }
      for (const d of store.documentsNeedingAttention) {
        const k = store.freshness(d).kind;
        if (d.owner.kind !== "company" || !inScope(d.owner.id) || (k !== "expired" && k !== "fileMissing")) continue;
        const kind = k === "expired" ? "expiredFile" : "missingSource"; rows[kind].push({ kind, companyID: d.owner.id, documentID: d.id });
      }
      for (const c of store.data.companies) if (inScope(c.id) && !["dissolved", "redomiciled", "forming"].includes(c.status) && store.companyCounts(c).missing) rows.missingCompanies.push({ companyID: c.id });
      const items = [...rows.overdue, ...rows.expiredFile, ...rows.followUp, ...rows.dueSoon, ...rows.missingSource];
      const counts = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, v.length])) as WorkQueue["counts"];
      return { kind: "ready", items, preview: items.slice(0, 3), rows, counts, collapsed: platform().prefGet(pref("workQueueCollapsed")) === "1" };
    },
    setCollapsed: (c) => platform().prefSet(pref("workQueueCollapsed"), c ? "1" : null),
    editedDrafts: (group) => {
      const ids = scope(group), l = drafts.list(now()); if (l.kind !== "listed" || (ids && "kind" in ids)) return [];
      return l.requests.filter((r) => r.edited && (!ids || r.keys.every((k) => ids.set.has(store.allObligations.find((o) => o.key === k)?.company.id ?? "")))).sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    },
    shortcuts: (group) => { const ids = scope(group); if (ids && "kind" in ids) return ids; const s = readShortcuts(); const ok = (id: string) => !!store.company(id) && (!ids || ids.set.has(id)); return { kind: "ready", pinned: s.pinned.filter(ok), recent: s.recent.filter(ok) }; },
    updateShortcut: (id, action) => {
      const s = readShortcuts(), not = (x: string) => x !== id;
      if (action === "visit") s.recent = [id, ...s.recent.filter(not)].slice(0, 5); else if (action === "forget") s.recent = s.recent.filter(not); else if (action === "pin") s.pinned = [id, ...s.pinned.filter(not)]; else s.pinned = s.pinned.filter(not);
      platform().prefSet(pref("companyShortcuts"), JSON.stringify(s));
    },
    search: ({ group, query, kinds, limit = 30 }) => {
      const ids = scope(group); if (ids && "kind" in ids) return ids;
      const words = query.trim().split(/\s+/).filter(Boolean).map(searchForms); if (!words.length) return { kind: "ready", total: 0, hits: [] };
      const active = store.data.appointments.filter((a) => isActiveOn(a, store.today)), all: [SearchKind, string, string, string, (string | undefined)[]][] = [];
      for (const c of store.data.companies) if (!ids || ids.set.has(c.id)) all.push(["company", c.id, c.name, [store.jurisdictionName(c.jurisdiction), c.registrationNumber].filter(Boolean).join(" · "), [...c.formerNames, ...c.aliases]]);
      for (const p of store.data.people) all.push(["person", p.id, p.name, active.filter((a) => a.personID === p.id).slice(0, 2).map((a) => store.company(a.companyID)?.name).join("、"), p.aliases]);
      for (const p of store.data.parties) all.push(["party", p.id, p.name, contactsOf(p)[0]?.name ?? "", contactsOf(p).map((c) => c.name)]);
      for (const d of store.data.documents) if (!d.supersededBy && (!ids || (d.owner.kind === "company" && ids.set.has(d.owner.id)))) { const type = store.docType(d.typeID)?.name; all.push(["document", d.id, documentLabel(d, type), [store.nameOf(d.owner), type, d.issueDate].filter(Boolean).join(" · "), [d.originalFileName]]); }
      const hits = all.filter(([kind, , title, sub, more]) => (!kinds || kinds.includes(kind)) && words.every((w) => matchesSearch(w, [title, sub, ...more].filter((x): x is string => !!x))));
      const q = query.trim().toLowerCase(), rank = (t: string) => (t.toLowerCase() === q ? 0 : t.toLowerCase().startsWith(q) ? 1 : t.toLowerCase().includes(q) ? 2 : 3);
      hits.sort((a, b) => rank(a[2]) - rank(b[2]) || a[2].localeCompare(b[2], "zh"));
      return { kind: "ready", total: hits.length, hits: hits.slice(0, limit).map(([kind, id, title, subtitle]): SearchHit => ({ session: now(), group, kind, id, title, subtitle, matchedFields: ["title"], sameName: all.filter((x) => x[0] === kind && x[2] === title).length > 1,
        actions: kind === "company" ? ["open", "filings", "missing", "packet", "structure"] : ["open"], copyFields: kind === "company" && store.company(id)?.registrationNumber ? ["title", "registrationNumber"] : ["title"] })) };
    },
    prepareSearch: () => {},
    target: (hit, action = "open") => ({ kind: "ready", target: action === "open" ? { kind: hit.kind, id: hit.id } : { kind: action, companyID: hit.id } }),
    async copyHit(hit, field) { try { await platform().copyText(field === "title" ? hit.title : store.company(hit.id)?.registrationNumber ?? ""); return { kind: "copied" }; } catch { return { kind: "copyFailed" }; } },
  };
}
