// 6.0 公司总览：先处理的事、没写完的邮件和常用公司在上，公司表在下。数字点开就是对应的列表。
import { cmdKey } from "../ui/keys";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import * as D from "../domain/day";
import type { Company } from "../domain/models";
import type { Obligation } from "../domain/engine";
import { platform } from "../platform/platform";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { ActionMenu, Button, Card, EmptyStateView, JurisdictionBadge, PageHeader, Pill, StickyBar, hasActiveModal, item, shortcutLabel, useContextMenu, useProgressive } from "../ui/kit";
import { DropTarget } from "../ui/drop";
import { CompaniesView, GroupFilter } from "./Companies";
import { CompanyPage } from "./CompanyPage";
import { BatchCompose } from "./V6Compose";
import { type Draft, type DraftHandle, type WorkQueue, portsOf, unfinished } from "./v6ports";
import { type QueueLine, batchHint, describe } from "./v6queue";
import { type HomeChip, viewMemory } from "./v6view";
import "./v6.css";

export function V6Companies() {
  const { store, router } = useApp();
  const c = router.companyOpen && router.selectedCompanyID ? store.company(router.selectedCompanyID) : undefined;
  useEffect(() => { if (c) portsOf(store).updateShortcut(c.id, "visit"); }, [c?.id]); // 真正打开了公司才算一次
  if (c) return <CompanyPage key={c.id} company={c} />;
  if (!store.data.companies.length) return <CompaniesView />; // 空档案沿用 5.6 的起步页
  const q = portsOf(store).queue(router.groupFilter);
  if (q.kind === "ready") return <Workbench q={q} />;
  // 品牌已经不在时不能悄悄换成全部公司
  return <div className="page"><div className="page-inner"><PageHeader title="公司总览" />{q.kind === "invalidScope"
    ? <EmptyStateView symbol="building.2" title="这个品牌已经不在了" message="可能刚被删除或合并。" actionTitle="看全部公司" action={() => router.set("groupFilter", null)} />
    : <p className="muted" role="status">正在读取档案…</p>}</div></div>;
}

const chipLabel: Record<Exclude<HomeChip, "">, string> = { overdue: "逾期", dueSoon: "30 天内", followUp: "该跟进", waiting: "等回复", expiredFile: "文件过期", missingCompanies: "缺件" };

function Workbench({ q }: { q: WorkQueue }) {
  const { store, router } = useApp();
  const ports = portsOf(store), mem = viewMemory(store);
  const group = router.groupFilter;
  const [chip, setChip] = useState<HomeChip>(mem.home?.chip ?? "");
  const [query, setQuery] = useState(mem.home?.query ?? "");
  const [open, setOpen] = useState(!q.collapsed);
  const [more, setMore] = useState(false);
  const [compose, setCompose] = useState<string[] | null>(null);
  const page = useRef<HTMLDivElement>(null), search = useRef<HTMLInputElement>(null);
  const [, tick] = useState(0);
  const hint = batchHint(store, q.items);
  const drafts = unfinished(ports, group);
  const ids = (k: Exclude<HomeChip, "">) => new Set(q.rows[k].map((r) => r.companyID));
  const inChip = chip ? ids(chip) : null;
  const scope = store.companyIDsForFilter(group);

  const view = useRef({ chip, query }); view.current = { chip, query };
  const top = useRef(mem.home?.scroll ?? 0);
  useLayoutEffect(() => { if (page.current) page.current.scrollTop = top.current; return () => { mem.home = { ...view.current, scroll: top.current }; }; }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (!hasActiveModal() && cmdKey(e) && e.key.toLowerCase() === "f") { e.preventDefault(); search.current?.focus(); search.current?.select(); } };
    window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h);
  }, []);
  // 条件归零后自动回到全部，不留下一张空表
  useEffect(() => { if (chip && !q.counts[chip]) setChip(""); }, [chip, chip && q.counts[chip]]);

  const next = useMemo(() => { const m = new Map<string, Obligation>(); for (const o of store.openObligations) { const p = m.get(o.company.id); if (!p || o.due < p.due) m.set(o.company.id, o); } return m; }, [store.data, store.today]);
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const rows = store.data.companies.filter((c) => (!scope || scope.has(c.id)) && (!inChip || inChip.has(c.id))
    && words.every((w) => [c.name, ...c.formerNames, ...c.aliases, c.registrationNumber, store.jurisdictionName(c.jurisdiction)].join(" ").toLowerCase().includes(w)))
    .sort((a, b) => (next.get(a.id)?.due ?? "9999").localeCompare(next.get(b.id)?.due ?? "9999") || a.name.localeCompare(b.name, "zh"));
  const total = store.data.companies.filter((c) => !scope || scope.has(c.id)).length;
  const prog = useProgressive(rows.length, `${query}|${chip}|${group ?? ""}`);

  const shown = (more ? q.items.slice(0, 8) : q.preview).map((r) => describe(store, r)).filter((l): l is QueueLine => !!l), rest = q.items.length - shown.length;
  const go = (i: QueueLine) => { if (i.obligation) router.openDue(i.obligation.key); else if (i.documentID) router.open({ kind: "document", id: i.documentID }); };
  const toggle = () => { ports.setCollapsed(open); setOpen(!open); };
  const quick = ports.shortcuts(group), known = (l: string[]) => l.map((id) => store.company(id)).filter((c): c is Company => !!c);
  const pins = "pinned" in quick ? known(quick.pinned) : [], recent = "recent" in quick ? known(quick.recent).filter((c) => !pins.includes(c)).slice(0, 4) : [];
  const shortcut = (id: string, action: "pin" | "unpin" | "forget") => { ports.updateShortcut(id, action); tick((n) => n + 1); };
  const resume = (d: DraftHandle) => {
    const s = ports.drafts.validate(d);
    if (s.kind === "conflict") { store.showToast("这封草稿已经不在了。"); tick((n) => n + 1); } else if (d.keys.length === 1) router.openDue(d.keys[0]); else setCompose([...d.keys]);
  };
  const cont = drafts.length > 0 || recent.length > 0 || pins.length > 0;
  const groupObj = group ? store.group(group) : undefined;

  return (
    <DropTarget className="u-flex-1 u-min-height-0 u-display-flex u-flex-direction-column" message={groupObj && `松开即可归档到 ${groupObj.name}`} onDrop={groupObj ? (paths) => router.startImport(paths, { kind: "group", id: groupObj.id }) : undefined}>
      <div className="page" ref={page} onScroll={(e) => { if (e.target === e.currentTarget) top.current = e.currentTarget.scrollTop; }}><div className="page-inner v6-home">
        <PageHeader title="公司总览" subtitle={`${total} 家公司`}>
          <Button kind="primary" icon="plus" title={`新建公司（${shortcutLabel("N")}）`} onClick={() => router.open(groupObj ? { kind: "newCompanyInGroup", group: groupObj.id } : { kind: "newCompany" })}>新建公司</Button>
        </PageHeader>
        {!q.items.length ? <p className="v6-calm muted"><Icon name="checkmark.circle" size={16} />没有要先处理的事{q.counts.waiting ? `，${q.counts.waiting} 件在等回复` : ""}。</p> : null}
        {(q.items.length > 0 || cont) && <div className={`v6-top ${q.items.length && cont ? "" : "one"}`}>
          {q.items.length > 0 && <section className="card v6-todo" aria-label="先处理这些">
            <div className="row gap8"><h2 className="t-card grow">先处理这些</h2><span className="t-meta muted">{q.items.length} 件{q.counts.waiting ? `，另有 ${q.counts.waiting} 件在等回复` : ""}</span>
              <button type="button" className="icon-btn" aria-expanded={open} aria-label={open ? "收起" : "展开"} title={open ? "收起" : "展开"} onClick={toggle}><Icon name={open ? "chevron.up" : "chevron.down"} size={15} /></button></div>
            {open && <>
              <div role="list">{shown.map((i) => (
                <div key={i.id} role="listitem" className="v6-todo-row">
                  <button type="button" className="v6-todo-main" onClick={() => go(i)}><span className="v6-badge"><Pill text={i.badge} kind={i.tone} /></span><span className="col u-min-width-0"><span className="t-row ellipsis">{i.title}</span><span className="t-meta muted ellipsis">{i.sub}</span></span></button>
                  {i.canWrite && <Button size="small" onClick={() => setCompose([i.obligation!.key])}>{i.follow ? "写跟进" : "写给中介"}</Button>}
                </div>))}</div>
              <div className="row gap8 wrap">{rest > 0 && !more && <Button size="small" kind="quiet" onClick={() => setMore(true)}>还有 {rest} 件</Button>}{more && <Button size="small" kind="quiet" onClick={() => setMore(false)}>只看前 3 件</Button>}
                {more && rest > 0 && <Button size="small" kind="quiet" onClick={() => router.go("due")}>去日历看全部</Button>}<span className="spacer" />
                {hint && <Button size="small" kind="quiet" icon="paperplane" onClick={() => setCompose(hint.keys)}>{hint.name} 的 {hint.keys.length} 件一起写</Button>}</div>
            </>}
          </section>}
          {cont && <section className="card v6-continue" aria-label="继续">
            {drafts.length > 0 && <><h2 className="t-card">接着写</h2>{drafts.slice(0, 3).map((d) => <DraftRow key={JSON.stringify([d.keys, d.channel, d.purpose])} d={d} onOpen={() => resume(d)} />)}</>}
            <CompanyChips title="常用" list={pins} pinned onChange={shortcut} /><CompanyChips title="最近打开" list={recent} onChange={shortcut} />
          </section>}
        </div>}
        <StickyBar label="筛选公司" headFor=".v6-companies table">
          <div className="col gap8">
            <GroupFilter><label className="search u-width-240px" title={`在表里找（${shortcutLabel("F")}）`}><Icon name="magnifyingglass" size={14} /><input ref={search} className="field" value={query} onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); } else if (e.key === "Enter" && !e.nativeEvent.isComposing && rows[0]) router.openCompany(rows[0].id); }} placeholder="公司、编号或法域" /></label></GroupFilter>
            <div className="row gap6 wrap" role="group" aria-label="按状态筛选">{(Object.keys(chipLabel) as Exclude<HomeChip, "">[]).filter((k) => q.counts[k]).map((k) => (
              <button key={k} type="button" className={`choice-chip ${chip === k ? "on" : ""}`} aria-pressed={chip === k} title={`${ids(k).size} 家公司`} onClick={() => setChip(chip === k ? "" : k)}>{chipLabel[k]} {k === "missingCompanies" ? `${q.counts[k]} 家` : `${q.counts[k]} 件`}</button>))}</div>
          </div>
        </StickyBar>
        <Card flush className="tour-companies v6-companies"><div className="u-overflow-x-auto"><table className="table">
          <thead><tr><th>公司</th><th>下一项申报</th><th>常备文件</th><th>中介</th><th aria-label="操作" /></tr></thead>
          <tbody>{rows.slice(0, prog.limit).map((c) => <CompanyRow key={c.id} c={c} next={next.get(c.id)} onWrite={(k) => setCompose([k])} pinned={pins.includes(c)} onPin={() => shortcut(c.id, pins.includes(c) ? "unpin" : "pin")} />)}</tbody>
        </table>{prog.sentinel}
          {!rows.length && <EmptyStateView symbol="magnifyingglass" art="magnifier" title={query ? `没有找到“${query}”` : "没有符合的公司"} message="换个关键词，或清除筛选。" actionTitle="清除筛选" action={() => { setQuery(""); setChip(""); router.set("groupFilter", null); }} />}</div>
          <div className="tfoot"><span>{rows.length === total ? `${total} 家` : `${rows.length} / ${total} 家`}{chip ? `，${chipLabel[chip]}` : ""}</span>{chip && <button type="button" className="link" onClick={() => setChip("")}>看全部</button>}</div>
        </Card>
      </div></div>
      {compose && <BatchCompose keys={compose} onClose={() => setCompose(null)} />}
    </DropTarget>
  );
}

function DraftRow({ d, onOpen }: { d: Draft; onOpen: () => void }) {
  const one = d.source.items[0], many = d.source.items.length > 1;
  return <button type="button" className="v6-draft-row" onClick={onOpen}><span className="col grow u-min-width-0"><span className="t-row ellipsis">{many ? `${d.source.items.length} 件，写给 ${d.source.recipient.partyName}` : `${one?.company} · ${one?.rule}`}</span>
    <span className="t-meta muted ellipsis">{d.purpose === "followUp" ? "跟进" : "交办"}{d.channel === "email" ? "邮件" : "消息"}没写完</span></span><Icon name="chevron.right" size={14} /></button>;
}

function CompanyChips({ title, list, pinned, onChange }: { title: string; list: Company[]; pinned?: boolean; onChange: (id: string, a: "pin" | "unpin" | "forget") => void }) {
  const { router } = useApp(), ctx = useContextMenu();
  if (!list.length) return null;
  return <div className="col gap6"><span className="t-label">{title}</span><div className="row gap6 wrap">{list.map((c) => <button key={c.id} type="button" className="choice-chip v6-company-chip" title={c.name} onClick={() => router.openCompany(c.id)} onContextMenu={(e) => ctx.open(e, pinned ? [item("从常用移除", "xmark", () => onChange(c.id, "unpin"))] : [item("放到常用", "plus", () => onChange(c.id, "pin")), item("从最近移除", "xmark", () => onChange(c.id, "forget"))])}><JurisdictionBadge code={c.jurisdiction} size={18} /><span className="ellipsis">{c.name}</span></button>)}</div>{ctx.node}</div>;
}

function CompanyRow({ c, next, onWrite, pinned, onPin }: { c: Company; next?: Obligation; onWrite: (key: string) => void; pinned: boolean; onPin: () => void }) {
  const { store, router } = useApp();
  const ctx = useContextMenu(), ports = portsOf(store);
  const left = next ? D.daysBetween(store.today, next.due) : 0, u = next && ports.followUp(next);
  const counts = store.companyCounts(c), missing = counts.missing;
  const copy = (t: string, what: string) => void platform().copyText(t).then(() => store.showToast(`${what}已复制。`), () => store.setError("没能复制，请重试。"));
  const menu = [
    ...(next && !(u && !u.needsFollowUp) ? [item(u ? "写跟进" : "写给中介", "paperplane", () => onWrite(next.key))] : []),
    item(pinned ? "从常用移除" : "放到常用", pinned ? "xmark" : "plus", onPin),
    item("准备文件包…", "shippingbox", () => router.open({ kind: "packet", companyID: c.id })),
    item("上传文件…", "square.and.arrow.up", () => void router.chooseFiles({ kind: "company", id: c.id })),
    item("在股权结构中查看", "point.3.connected.trianglepath.dotted", () => router.update((r) => { r.section = "structure"; r.selectedCompanyID = c.id; })),
    item("复制注册编号", "doc.on.doc", () => copy(c.registrationNumber, "注册编号"), { disabled: !c.registrationNumber }),
    item("复制注册地址", "doc.on.doc", () => copy(c.registeredAddress, "注册地址"), { disabled: !c.registeredAddress }),
  ];
  return (
    <tr className="click company-row" onClick={() => router.openCompany(c.id)} onContextMenu={(e) => ctx.open(e, menu)}>
      <td><button type="button" className="row gap12 company-row-open" title={c.name} onClick={(e) => { e.stopPropagation(); router.openCompany(c.id); }}><JurisdictionBadge code={c.jurisdiction} size={34} /><span className="col u-min-width-0"><span className="t-row name-2">{c.name}</span>
        <span className="t-meta muted row gap6">{store.groupsContaining(c.id).map((g) => <span key={g.id} className="gdot" style={{ background: store.brandColor(g) }} title={g.name} />)}{store.jurisdictionName(c.jurisdiction)}{c.registrationNumber ? `  ${c.registrationNumber}` : ""}</span></span></button></td>
      <td>{next ? <button type="button" className="v6-cell" title="打开这件申报" onClick={(e) => { e.stopPropagation(); router.openDue(next.key); }}><span className="t-row ellipsis">{next.rule.name}</span>
        <span className={`t-meta num ${left < 0 ? "red-text" : left <= 30 ? "amber-text" : "muted"}`}>{D.short(next.due)} · {left < 0 ? `逾期 ${-left} 天` : left ? `${left} 天后` : "今天"}{u ? (u.needsFollowUp ? " · 该跟进" : " · 等回复") : ""}</span></button> : <span className="muted">—</span>}</td>
      <td>{counts.total ? <Pill text={missing ? `缺 ${missing} 份 · ${counts.held}/${counts.total}` : `齐全 · ${counts.total} 份`} kind={missing ? "warn" : "neutral"} /> : <span className="muted">—</span>}</td>
      <td><span className="t-meta muted ellipsis v6-agent">{store.party(c.defaultPartyID)?.name ?? "—"}</span></td>
      <td className="v6-row-actions" onClick={(e) => e.stopPropagation()}><ActionMenu icon="ellipsis" kind="quiet" size="small" align="end" showsChevron={false} ariaLabel={`${c.name} 的操作`} entries={menu} />{ctx.node}</td>
    </tr>
  );
}
