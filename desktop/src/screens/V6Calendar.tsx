// 6.0 申报日历：任何入口都打开点的那件；多选后按中介分组联系；完成、联系、复制互不影响。
import { multiKey } from "../ui/keys";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as D from "../domain/day";
import type { Obligation } from "../domain/engine";
import { contactsOf, type Document } from "../domain/models";
import { platform } from "../platform/platform";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { ActionMenu, Button, Card, DateField, Note, PageHeader, Pill, SelectField, badgeText, divider, hasActiveModal, header, item, useNarrow, useProgressive } from "../ui/kit";
import { useStageFile } from "./common";
import { FilingDeadlinePill, leftText } from "./InfoCard";
import { BatchCompose, DraftEditor, PastDrafts, SaveAgain } from "./V6Compose";
import { type FilingFilters, type FilingTarget, type Range, type UndoResult, portsOf, sayUndo, unfinished } from "./v6ports";
import { type CalendarScope, type FilingStatus as Status, landOn, liveScope, plainScope, viewMemory } from "./v6view";
import "./due558.css";
import "./v6.css";

const rangeLabel: Record<Range, string> = { 90: "90 天内", 365: "一年内", 0: "全部" };
const statusLabel: Record<Status, string> = { "": "全部", todo: "还没联系", followUp: "该跟进", waiting: "等回复" };

export function V6Calendar({ feedback }: { feedback: ReactNode }) {
  const { store, router } = useApp();
  const ports = portsOf(store);
  const mem = viewMemory(store);
  const saved = mem.calendar;
  const stateOf = (o: Obligation): Exclude<Status, ""> => { const u = ports.followUp(o); return !u ? "todo" : u.needsFollowUp ? "followUp" : "waiting"; };
  const statusOf = (k: string): Status => { const o = store.openObligations.find((x) => x.key === k); return o ? stateOf(o) : ""; };
  const ofCompany = (id: string): CalendarScope => ({ status: "", filters: { ...plainScope().filters, company: id, range: 0 } });
  // 进页面时：和上次离开时同一件 = 返回，直接恢复；否则按点的那件打开
  const [entry] = useState(() => {
    const scope = router.dueCompanyScope, key = router.selectedObligationKey, own = saved ? liveScope(store, saved) : plainScope();
    if (scope) return { scope: ofCompany(scope), key: null, back: null, miss: null, fresh: true };
    if (!key || saved?.key === key) return { scope: own, key: key ?? saved?.key ?? null, back: null, miss: null, fresh: false };
    return { ...landOn(ports.resolve(key, own.filters), own, statusOf), fresh: true };
  });
  const [f, setF] = useState<FilingFilters>(entry.scope.filters);
  const [status, setStatus] = useState<Status>(entry.scope.status);
  const [loosened, setLoosened] = useState<CalendarScope | null>(entry.back);
  const [key, setKey] = useState<string | null>(entry.key);
  const [miss, setMiss] = useState<FilingTarget | null>(entry.miss);
  const [picked, setPicked] = useState<Set<string>>(() => new Set(entry.fresh ? [] : saved?.picked ?? []));
  const [compose, setCompose] = useState<string[] | null>(null);
  const anchor = useRef<string | null>(null);
  const page = useRef<HTMLDivElement>(null), scroller = useRef<HTMLDivElement>(null);
  const narrow = useNarrow(page, 760);
  const [drawer, setDrawer] = useState(() => !!(entry.fresh && (entry.key || entry.miss)));

  const scopeIDs = f.group ? store.companyIDsForFilter(f.group) : null;
  const inFilters = useMemo(() => store.openObligations.filter((o) => (!f.range || D.daysBetween(store.today, o.due) <= f.range)
    && (!scopeIDs || scopeIDs.has(o.company.id)) && (!f.company || o.company.id === f.company) && (!f.party || store.responsibleParty(o)?.id === f.party))
    .sort((a, b) => a.due.localeCompare(b.due) || a.company.name.localeCompare(b.company.name)), [store.data, store.today, f]);
  const list = status ? inFilters.filter((o) => stateOf(o) === status) : inFilters;
  // 选中的那件不在列表里就是没有选中，绝不拿第一件顶替
  const sel = key ? store.openObligations.find((o) => o.key === key) : undefined;
  const visible = new Set(list.map((o) => o.key));
  const chosen = [...picked].filter((k) => visible.has(k));

  // 离开时记下视角。临时放宽的筛选不算用户自己的筛选。
  const view = useRef({ f, status, key, picked, loosened }); view.current = { f, status, key, picked, loosened };
  const root = useRef(store.folder.root); // 换了档案就不能再把这份视角记下来
  const top = useRef(0);
  useEffect(() => () => { const v = view.current; if (store.folder.root !== root.current) return;
    mem.calendar = { ...(v.loosened ?? { filters: v.f, status: v.status }), key: v.loosened ? null : v.key, picked: [...v.picked], scroll: top.current };
    // 从侧栏离开就不再带着临时目标；去公司页核对再回来则照旧打开它
    if (v.loosened && router.backTarget?.section !== "due") router.selectedObligationKey = null; }, []);
  const first = useRef(true);
  const center = (k: string) => document.querySelector(`[data-key="${CSS.escape(k)}"]`)?.scrollIntoView({ block: "center" });
  useLayoutEffect(() => {
    if (!entry.fresh && saved && scroller.current) scroller.current.scrollTop = saved.scroll; else if (key) center(key);
  }, []);
  // 已经在日历里时，搜索、提示条等仍可能要求打开另一件。只认别处写进来的目标，自己选行写回去的不算
  const seen = useRef(router.selectedObligationKey);
  const [jump, setJump] = useState<string | null>(null);
  useEffect(() => {
    const scope = router.dueCompanyScope, want = router.selectedObligationKey;
    router.dueCompanyScope = null;
    if (scope && !first.current) {
      const s = ofCompany(scope); setF(s.filters); setStatus(s.status); setLoosened(null); setMiss(null); setKey(null); setDrawer(false);
      router.selectedObligationKey = seen.current = null;
    } else if (want && want !== seen.current) {
      const own = loosened ?? { filters: f, status }, to = landOn(ports.resolve(want, own.filters), own, statusOf);
      setF(to.scope.filters); setStatus(to.scope.status); setLoosened(to.back); setMiss(to.miss); setKey(to.key); setDrawer(true);
      seen.current = to.key; if (!to.key) router.selectedObligationKey = null; else setJump(to.key);
    }
    first.current = false;
  });
  useEffect(() => { if (jump) { center(jump); setJump(null); } }, [jump]);
  // 用户自己换了筛选，右边也要跟着换，不留着列表里已经没有的那件
  const shape = JSON.stringify([f, status]), was = useRef(shape);
  useEffect(() => { if (was.current === shape) return; was.current = shape; if (key && !visible.has(key)) setKey(null); }, [shape]);
  // 没有指定目标时默认看最急的一件；指定了却打不开时不能这样做
  useEffect(() => { if (!key && !miss && list.length) setKey(list[0].key); }, [key, miss, list]);
  // 窄窗里抽屉关着就是没有打开任何一件，这样再搜同一件仍能打开
  const shown = narrow && !drawer ? null : key;
  useEffect(() => { seen.current = shown; if (router.selectedObligationKey !== shown) router.set("selectedObligationKey", shown); }, [shown]);

  const change = (next: Partial<FilingFilters>) => {
    setLoosened(null);
    setF((old) => { const n = { ...old, ...next }; if (next.group && n.company && !store.companyIDsForFilter(next.group)?.has(n.company)) n.company = ""; return n; });
  };
  const setProgress = (s: Status) => { setLoosened((l) => l && { ...l, status: s }); setStatus(s); };
  const openRow = (o: Obligation) => { setMiss(null); setKey(o.key); setDrawer(true); };
  const pick = (k: string, range: boolean) => {
    const a = list.findIndex((o) => o.key === anchor.current), b = list.findIndex((o) => o.key === k);
    const run = range && a >= 0 ? list.slice(Math.min(a, b), Math.max(a, b) + 1).map((o) => o.key) : null;
    anchor.current = k;
    setPicked((old) => { const n = new Set(old); if (run) run.forEach((x) => n.add(x)); else if (!n.delete(k)) n.add(k); return n; });
  };
  const next = (after: string) => { const i = list.findIndex((o) => o.key === after); return (list[i + 1] ?? list[i - 1])?.key ?? null; };
  const openKey = (k: string) => { setMiss(null); setKey(k); };
  const finish = (o: Obligation, receipt?: Document) => {
    const to = next(o.key), r = store.complete(o, receipt, { toast: false });
    setPicked((s) => { const n = new Set(s); n.delete(o.key); return n; });
    if (key === o.key) { setKey(to); setDrawer(false); }
    store.showToast(`已完成：${o.company.name} · ${o.rule.name}。${r.text.replace(/^已完成[^。]*。/, "")}`, () => {
      const back = (r.undo as (o?: { silent?: boolean }) => UndoResult | void)({ silent: true }); // 冲突由界面说明，业务层不再另弹提示
      sayUndo(store, back, openKey); if (!back || back.kind === "undone") openKey(o.key);
    });
    requestAnimationFrame(() => (to ? document.querySelector<HTMLElement>(`[data-key="${CSS.escape(to)}"]`) : page.current?.querySelector<HTMLElement>("h1"))?.focus());
  };

  // 列表键盘：↑↓ / J K 移动，X 选中，E 写给中介，Esc 清除多选
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (e.isComposing || e.metaKey || e.ctrlKey || e.altKey || hasActiveModal() || compose || document.querySelector(".popover:not(.ghost-out)")) return;
      if (t && (t.matches("input, textarea, select, [role=combobox], [role=tab], [role=radio]") || t.isContentEditable)) return;
      const i = list.findIndex((o) => o.key === key), k = e.key.toLowerCase();
      if (["arrowdown", "j", "arrowup", "k"].includes(k)) {
        const o = list[Math.min(Math.max(i + (k === "arrowdown" || k === "j" ? 1 : -1), 0), list.length - 1)];
        if (o) { e.preventDefault(); setMiss(null); setKey(o.key); requestAnimationFrame(() => { const el = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(o.key)}"]`); el?.focus({ preventScroll: true }); el?.scrollIntoView({ block: "nearest" }); }); }
      } else if (k === "x" && i >= 0) { e.preventDefault(); pick(list[i].key, e.shiftKey); }
      else if (k === "e" && (chosen.length || i >= 0)) { e.preventDefault(); setCompose(chosen.length ? chosen : [list[i].key]); }
      else if (k === "escape" && picked.size) { e.preventDefault(); setPicked(new Set()); }
    };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  });

  const months: { label: string; items: Obligation[] }[] = [];
  for (const o of list) {
    const label = o.due < store.today ? "已逾期" : D.year(o.due) === D.year(store.today) ? `${D.month(o.due)}月` : `${D.year(o.due)}年${D.month(o.due)}月`;
    if (months[months.length - 1]?.label !== label) months.push({ label, items: [] });
    months[months.length - 1].items.push(o);
  }
  const prog = useProgressive(list.length, JSON.stringify([f, status]), 150, key ? Math.max(0, list.findIndex((o) => o.key === key)) : 0);
  let drawn = 0;
  const batches = chosen.length ? ports.group(chosen) : null;
  const n = (s: Exclude<Status, "">) => inFilters.filter((o) => stateOf(o) === s).length;
  const detail = sel ? <Detail key={sel.key} o={sel} onFinish={finish} /> : miss ? <Miss t={miss} onOpen={(o) => { setMiss(null); setKey(o.key); }} onCompany={(id) => { setProgress(""); change(ofCompany(id).filters); setMiss(null); }} /> : null;
  const names = loosened && [loosened.filters.group && store.filterName(loosened.filters.group), loosened.filters.company && store.company(loosened.filters.company)?.name, loosened.filters.party && store.party(loosened.filters.party)?.name, loosened.status && statusLabel[loosened.status], loosened.filters.range && rangeLabel[loosened.filters.range]].filter(Boolean).join("、");

  return (
    <div className="page due-page"><div className="page-inner due-page-inner v6-calendar" ref={page} data-drawer-layout={narrow || undefined}>
      <PageHeader title="申报日历" subtitle={`${rangeLabel[f.range]} ${list.length} 件`} />
      <div className="row gap8 wrap due-filters filter-bar">
        <div className="seg" role="group" aria-label="联系进度">{(["", "todo", "followUp", "waiting"] as Status[]).map((s) => <button key={s} className={status === s ? "on" : ""} aria-pressed={status === s} onClick={() => setProgress(s)}>{statusLabel[s]}<span className="seg-count">{s ? n(s) : inFilters.length}</span></button>)}</div>
        <span className="spacer" />
        <ActionMenu title={f.group ? store.filterName(f.group) : "全部品牌"} size="small" entries={[item("全部品牌", !f.group ? "checkmark" : undefined, () => change({ group: "" })), ...store.data.groups.map((g) => item(g.name, f.group === g.id ? "checkmark" : undefined, () => change({ group: g.id })))]} />
        <ActionMenu title={f.company ? store.company(f.company)?.name ?? "公司" : f.party ? store.party(f.party)?.name ?? "中介" : "公司与中介"} icon="slider.horizontal.3" size="small" align="end" entries={[
          ...(f.company || f.party ? [item("清除", "xmark", () => change({ company: "", party: "" })), divider] : []),
          header("中介"), ...store.data.parties.map((p) => item(p.name, f.party === p.id ? "checkmark" : undefined, () => change({ party: f.party === p.id ? "" : p.id }))),
          divider, header("公司"), ...store.data.companies.filter((c) => !scopeIDs || scopeIDs.has(c.id)).map((c) => item(c.name, f.company === c.id ? "checkmark" : undefined, () => change({ company: f.company === c.id ? "" : c.id }))),
        ]} />
        <div className="seg" role="group" aria-label="时间范围">{([90, 365, 0] as Range[]).map((r) => <button key={r} className={f.range === r ? "on" : ""} aria-pressed={f.range === r} onClick={() => change({ range: r })}>{rangeLabel[r]}</button>)}</div>
      </div>
      <div className="two due-layout">
        <div className="v6-list-col">
        {loosened && <Note tone="info" action={<Button size="small" onClick={() => { setF(loosened.filters); setStatus(loosened.status); setLoosened(null); }}>恢复原筛选</Button>}>原来只看“{names}”，这件不在里面，已临时放宽。离开后会恢复。</Note>}
        <Card flush className="due-list-pane">
          <div ref={scroller} className="due-list-scroll" role="list" aria-label="申报事项" onScroll={(e) => { top.current = e.currentTarget.scrollTop; }}>
            {!list.length && <div className="v6-empty muted">{status ? `没有“${statusLabel[status]}”的申报。` : "这个范围里没有申报。"}</div>}
            {months.map((m) => { const from = drawn; drawn += m.items.length; if (from >= prog.limit) return null; return (
              <div key={m.label}>
                <div className={`tl-month ${m.label === "已逾期" ? "overdue" : ""}`}><span>{m.label}</span><span className="num">{m.items.length} 件</span></div>
                {m.items.slice(0, prog.limit - from).map((o) => { const on = o.key === key, pickedOn = picked.has(o.key), u = ports.followUp(o); return (
                  <div key={o.key} role="listitem" className={`req v6-req ${chosen.length ? "picking" : ""}`} data-on={on || undefined} data-picked={pickedOn || undefined}>
                    <button type="button" className="v6-pick" role="checkbox" aria-checked={pickedOn} aria-label={`选中 ${o.company.name} ${o.rule.name}`} title="选中（X，Shift 可连选）" onClick={(e) => pick(o.key, e.shiftKey)}><span className={`mark sq ${pickedOn ? "on" : ""}`}>{pickedOn && <Icon name="checkmark" size={10} strokeWidth={3.5} />}</span></button>
                    <button type="button" className="req-main" data-key={o.key} aria-current={on ? "true" : undefined} onClick={(e) => { if (multiKey(e)) pick(o.key, e.shiftKey); else openRow(o); }}>
                      <span className="date col"><span>{D.short(o.due)}</span><span className="t-meta muted req-weekday">{D.weekdayName(o.due)}</span></span>
                      <span className="col u-min-width-0"><span className="title ellipsis">{o.rule.name}</span>
                        <span className="row gap6 t-meta muted u-min-width-0"><span className="v4-code req-jur">{badgeText(o.company.jurisdiction)}</span><span className="ellipsis">{o.company.name}</span></span></span>
                      <span className="col req-right"><FilingDeadlinePill days={D.daysBetween(store.today, o.due)} />
                        <span className={`t-meta ellipsis ${u?.needsFollowUp ? "amber-text" : "muted"}`}>{u ? (u.needsFollowUp ? `该跟进 · ${D.short(u.since)}联系过` : `等回复 · ${D.short(u.due)}跟进`) : store.responsibleParty(o)?.name ?? "未指定中介"}</span></span>
                    </button>
                  </div>); })}
              </div>); })}
            {prog.sentinel}
          </div>
          {batches && <div className="v6-pickbar" role="region" aria-label="已选事项">
            <b>已选 {chosen.length} 件</b><span className="t-meta muted grow ellipsis">{batches.groups.map((g) => `${g.party.name} ${g.obligations.length} 件`).join("，")}{batches.excluded.length ? `${batches.groups.length ? "，" : ""}${batches.excluded.length} 件没有中介` : ""}</span>
            <Button size="small" kind="quiet" onClick={() => setPicked(new Set())}>清除</Button>
            <Button size="small" kind="primary" icon="paperplane" title="写给中介（E）" onClick={() => setCompose(chosen)}>{batches.groups.length > 1 ? `写 ${batches.groups.length} 封` : "写给中介"}</Button>
          </div>}
        </Card></div>
        {!narrow && <div className="detail-pane">{detail ?? <section className="card due-detail"><div className="v6-empty muted">选一件查看详情。<br />↑↓ 移动，X 多选，E 写给中介。</div></section>}</div>}
        {narrow && drawer && detail && <Drawer onClose={() => { setDrawer(false); setMiss(null); requestAnimationFrame(() => key && document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`)?.focus()); }}>{detail}</Drawer>}
      </div>
      <div className="two due-feedback-layer"><div className="due-feedback">{feedback}</div></div>
    </div>
      {compose && <BatchCompose keys={compose} onClose={() => setCompose(null)} onDone={() => setPicked(new Set())} />}
    </div>
  );
}

function Drawer({ children, onClose }: { children: ReactNode; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null), cb = useRef(onClose); cb.current = onClose;
  useEffect(() => {
    close.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === "Escape" && !document.querySelector(".popover:not(.ghost-out), .overlay:not(.ghost-out)")) { e.stopPropagation(); cb.current(); } };
    document.addEventListener("keydown", k, true); return () => document.removeEventListener("keydown", k, true);
  }, []);
  return <div className="drawer-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="drawer" role="dialog" aria-modal="true" aria-label="申报事项详情">
      <div className="row due-drawer-header"><h2 className="t-sheet">申报事项详情</h2><button ref={close} type="button" className="icon-btn sunken due-drawer-close" aria-label="关闭" title="关闭（Esc）" onClick={onClose}><Icon name="xmark" size={16} /></button></div>
      {children}
    </div></div>;
}

/** 打不开点的那件时说明原因和去处。 */
function Miss({ t, onOpen, onCompany }: { t: FilingTarget; onOpen: (o: Obligation) => void; onCompany: (id: string) => void }) {
  const { store, router } = useApp();
  const back = router.backTarget ? <Button kind="quiet" onClick={() => router.back()}>返回</Button> : null;
  const [title, body, act]: [string, string, ReactNode] =
    t.kind === "completed" ? ["这件已经完成", `${store.company(t.record.companyID)?.name ?? ""}${t.record.completedOn ? `，${D.long(t.record.completedOn)}完成` : ""}。${t.record.receiptDocumentID ? "回执已存档。" : "没有存回执。"}`,
      t.record.receiptDocumentID ? <Button kind="primary" onClick={() => router.open({ kind: "document", id: t.record.receiptDocumentID! })}>看回执</Button> : null]
    : t.kind === "notCurrent" ? ["还没轮到这一期", `你点开的是 ${D.long(t.obligation.due)}截止的那期，前面还有没办的。`, t.current ? <Button kind="primary" onClick={() => onOpen(t.current!)}>打开当期</Button> : <Button kind="primary" onClick={() => onCompany(t.obligation.company.id)}>看这家公司的申报</Button>]
    : t.kind === "sessionMismatch" ? ["档案已经换过", "这件属于刚才那份档案，请从现在的列表里重新选。", null]
    : t.kind === "unavailable" ? ["正在读取档案…", "读完再从刚才的地方打开一次。", null]
    : ["找不到这件申报", "公司可能换了证，或申报规则改过。", t.kind === "notFound" && t.companyID ? <Button kind="primary" onClick={() => onCompany(t.companyID!)}>看这家公司的申报</Button> : null];
  return <section className="card v6-miss" role="status"><b className="t-title">{title}</b><p className="muted">{body}</p><div className="row gap8 u-justify-content-flex-end">{back}{act}</div></section>;
}

function Detail({ o, onFinish }: { o: Obligation; onFinish: (o: Obligation, receipt?: Document) => void }) {
  const { store, router } = useApp();
  const ports = portsOf(store);
  const party = store.responsibleParty(o), contact = party && contactsOf(party)[0];
  const u = ports.followUp(o);
  const [stageFile, stageNode] = useStageFile();
  const renewal = o.rule.schedule.kind === "documentExpiry" ? o.rule.schedule.documentTypeID : undefined;
  const owner = { kind: "company" as const, id: o.company.id };
  const renew = () => { const cur = store.ownedDocuments(owner).filter((d) => d.typeID === renewal).sort((a, b) => ((a.expiryDate ?? "") < (b.expiryDate ?? "") ? 1 : -1))[0];
    void stageFile({ owner, typeID: renewal, replaces: cur, form: cur?.form, onArchived: (d) => onFinish(o, d) }); };
  const siblings = party ? store.openForParty(party.id).filter((x) => x.key !== o.key && !ports.followUp(x) && D.daysBetween(store.today, x.due) <= 90) : [];
  // 等回复期间不摊开编辑器；已经动笔写了跟进的除外
  const [early, setEarly] = useState(false), [unsaved, setUnsaved] = useState(false);
  const resting = !!u && !u.needsFollowUp && !early && !unfinished(ports, null).some((d) => d.purpose === "followUp" && d.keys.length === 1 && d.keys[0] === o.key);
  const [together, setTogether] = useState<string[] | null>(null);
  const sent = (o.record?.log ?? []).filter((e) => e.action === "sent").reverse();
  return (
    <section className="card due-detail v6-detail" aria-label="事项详情">
      <div className="col gap4 due-detail-head">
        <div className="row gap8"><button className="t-label ellipsis u-text-align-left" title="打开公司档案，回来时草稿还在" onClick={() => router.openCompany(o.company.id)}>{store.jurisdictionName(o.company.jurisdiction)} · {o.company.name}</button></div>
        <div className="row gap8"><span className="t-title grow">{o.rule.name}</span>{u && <Pill text={u.needsFollowUp ? "该跟进" : "等回复"} kind={u.needsFollowUp ? "warn" : "neutral"} />}</div>
        <div className="muted t-meta">{D.long(o.due)}截止 · {leftText(D.daysBetween(store.today, o.due))}{o.rule.localName ? ` · ${o.rule.localName}` : ""}</div>
      </div>
      <div className="due-detail-scroll">
        <div className="v6-facts">
          <span className="v4-label">截止日期</span><span className="row gap4"><DateField value={o.due} onChange={(d) => d && store.confirmDue(o, d)} ariaLabel="申报截止日" allowsClear={false} minWidth={140} />
            {o.record?.dateConfirmed ? <span className="t-meta muted">已确认</span> : <Button size="small" kind="quiet" title="按规则推算的日期，和中介核对后点这里" onClick={() => store.confirmDue(o)}>确认日期</Button>}</span>
          <span className="v4-label">找谁办</span><span className="col gap4 u-min-width-0"><SelectField<string> minWidth={0} ariaLabel="中介" placeholder="选择中介" value={party?.id ?? ""} options={store.data.parties.map((p) => [p.id, p.name] as [string, string])} onChange={(id) => { store.setObligationParty(o, id); }} />
            {contact && <button type="button" className="link t-meta u-text-align-left" title="复制邮箱" disabled={!contact.email} onClick={() => void platform().copyText(contact.email).then(() => store.showToast("邮箱已复制。"), () => store.setError("没能复制，请重试。"))}>{contact.name}{contact.email ? ` · ${contact.email}` : ""}</button>}</span>
          {u && <><span className="v4-label">联系</span><span className="col"><b>{D.short(u.since)}已联系{sent.length > 1 ? `，共 ${sent.length} 次` : ""}</b><span className={`t-meta ${u.needsFollowUp ? "amber-text" : "muted"}`}>{u.needsFollowUp ? `${u.days} 天没有回复，该跟进了` : `没有回复的话，${D.long(u.due)}跟进`}</span></span></>}
        </div>
        <div className="col gap10 due-sec">
          {unsaved ? <SaveAgain onSaved={() => setUnsaved(false)} /> : !resting ? <DraftEditor keys={[o.key]} purpose={u ? "followUp" : "handoff"} rows={7} onUnsaved={() => setUnsaved(true)} /> : <Button size="small" kind="quiet" icon="paperplane" className="v6-early" onClick={() => setEarly(true)}>现在就跟进</Button>}
          <PastDrafts obligationKey={o.key} />
          {!u && siblings.length > 0 && <button type="button" className="link nav t-meta u-text-align-left" onClick={() => setTogether([o.key, ...siblings.map((x) => x.key)])}>{party!.name} 90 天内还有 {siblings.length} 件没联系，一起写 ›</button>}
        </div>
      </div>
      <div className="row gap8 due-detail-actions">
        <span className="t-meta muted grow">办妥了再标完成</span>
        <ActionMenu title="完成…" align="end" entries={[
          ...(renewal ? [item(`上传新${store.docType(renewal)?.name ?? "文件"}并完成…`, "square.and.arrow.up", renew)] : []),
          item("附上回执并完成…", "paperclip", () => void stageFile({ typeID: "common.receipt", owner, onArchived: (d) => onFinish(o, d) })),
          item("没有回执，直接完成", "checkmark", () => onFinish(o)),
          ...(u ? [divider, item("退回未联系", "arrow.uturn.backward", () => store.revertToPending(o))] : []),
        ]} />
        {stageNode}
      </div>
      {together && <BatchCompose keys={together} onClose={() => setTogether(null)} />}
    </section>
  );
}
