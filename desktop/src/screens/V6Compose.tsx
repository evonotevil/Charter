// 6.0 写给中介：单件编辑器和多件分组窗口共用同一个编辑器。
// 三步分开：复制只写剪贴板；“我已发出”才记联系、开始算跟进日；完成申报是另一个动作。
import { cmdKey } from "../ui/keys";
import { useEffect, useMemo, useRef, useState } from "react";
import * as D from "../domain/day";
import { contactsOf, latinPad } from "../domain/models";
import { platform } from "../platform/platform";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { Button, DateField, Modal, Note, Pill, Segmented, SelectField, SheetScaffold, TextField, shortcutLabel } from "../ui/kit";
import { type Channel, type Draft, type DraftSource, type DraftState, type Purpose, type StorageStatus, changeText, joinDraft, pastDrafts, portsOf, sayUndo } from "./v6ports";
import "./v6.css";

// 只有业务层确认写进本机才说“已保存”
const diskText: Record<StorageStatus, string> = { saved: "已保存在这台电脑", saving: "正在保存…", memoryOnly: "退出后不保留", saveFailed: "没存上", readFailed: "退出后不保留" };
type CopyMark = "" | "copied" | "failed" | "previous" | "empty";

export function DraftEditor({ keys, purpose, onRecorded, onUnsaved, rows = 8, autoFocus }: {
  keys: readonly string[]; purpose: Purpose; onRecorded?: () => void; onUnsaved?: () => void; rows?: number; autoFocus?: boolean;
}) {
  const { store, router } = useApp();
  const ports = portsOf(store), session = ports.session, loading = store.isLoading || store.loadFailed;
  const same = [...keys].sort().join("\n");
  // 上次写的是消息就回到消息，不让人以为草稿丢了
  const [channel, setChannel] = useState<Channel>(() => {
    const l = ports.drafts.list(session); if (l.kind !== "listed") return "email";
    return l.requests.filter((r) => r.edited && r.purpose === purpose && [...r.keys].sort().join("\n") === same).sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0))[0]?.channel ?? "email";
  });
  const id = JSON.stringify([same, purpose, channel]);
  const [state, setState] = useState<DraftState | null>(null);
  const [text, setText] = useState("");
  const [mark, setMark] = useState<CopyMark>("");
  const [busy, setBusy] = useState(false);
  const [disk, setDisk] = useState<StorageStatus>("saving");
  const [unsaved, setUnsaved] = useState(false);
  const [when, setWhen] = useState<D.Day | undefined>(); // 补记：不填就是今天、默认对接人
  const [whom, setWhom] = useState<string | undefined>();
  const [detail, setDetail] = useState(false);
  const [dateOk, setDateOk] = useState(true);
  const [wrong, setWrong] = useState<"" | "date" | "contact">("");
  const held = useRef<Draft | null>(null); // 当前草稿的最新版本
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => { if (detail) panel.current?.scrollIntoView({ block: "nearest" }); }, [detail, wrong]);
  const seat = useRef<ReturnType<typeof joinDraft> | null>(null);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);

  const request = () => ({ session: ports.session, keys, purpose, channel });
  const accept = (s: DraftState) => { setState(s); if ("draft" in s && s.draft) held.current = s.draft; return s; };
  const flush = async (retry = false) => {
    setDisk("saving");
    const r = await ports.drafts.flush(ports.session, retry);
    if (alive.current && r.kind !== "sessionMismatch" && r.kind !== "unavailable" && r.kind !== "conflict") setDisk(r.kind);
  };
  useEffect(() => {
    setWhen(undefined); setWhom(undefined); setDetail(false); setDateOk(true); setWrong("");
    if (loading) { setState({ kind: "unavailable" }); return; } // 读完再打开；写过的草稿由业务层接回新会话
    setMark("");
    const s = accept(ports.drafts.open(request()));
    if ("draft" in s && s.draft) { setText(s.draft.text); if (s.draft.edited) void flush(); }
    const me = (seat.current = joinDraft(ports, id, () => follow.current()));
    // 没改过的草稿离开时丢弃，“接着写”里只留真正写过的；别处还开着就留给那边
    return () => { me.leave(held.current); };
  }, [id, session, loading]);
  // 档案有改动时重新核对；不覆盖手里的文字
  useEffect(() => {
    if (loading || !state || state.kind === "conflict" || held.current?.session !== session) return;
    const s = ports.drafts.open(request());
    if (s.kind === "ready" && state.kind === "needsReview") return;
    if (s.kind !== "ready" || state.kind === "blocked") accept(s);
  }, [store.data]);
  // 停手片刻后问一次是否已写进本机
  useEffect(() => { if (!held.current?.edited) return; setDisk((d) => (d === "saved" ? "saving" : d)); const t = setTimeout(() => void flush(), 400); return () => clearTimeout(t); }, [text]);

  const follow = useRef(() => {});
  follow.current = () => {
    if (state?.kind === "conflict" || state?.kind === "sessionMismatch") return; // 手里有没存进去的文字，不覆盖
    const s = accept(ports.drafts.open(request())); if ("draft" in s && s.draft) setText(s.draft.text);
    setMark("");
  };
  const tell = () => seat.current?.tell();

  const edit = (v: string) => {
    setText(v); setMark("");
    const h = held.current; if (!h) return;
    const s = ports.drafts.save(h, v);
    if (s.kind === "conflict" || s.kind === "sessionMismatch") { setState(s); return; }
    if ("draft" in s && s.draft) held.current = s.draft;
    setState((old) => (old?.kind === "needsReview" && s.kind === "ready" ? { ...old, draft: s.draft } : s));
    tell();
  };
  const reviewed = (keep: boolean) => {
    if (state?.kind !== "needsReview" || !held.current) return;
    const next = keep ? text : state.current.generatedText, before = text;
    const s = accept(ports.drafts.save(held.current, next, state.current));
    setText(next); setMark(""); tell();
    if (!keep && "draft" in s) store.showToast("已按最新资料重写。", () => edit(before));
  };
  const takeOver = () => {
    const s = ports.drafts.open(request());
    if ("draft" in s && s.draft) accept(ports.drafts.save(s.draft, text)); else accept(s);
    tell();
  };
  const startOver = () => {
    const h = held.current, before = text; if (!h) return;
    ports.drafts.discard(h);
    const s = accept(ports.drafts.open(request())); if ("draft" in s && s.draft) setText(s.draft.text);
    setMark(""); tell(); store.showToast("这封草稿已丢弃。", () => { if (alive.current) edit(before); else { const d = ports.drafts.open(request()); if ("draft" in d && d.draft) ports.drafts.save(d.draft, before); } });
  };
  const ready = state?.kind === "ready";
  const party = store.party(held.current?.source.recipient.partyID), contacts = party ? contactsOf(party) : [];
  const copy = async () => {
    const h = held.current; if (!h || busy || !ready) return;
    setBusy(true);
    try {
      const r = await ports.drafts.copy(h);
      if (r.kind === "copied") setMark("copied"); else if (r.kind === "copyFailed") setMark("failed"); else if (r.kind === "copiedPrevious") setMark("previous"); else if (r.kind === "emptyText") setMark("empty"); else setState(r as DraftState);
    } finally { setBusy(false); }
  };
  const record = async () => {
    const h = held.current; if (!h || busy || !ready) return;
    if (!dateOk) { setWrong("date"); return; }
    setBusy(true); setWrong("");
    try {
      const r = await ports.confirm(h, { ...(when && { contactedOn: when }), ...(whom && { contactID: whom }) });
      if (r.kind === "invalid") { setWrong(r.reason); setDetail(true); return; } // 草稿和填好的内容都留着
      if (r.kind === "recorded" || r.kind === "saveFailed") {
        if (!h.edited) { ports.drafts.discard(h); held.current = null; } // 写过的留作“上次写的”，撤销时也原样回来
        if (r.kind === "saveFailed") { setUnsaved(true); onUnsaved?.(); return; }
        const o = store.openObligations.find((x) => keys.includes(x.key)), f = o && ports.followUp(o);
        const who = contacts.find((c) => c.id === whom)?.name || h.source.recipient.contactName || h.source.recipient.partyName;
        store.showToast(`已记录${when && when !== store.today ? D.short(when) : ""}联系${latinPad(who)}${keys.length > 1 ? `，${keys.length} 件` : ""}。${f ? `${D.short(f.due)}提醒跟进。` : ""}`, () => sayUndo(store, r.undo(), (k) => router.openDue(k)));
        onRecorded?.();
      } else setState(r as DraftState);
    } finally { setBusy(false); }
  };

  if (unsaved) return <SaveAgain onSaved={() => { setUnsaved(false); onRecorded?.(); }} />;
  if (!state) return null;
  if (state.kind === "unavailable") return <Note>正在读取档案，读完可以继续写。</Note>;
  if (state.kind === "blocked") {
    const old = state.draft?.edited ? state.draft.text : "";
    const why = { empty: "没有可以写的事项。", unassigned: "还没指定中介，先在上面选一家。", notOpen: "这件已经完成或不在当期，不用再联系。", mixed: "这几件不属于同一家中介，请分开写。", purposeChanged: "刚刚已经记过联系，请重新打开这件再写跟进。" }[state.reason];
    return <Note action={old ? <Button size="small" onClick={() => void platform().copyText(old).then(() => store.showToast("已复制之前写的内容。")).catch(() => store.setError("没能复制，请重试。"))}>复制之前写的</Button> : undefined}>{why}</Note>;
  }
  const lost = state.kind === "conflict" || state.kind === "sessionMismatch";
  const to = held.current?.source.recipient, edited = !!held.current?.edited;
  const status = lost ? null : wrong ? (wrong === "date" ? "日期要在今天或之前" : "对接人对不上这家中介，请重选或去核对") : mark === "copied" ? "已复制，发出后点右边" : mark === "previous" ? "复制的是改动前的，请再复制一次"
    : mark === "empty" ? "正文是空的，没有复制。" : edited ? diskText[disk] : "还没改过";
  return (
    <div className="col gap8 v6-draft" onKeyDown={(e) => {
      if (!cmdKey(e) || e.key !== "Enter") return;
      e.preventDefault(); e.stopPropagation(); if (e.shiftKey) void record(); else void copy();
    }}>
      <div className="row gap8">
        <span className="v4-label grow ellipsis">{purpose === "followUp" ? "跟进" : "交办"}{to?.contactName ? ` · 写给${latinPad(to.contactName)}` : to ? ` · ${to.partyName}` : ""}</span>
        <Segmented ariaLabel="渠道" value={channel} onChange={setChannel} options={[["email", "邮件"], ["message", "消息"]]} />
      </div>
      {state.kind === "needsReview" && <Note tone="warn"><b>{state.changes.map((c) => changeText[c]).join("、")}变了，请核对</b><Changes from={state.draft.source} to={state.current} />
        <span className="row gap8 wrap"><Button size="small" onClick={() => reviewed(true)}>已核对，保留我写的</Button><Button size="small" kind="quiet" onClick={() => reviewed(false)}>按新资料重写</Button></span></Note>}
      {lost && <Note tone="warn" action={<Button size="small" onClick={takeOver}>用我这份</Button>}>这封在别处改过。你手里的文字还在，要用哪一份？</Note>}
      {mark === "failed" && <Note tone="bad" action={<Button size="small" onClick={() => void copy()}>再试一次</Button>}>没能复制，剪贴板里还是原来的内容。</Note>}
      {!lost && edited && disk === "saveFailed" && <Note tone="warn" action={<Button size="small" onClick={() => void flush(true)}>再存一次</Button>}>没能存到这台电脑。内容还在，退出 Charter 前请先复制或再存一次。</Note>}
      {!lost && edited && disk === "readFailed" && <Note tone="warn">这台电脑上之前的草稿读不出来，没有覆盖它。现在写的内容退出 Charter 后不保留，请先复制。</Note>}
      <TextField multiline rows={rows} ariaLabel={channel === "email" ? "邮件正文" : "消息正文"} value={text} onChange={edit} autoFocus={autoFocus} />
      {detail && <div className="col gap8 v6-when" ref={panel}>
        <div className="row gap8 wrap"><span className="v4-label">哪天联系的</span><DateField ariaLabel="实际联系日期" value={when ?? store.today} allowsClear={false} minWidth={132} onValidity={setDateOk} onChange={(d) => { setWhen(d); setWrong(""); }} /></div>
        {contacts.length > 1 && <div className="row gap8 wrap"><span className="v4-label">联系了谁</span><SelectField<string> ariaLabel="实际联系的人" minWidth={132} value={whom ?? contacts[0].id} options={contacts.map((c) => [c.id, c.name || c.email] as [string, string])} onChange={(v) => { setWhom(v); setWrong(""); }} /></div>}
      </div>}
      <div className="row gap8 v6-draft-foot">
        <span className={`t-meta grow ellipsis u-min-width-0 ${wrong ? "red-text" : mark === "copied" ? "green-text" : mark === "previous" || mark === "empty" ? "amber-text" : "muted"}`} role="status" title={status ?? undefined}>{status}</span>
        {edited && !lost && !mark && <button type="button" className="icon-btn" aria-label="丢弃草稿" title="丢弃草稿，回到模板" onClick={startOver}><Icon name="trash" size={14} /></button>}
        <button type="button" className="icon-btn" aria-expanded={detail} disabled={!ready || busy} aria-label="不是今天联系的" title={contacts.length > 1 ? "补记：改联系日期或对接人" : "补记：改联系日期"} onClick={() => { if (detail) { setWhen(undefined); setWhom(undefined); setDateOk(true); setWrong(""); } setDetail(!detail); }}><Icon name="calendar.badge.clock" size={14} /></button>
        <Button size="small" icon="doc.on.doc" disabled={!ready || busy} kind={mark === "copied" ? "quiet" : "secondary"} title={`复制（${shortcutLabel("↩")}）`} onClick={() => void copy()}>{mark === "copied" ? "再复制一次" : "复制"}</Button>
        <Button size="small" icon="paperplane" disabled={!ready || busy} kind={mark === "copied" ? "primary" : "secondary"} title={`记录已联系，开始算跟进日（${shortcutLabel("↩", true)}）`} onClick={() => void record()}>我已发出</Button>
      </div>
    </div>
  );
}

/** 联系已在内存里记下、但没写进档案。只能重试保存，不能再记一次；同一份档案确实写进去了才收起。 */
export function SaveAgain({ onSaved }: { onSaved: () => void }) {
  const { store } = useApp(), ports = portsOf(store), [busy, setBusy] = useState(false);
  const retry = async () => {
    const s = ports.session; setBusy(true);
    try { await store.retrySave(); if (s === ports.session && !store.loadFailed && !store.unsaved.has("records")) onSaved(); } finally { setBusy(false); }
  };
  return <Note tone="warn" action={<Button size="small" disabled={busy} onClick={() => void retry()}>重试保存</Button>}>联系已记下，但还没存进档案。请重试保存，不要再记一次。</Note>;
}

/** 上次发出的内容：可以再看、复制，也可以删掉。 */
export function PastDrafts({ obligationKey }: { obligationKey: string }) {
  const { store } = useApp();
  const ports = portsOf(store), [open, setOpen] = useState(false), [, tick] = useState(0);
  const list = pastDrafts(ports, obligationKey);
  if (!list.length) return null;
  const copy = (t: string) => void platform().copyText(t).then(() => store.showToast("已复制。"), () => store.setError("没能复制，请重试。"));
  return <div className="col gap8"><button type="button" className="link t-meta u-text-align-left" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "收起上次写的" : "看上次写的"}</button>
    {open && list.map((d) => <div key={d.revision} className="col gap8 v6-past"><p>{d.text}</p><span className="row gap8"><span className="t-meta muted grow">{d.channel === "email" ? "邮件" : "消息"}{d.keys.length > 1 ? `，${d.keys.length} 件合写` : ""}</span>
      <Button size="small" kind="quiet" onClick={() => { ports.drafts.discard(d); tick((n) => n + 1); }}>删除</Button><Button size="small" onClick={() => copy(d.text)}>复制</Button></span></div>)}</div>;
}

function Changes({ from, to }: { from: DraftSource; to: DraftSource }) {
  const lines: string[] = [];
  const name = (s: DraftSource) => [s.recipient.contactName, s.recipient.partyName].filter(Boolean).join(" · ");
  if (name(from) !== name(to)) lines.push(`对接人：${name(from)} → ${name(to)}`);
  for (const i of to.items) { const p = from.items.find((x) => x.key === i.key); if (p && p.due !== i.due) lines.push(`${i.company} ${i.rule}：${D.long(p.due)} → ${D.long(i.due)}`); }
  return lines.length ? <span className="col">{lines.map((l) => <span key={l}>{l}</span>)}</span> : null;
}

type Envelope = { id: string; partyID: string; purpose: Purpose; keys: string[]; sent: boolean };

/** 多件一起联系：左边一家中介一封，右边写正文。记完一封自动到下一封。 */
export function BatchCompose({ keys, onClose, onDone }: { keys: string[]; onClose: () => void; onDone?: () => void }) {
  const { store } = useApp();
  const ports = portsOf(store);
  const start = useMemo(() => ports.group(keys), []);
  const [envs, setEnvs] = useState<Envelope[]>(() => start.groups.map((g) => ({ id: `${g.purpose}:${g.party.id}`, partyID: g.party.id, purpose: g.purpose, keys: g.obligations.map((o) => o.key), sent: false })));
  const [loose, setLoose] = useState(() => start.excluded.filter((x) => x.reason === "unassigned").map((x) => x.key));
  const gone = start.excluded.filter((x) => x.reason === "notOpen").length;
  const [at, setAt] = useState(envs[0]?.id ?? "");
  const cur = envs.find((e) => e.id === at) ?? envs[0];
  const left = envs.filter((e) => !e.sent).length;
  const find = (k: string) => store.allObligations.find((o) => o.key === k);
  const assign = (key: string, partyID: string) => {
    const o = find(key); if (!o) return;
    store.setObligationParty(o, partyID);
    const g = ports.group([key]).groups[0]; if (!g) return;
    const id = `${g.purpose}:${g.party.id}`;
    setLoose((l) => l.filter((k) => k !== key));
    setEnvs((l) => { const e = l.find((x) => x.id === id && !x.sent); return e ? l.map((x) => (x === e ? { ...x, keys: [...x.keys, key] } : x)) : [...l, { id, partyID: g.party.id, purpose: g.purpose, keys: [key], sent: false }]; });
    setAt(id);
  };
  const drop = (e: Envelope, key: string) => setEnvs((l) => l.map((x) => (x === e ? { ...x, keys: x.keys.filter((k) => k !== key) } : x)).filter((x) => x.keys.length));
  const recorded = (id: string) => {
    const next = envs.find((e) => e.id !== id && !e.sent);
    setEnvs((l) => l.map((e) => (e.id === id ? { ...e, sent: true } : e)));
    if (next) setAt(next.id);
  };
  const close = () => { if (envs.length && !left) onDone?.(); onClose(); };
  const done = envs.length > 0 && !left && !loose.length;
  return (
    <Modal onClose={close}>
      <SheetScaffold title={envs.length > 1 ? `写 ${envs.length} 封` : "写给中介"} subtitle="一家中介一封。复制后去邮箱或聊天里发出，再回来点“我已发出”。" width={1040} height={680} fixedHeight
        leading={<span className="t-meta muted">{done ? "都记好了。申报仍是未完成，办妥后再标。" : `还有 ${left} 封没记${loose.length ? `，${loose.length} 件没有中介` : ""}`}{gone ? `。${gone} 件已完成或不在当期，没有放进来` : ""}</span>}
        trailing={<Button kind={done ? "primary" : "secondary"} onClick={close}>{done ? "完成" : "先到这里"}</Button>}>
        <div className="v6-batch">
          <div className="col gap8 v6-envs" role="tablist" aria-label="按中介分组" aria-orientation="vertical">
            {envs.map((e) => { const p = store.party(e.partyID); return (
              <button key={e.id} type="button" role="tab" aria-selected={e.id === cur?.id} className={`v6-env ${e.id === cur?.id ? "on" : ""}`} onClick={() => setAt(e.id)}>
                <span className="col grow u-min-width-0"><b className="ellipsis">{p?.name}</b><span className="t-small muted ellipsis">{e.purpose === "followUp" ? "跟进" : "交办"} · {e.keys.length} 件</span></span>
                {e.sent ? <Pill text="已联系" kind="neutral" icon="checkmark" /> : null}
              </button>); })}
            {loose.map((k) => { const o = find(k); return o && (
              <div key={k} className="col gap6 v6-loose"><span className="t-meta"><b>{o.rule.name}</b> · {o.company.name}</span>
                <SelectField ariaLabel={`为 ${o.company.name} 选择中介`} minWidth={0} placeholder="先选中介" value="" options={store.data.parties.map((p) => [p.id, p.name] as [string, string])} onChange={(v) => assign(k, v)} /></div>); })}
          </div>
          <div className="col gap12 v6-envelope" role="tabpanel">
            {cur ? <>
              <div className="col v6-items">{cur.keys.map((k) => { const o = find(k); if (!o) return null; const g = store.groupsContaining(o.company.id)[0]; return (
                <div key={k} className="row gap10"><span className="num v6-date">{D.short(o.due)}</span><span className="grow ellipsis"><b>{o.rule.name}</b> · {o.company.name}</span>
                  {g && <span className="row gap6 t-small muted"><span className="gdot" style={{ background: store.brandColor(g) }} />{g.name}</span>}
                  {!cur.sent && cur.keys.length > 1 && <button type="button" className="icon-btn" aria-label={`不放进这封：${o.company.name}`} title="不放进这封" onClick={() => drop(cur, k)}><Icon name="xmark" size={13} /></button>}</div>); })}</div>
              {cur.sent ? <Note tone="ok" icon="checkmark">这封已经记为联系过。{(() => { const o = find(cur.keys[0]), f = o && ports.followUp(o); return f ? `${D.long(f.due)}提醒跟进。` : ""; })()}</Note>
                : <DraftEditor key={cur.id + cur.keys.join()} keys={cur.keys} purpose={cur.purpose} rows={12} autoFocus onRecorded={() => recorded(cur.id)} />}
            </> : <Note>{loose.length ? "先在左边给这几件选中介。" : "选中的事项都不需要联系了。"}</Note>}
          </div>
        </div>
      </SheetScaffold>
    </Modal>
  );
}
