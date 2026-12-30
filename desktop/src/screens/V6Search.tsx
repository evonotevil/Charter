// 6.0 ⌘K：左边找，右边办。↑↓ 选结果，→ 进动作，← 回来，回车执行，Tab 换范围。
import { enterLabel } from "../ui/keys";
import { useEffect, useMemo, useRef, useState } from "react";
import * as D from "../domain/day";
import { contactsOf, type Company } from "../domain/models";
import { platform } from "../platform/platform";
import { useApp } from "../state/hooks";
import { EmptyArt } from "../ui/EmptyArt";
import { Icon } from "../ui/Icon";
import { Avatar, JurisdictionBadge, Modal, shortcutLabel } from "../ui/kit";
import { BatchCompose } from "./V6Compose";
import { type SearchHit, type SearchNavigation, portsOf, unfinished } from "./v6ports";
import { type Hit, type Scope, scopeLabel, scopeOrder, searchSections } from "./v6search";
import "./v6.css";

type Act = { label: string; icon: string; run: () => void; note?: string };
type Row = Hit | { kind: "recent"; id: string; title: string; sub: string; c: Company } | { kind: "action"; id: string; title: string; sub: string; act: Act };

export function V6Search({ onClose }: { onClose: () => void }) {
  const { store, router } = useApp();
  const ports = portsOf(store);
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<Scope>("all");
  const [id, setId] = useState<string | null>(null);
  const [actAt, setActAt] = useState(-1); // -1 = 光标在左边结果
  const [compose, setCompose] = useState<string[] | null>(null);
  const [said, setSaid] = useState("");
  const box = useRef<HTMLDivElement>(null), input = useRef<HTMLInputElement>(null);
  const q = query.trim();

  const leave = (fn: () => void) => () => { onClose(); setTimeout(fn, 120); };
  const swap = (fn: () => void) => () => fn(); // 打开另一个弹窗会直接替换搜索
  const copy = (t: string, what: string): Act => ({ label: `复制${what}`, icon: "doc.on.doc", run: () => void platform().copyText(t).then(() => setSaid(`已复制${what}：${t}`), () => setSaid("没能复制，请重试。")) });

  // 执行前由业务层重新核对：这条在搜索期间可能已经改名、换档案或删除
  const go = (hit: SearchHit, action: SearchNavigation, fn: () => void) => () => {
    const t = ports.target(hit, action); if (t.kind === "ready") fn(); else setSaid(t.kind === "notFound" ? "这条已经不在了，请重新搜。" : "这条刚有改动，请重新搜一次。");
  };
  const copyHit = (hit: SearchHit, field: "title" | "registrationNumber", what: string): Act => ({ label: `复制${what}`, icon: "doc.on.doc", run: () => void ports.copyHit(hit, field).then((r) => setSaid(r.kind === "copied" ? `已复制${what}。` : r.kind === "copyFailed" ? "没能复制，请重试。" : "这条刚有改动，请重新搜一次。")) });
  const companyActs = (c: Company, hit?: SearchHit): Act[] => {
    const via = (a: SearchNavigation, fn: () => void) => (hit ? go(hit, a, fn) : fn), next = store.openObligations.filter((o) => o.company.id === c.id).sort((a, b) => a.due.localeCompare(b.due)), n = next[0], lack = store.companyCounts(c).missing;
    return [
      { label: "打开公司档案", icon: "building.2", run: via("open", leave(() => router.openCompany(c.id))) },
      ...(n ? [{ label: n.rule.name, note: D.short(n.due), icon: "calendar.badge.clock", run: leave(() => router.openDue(n.key)) }] : []),
      ...(n && (ports.followUp(n)?.needsFollowUp ?? true) ? [{ label: ports.followUp(n) ? "写跟进" : "写给中介", icon: "paperplane", run: () => setCompose([n.key]) }] : []),
      ...(next.length > 1 ? [{ label: "看全部申报", note: `${next.length} 件`, icon: "calendar", run: via("filings", leave(() => router.openDue(undefined, { companyID: c.id }))) }] : []),
      ...(lack ? [{ label: "看缺件", note: `${lack} 份`, icon: "exclamationmark.triangle", run: via("missing", () => router.open({ kind: "companyItems", companyID: c.id })) }] : []),
      { label: "准备文件包", icon: "shippingbox", run: via("packet", () => router.open({ kind: "packet", companyID: c.id })) },
      { label: "看股权结构", icon: "point.3.connected.trianglepath.dotted", run: via("structure", leave(() => router.update((r) => { r.section = "structure"; r.showCalendar = false; r.selectedCompanyID = c.id; }))) },
      ...(hit ? hit.copyFields.map((f) => copyHit(hit, f, f === "title" ? "名称" : "注册编号")) : c.registrationNumber ? [copy(c.registrationNumber, "注册编号")] : []),
    ];
  };
  const foundActs = (hit: SearchHit): Act[] => {
    const name = copyHit(hit, "title", "名称");
    if (hit.kind === "company") { const c = store.company(hit.id); return c ? companyActs(c, hit) : []; }
    if (hit.kind === "person") return [{ label: "打开人员", icon: "person.2", run: go(hit, "open", leave(() => router.openPerson(hit.id))) }, name];
    if (hit.kind === "party") {
      const keys = store.openForParty(hit.id).filter((o) => !ports.followUp(o) && D.daysBetween(store.today, o.due) <= 90).map((o) => o.key), p = store.party(hit.id), mail = p && contactsOf(p)[0]?.email;
      return [{ label: "打开中介", icon: "briefcase", run: go(hit, "open", leave(() => router.openAgent(hit.id))) },
        ...(keys.length ? [{ label: "写给它", note: `90 天内 ${keys.length} 件`, icon: "paperplane", run: () => setCompose(keys) }] : []), ...(mail ? [copy(mail, "邮箱")] : []), name];
    }
    const d = store.data.documents.find((x) => x.id === hit.id); if (!d) return [];
    return [{ label: "预览文件", icon: "doc.text", run: go(hit, "open", () => router.open({ kind: "document", id: d.id })) },
      { label: "用默认应用打开", icon: "arrow.up.forward.app", run: go(hit, "open", () => void store.openDocument(d)) },
      { label: platform().os === "windows" ? "在资源管理器中显示" : "在访达中显示", icon: "folder", run: go(hit, "open", () => void store.revealDocument(d)) },
      ...(d.owner.kind === "company" && store.company(d.owner.id) ? [{ label: "打开公司档案", icon: "building.2", run: leave(() => router.openCompany(d.owner.id)) }] : []), name];
  };

  const actionsOf = (h: Row): Act[] => {
    switch (h.kind) {
      case "action": return [h.act];
      case "recent": return companyActs(h.c);
      case "filing": return [
        { label: "打开这件申报", icon: "calendar.badge.clock", run: leave(() => router.openDue(h.o.key)) },
        { label: ports.followUp(h.o) ? "写跟进" : "写给中介", icon: "paperplane", run: () => setCompose([h.o.key]) },
        { label: "打开公司档案", icon: "building.2", run: leave(() => router.openCompany(h.o.company.id)) },
      ];
      case "found": return foundActs(h.hit);
    }
  };
  const action = (title: string, icon: string, run: () => void, sub = ""): Row => ({ kind: "action", id: `x:${title}`, title, sub, act: { label: title, icon, run } });
  const commands = (): Row[] => [
    action("新建公司", "plus", swap(() => router.open({ kind: "newCompany" }))),
    action("上传文件", "square.and.arrow.up", leave(() => void router.chooseFiles(router.currentImportContext((g) => !!store.group(g))))),
    action("打开申报日历", "calendar", leave(() => router.go("due"))),
    action("邮件模板", "envelope", leave(() => router.openSettings("mailTemplates"))),
    action("提醒设置", "bell", leave(() => router.openSettings("reminders"))),
  ];
  const chosen = (k: "pinned" | "recent"): Row[] => {
    const l = ports.shortcuts(null); if (!("pinned" in l)) return [];
    return l[k].filter((x) => k === "pinned" || !l.pinned.includes(x)).flatMap((x) => { const c = store.company(x); return c ? [{ kind: "recent" as const, id: `r:${x}`, c, title: c.name, sub: [store.jurisdictionName(c.jurisdiction), c.registrationNumber].filter(Boolean).join(" · ") }] : []; });
  };
  const sections: { title: string; rows: Row[]; more?: () => void; total?: number }[] = useMemo(() => {
    if (!q) return [
      { title: "接着写", rows: unfinished(ports, null).slice(0, 3).map((d) => action(d.source.items.length > 1 ? `${d.source.items.length} 件，写给 ${d.source.recipient.partyName}` : `${d.source.items[0]?.company} · ${d.source.items[0]?.rule}`, "square.and.pencil", () => setCompose([...d.keys]), "邮件没写完")) },
      { title: "常用公司", rows: chosen("pinned") }, { title: "最近打开", rows: chosen("recent") },
      { title: "常用动作", rows: commands() },
    ].filter((s) => s.rows.length);
    const found = searchSections(store, ports, q, scope).map((s) => ({ title: scopeLabel[s.scope], rows: s.hits as Row[], total: s.total, more: s.total > s.hits.length && scope === "all" ? () => setScope(s.scope) : undefined }));
    const cmds = scope === "all" ? commands().filter((c) => c.title.includes(q)) : [];
    return cmds.length ? [...found, { title: "动作", rows: cmds }] : found;
  }, [q, scope, store.data, store.today, ports.session, store.isLoading]);
  const flat = sections.flatMap((s) => s.rows);
  const cur = flat.find((h) => h.id === id) ?? flat[0];
  const acts = cur ? actionsOf(cur) : [];
  useEffect(() => { const t = setTimeout(() => ports.prepareSearch(null), 0); return () => clearTimeout(t); }, [ports.session, store.data]);
  useEffect(() => { setActAt(-1); setSaid(""); }, [cur?.id]);
  useEffect(() => { setId(null); }, [q, scope]);
  useEffect(() => { box.current?.querySelector(`[data-hit="${CSS.escape(cur?.id ?? "")}"]`)?.scrollIntoView({ block: "nearest" }); }, [cur?.id]);

  const key = (e: React.KeyboardEvent) => {
    const caretEnd = input.current ? input.current.selectionStart === query.length && input.current.selectionEnd === query.length : true;
    const i = cur ? flat.indexOf(cur) : -1;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); const d = e.key === "ArrowDown" ? 1 : -1;
      if (actAt >= 0) setActAt(Math.min(Math.max(actAt + d, 0), acts.length - 1)); else if (flat.length) setId(flat[Math.min(Math.max(i + d, 0), flat.length - 1)].id);
    } else if (e.key === "ArrowRight" && caretEnd && actAt < 0 && acts.length > 1) { e.preventDefault(); setActAt(1); }
    else if (e.key === "ArrowLeft" && actAt >= 0) { e.preventDefault(); setActAt(-1); }
    else if (e.key === "Enter") { e.preventDefault(); acts[Math.max(actAt, 0)]?.run(); }
    else if (e.key === "Tab" && q) { e.preventDefault(); const n = scopeOrder.length; setScope(scopeOrder[(scopeOrder.indexOf(scope) + (e.shiftKey ? n - 1 : 1)) % n]); }
  };
  if (compose) return <BatchCompose keys={compose} onClose={onClose} />;
  const lead = (h: Row) => {
    const c = h.kind === "recent" ? h.c : h.kind === "found" && h.hit.kind === "company" ? store.company(h.hit.id) : undefined;
    if (c) return <JurisdictionBadge code={c.jurisdiction} size={28} />;
    if (h.kind === "found" && h.hit.kind === "person") return <Avatar name={h.title} size={28} />;
    return <span className="v6-hit-icon"><Icon name={h.kind === "action" ? h.act.icon : h.kind === "filing" ? "calendar.badge.clock" : h.kind === "found" && h.hit.kind === "document" ? "doc.text" : "briefcase"} size={15} /></span>;
  };
  // 名称里看不出为什么命中时说明一句
  const why = (h: Row) => { if (h.kind !== "found") return ""; const m = h.hit.matchedFields; return m.includes("title") || m.includes("identifier") || m.includes("subtitle") ? (h.hit.sameName ? "有同名" : "") : m.includes("alias") ? (h.hit.kind === "document" ? "文件名" : "别名或曾用名") : m.includes("context") ? "相关信息" : ""; };
  const reading = store.isLoading || store.loadFailed;
  return (
    <Modal onClose={onClose} ariaLabel="搜索" dismissOnBackdrop>
      <div className="sheet v6-search" onKeyDown={key}>
        <div className="row gap10 v6-search-bar"><Icon name="magnifyingglass" size={18} className="muted" />
          <input ref={input} autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="公司、申报、文件、人员或中介" role="combobox" aria-expanded aria-controls="v6-hits" aria-activedescendant={cur ? `hit-${cur.id}` : undefined} aria-label="搜索" />
          {query && <button type="button" className="icon-btn" aria-label="清空" onClick={() => { setQuery(""); input.current?.focus(); }}><Icon name="xmark" size={14} /></button>}</div>
        {q && <div className="row gap6 v6-scopes" role="group" aria-label="搜索范围">{scopeOrder.map((s) => <button key={s} type="button" tabIndex={-1} className={`choice-chip ${scope === s ? "on" : ""}`} aria-pressed={scope === s} onClick={() => { setScope(s); input.current?.focus(); }}>{scopeLabel[s]}</button>)}</div>}
        <div className="v6-search-body">
          {reading && !flat.length ? <div className="col v6-search-none muted" role="status">正在读取档案…</div> : !flat.length ? <div className="col v6-search-none"><EmptyArt name="magnifier" /><b>没有找到“{q}”</b><span className="t-meta muted">{scope === "all" ? "可以试试注册编号、曾用名或文件类型。" : `只搜了${scopeLabel[scope]}。`}</span>{scope !== "all" && <button type="button" className="link" onClick={() => setScope("all")}>搜全部</button>}</div> : <>
            <div ref={box} id="v6-hits" className="v6-hits" role="listbox" aria-label="搜索结果">{sections.map((s) => <div key={s.title} role="group" aria-label={s.title}>
              <div className="row v6-hit-head"><span className="t-label grow">{s.title}</span>{s.more && <button type="button" tabIndex={-1} className="link t-meta" onClick={s.more}>全部 {s.total} 条</button>}</div>
              {s.rows.map((h) => <button key={h.id} id={`hit-${h.id}`} data-hit={h.id} type="button" tabIndex={-1} role="option" aria-selected={h === cur} className={`v6-hit ${h === cur ? "on" : ""}`} onMouseMove={() => { if (h !== cur) setId(h.id); }} onClick={() => actionsOf(h)[0]?.run()}>
                {lead(h)}<span className="col grow u-min-width-0"><span className="t-row ellipsis">{h.title}</span>{h.sub && <span className="t-meta muted ellipsis">{h.sub}</span>}</span>{why(h) && <span className="t-small muted v6-why">{why(h)}</span>}</button>)}</div>)}</div>
            {cur && cur.kind !== "action" && <div className="col v6-acts" role="group" aria-label={`${cur.title} 的动作`}><span className="t-label ellipsis" title={cur.title}>{cur.title}</span>
              {acts.map((a, i) => <button key={a.label} type="button" tabIndex={-1} className={`v6-act ${i === Math.max(actAt, 0) ? "on" : ""} ${actAt >= 0 ? "live" : ""}`} onClick={a.run}><Icon name={a.icon} size={15} /><span className="grow ellipsis">{a.label}</span>{a.note && <span className="t-meta muted">{a.note}</span>}{i === Math.max(actAt, 0) && <kbd>{enterLabel()}</kbd>}</button>)}</div>}
          </>}
        </div>
        <div className="row gap12 v6-search-foot t-meta muted"><span role="status" className="grow ellipsis">{said || (cur && cur.kind !== "action" ? `↑↓ 选择　→ 更多动作　${enterLabel()} 执行` : `↑↓ 选择　${enterLabel()} 执行`)}</span>{q && <span>Tab 换范围</span>}<span>{shortcutLabel("K")} 随时打开</span></div>
      </div>
    </Modal>
  );
}
