// Charter 4 公司页：一页两栏。左：基本信息、股东、董事和高管、变更历史；右：到期事项、档案清单、默认中介。
// 字段直接改，改动自动记入变更历史；涉及申报义务的变更会自动出现在到期里。拖入文件直接归档。

import { DeleteCompanySheet } from "./DeleteCompanySheet";
import { PreviewPager } from "../ui/PreviewPager";
import { SendRecords } from "./SendRecords";
import { TicketStub } from "../ui/TicketStub";
import { useEffect, useRef, useState, type ReactNode } from "react";
import * as D from "../domain/day";
import { type Appointment, type ArchiveItem, type Company, type NodeRef, archiveItemName, companyStatusLabel, companyStatuses, completeness, contactsOf, documentLabel, hasFile, inView, ref } from "../domain/models";
import { expiryLabel, percentLabel } from "../domain/engine";
import { useApp } from "../state/hooks";
import { quickArchive } from "../state/actions";
import { platform } from "../platform/platform";
import { Icon } from "../ui/Icon";
import { ActionMenu, Avatar, Button, Card as KitCard, DateField, JurisdictionBadge, PageHeader, Pill, Popover, PopoverRow, ProgressTrack, SelectField, Tabs, TextField, divider, item } from "../ui/kit";
import { shortcutLabel } from "../ui/kit";
import { badgeText, Modal, SheetScaffold } from "../ui/kit";
import { DropTarget } from "../ui/drop";
import { InlineText } from "./Agents";
import { GroupAdjustSheet, ShareChangeSheet } from "./HoldingEdit";
import { Note } from "../ui/kit";
import type { Obligation } from "../domain/engine";
import { FilingDeadlinePill, leftText } from "./InfoCard";
import "./layout557.css";
import { RecognizingChip, UploadProgress, useStageFile } from "./common";
import { useListMotion } from "../ui/motion";
import { EntrySheet, ProvenanceLine, VerifyChip } from "./Trust";
import { CompanyChips } from "./PropChips";
import { ExtraTags, StatusTag } from "./Status";
import { EvidenceList } from "./Evidence";
import { CompanyNeedsSheet, itemStatus } from "./Scope";
import { roleByID, roleCategoryLabel, roleLabel, rolesFor } from "../domain/roles";
import { companyTint } from "../ui/uistyle";

const tabNames = ["概览", "人员与持股", "文件", "申报", "变更历史"] as const;

export function CompanyPage({ company: c }: { company: Company }) {
  const { store, router } = useApp();
  const [startStage, stageNode] = useStageFile();
  const unv = store.unverified.filter((x) => x.item.companyID === c.id).length;
  const [busy, setBusy] = useState(0);
  const [deleting, setDeleting] = useState(false);
  const tab = Math.min(router.companyTab, tabNames.length - 1);
  useEffect(() => {
    const focus = router.evidenceRecordFocus;
    if (tab !== 1 || !focus) return;
    const frame = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(`[data-evidence-record="${focus.target}:${CSS.escape(focus.id)}"]`);
      row?.scrollIntoView({ behavior: "smooth", block: "center" });
      row?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab, router.evidenceRecordFocus?.target, router.evidenceRecordFocus?.id]);
  const cnt = store.companyCounts(c);
  const dues = store.openObligations.filter((o) => o.company.id === c.id);
  const people = new Set(store.officers(c.id).map((a) => a.personID)).size + store.directShareholders(c.id).length;
  const history = store.data.changes.filter((x) => x.companyID === c.id).length;
  const onDrop = async (paths: string[]) => {
    setBusy(paths.length);
    let left: string[] = [];
    try { left = await quickArchive(store, paths, c.id); } finally { setBusy(0); }
    const archived = paths.length - left.length;
    if (archived > 0) store.showToast(`已归档 ${archived} 份到 ${c.name}${left.length ? `，${left.length} 份需要你确认` : ""}。`);
    if (left.length === 1) void startStage({ owner: ref("company", c.id), path: left[0] });
    else if (left.length > 1) router.startImport(left, { kind: "company", id: c.id });
  };
  // beta.13：滚过页头后冻结，并切换成紧凑样式（背景、阴影、字号有过渡）。
  const pageRef = useRef<HTMLDivElement>(null), sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // beta.14：吸顶后面包屑看不见，也不能被 Tab 到
  useEffect(() => { const el = pageRef.current?.querySelector(".page-head .crumb") as HTMLElement | null; if (el) { if (stuck) el.setAttribute("inert", ""); else el.removeAttribute("inert"); }
    // beta.16：吸顶时标题字号变小，公司名输入框按新字号重新撑高
    const ta = pageRef.current?.querySelector<HTMLTextAreaElement>(".page-head h1 textarea");
    const fit = () => { if (ta) { ta.style.height = "auto"; ta.style.height = `${ta.scrollHeight}px`; } };
    requestAnimationFrame(fit); const t = window.setTimeout(fit, 320); return () => window.clearTimeout(t); }, [stuck]);
  useEffect(() => {
    const root = pageRef.current, el = sentinelRef.current;
    if (!root || !el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting), { root, threshold: 0 });
    io.observe(el); return () => io.disconnect();
  }, []);
  const gs = store.groupsContaining(c.id);
  const facts = [store.jurisdictionName(c.jurisdiction), c.entityForm, c.registrationNumber].filter(Boolean).join(" · ");
  const upload = (typeID?: string) => void startStage({ owner: ref("company", c.id), typeID });
  return (
    <DropTarget className="u-flex-1 u-min-height-0 u-display-flex u-flex-direction-column" message={`松开即可归档到 ${c.name}`} onDrop={(p) => void onDrop(p)}>
      <div className={`page company-page ${stuck ? "is-stuck" : ""}`} ref={pageRef}><div className="page-inner">
        <div ref={sentinelRef} className="stick-sentinel" aria-hidden="true" />
        <PageHeader crumb={<><button onClick={() => router.go("companies")}>公司总览</button><Icon name="chevron.right" size={10} />{gs.length ? gs.map((g) => g.name).join("、") : store.jurisdictionName(c.jurisdiction)}</>}
          title={<span className="row gap14 u-min-width-0"><span className="u-display-inline-flex cp-emblem" aria-hidden="true"><JurisdictionBadge code={c.jurisdiction} size={44} tint={companyTint(store, c.id)} /></span>
            <InlineText className={c.name.length > 24 ? "u-font-inherit cp-name-long" : "u-font-inherit"} wrap value={c.name} label="公司名称" onCommit={(v) => v.trim() && store.editCompanyField(c, "name", v.trim(), "公司名称")} /></span>}
          subtitle={<span className="facts-line"><CompanyChips c={c} />
            <span className="fact"><span className="muted">注册编号</span><InlineText value={c.registrationNumber} label="注册编号" placeholder="未填" className="mono" onCommit={(v) => store.editCompanyField(c, "registrationNumber", v.trim(), "注册编号")} /></span>
            <span className="fact"><span className="muted">成立</span><DateField inline ariaLabel="成立日期" value={c.incorporationDate} onChange={(d) => store.editCompanyField(c, "incorporationDate", d, "成立日期")} placeholder="未填" minWidth={0} /></span>
            <span className="fact"><span className="muted">财年截止</span><InlineText value={c.fiscalYearEnd} label="财年结束（月-日）" className="mono" onCommit={(v) => { const t = v.trim(); const m = /^(\d{2})-(\d{2})$/.exec(t); if (m && D.isRealDay(2000, +m[1], +m[2])) store.editCompanyField(c, "fiscalYearEnd", t, "财年结束日"); else if (t) store.setError("财年结束日的格式应为 月-日，例如 03-31。"); }} /></span>
            {unv > 0 && <button className="fact link" onClick={() => router.go("verify")} title="这些股权或任职还没有关联依据文件">{unv} 条没附依据文件</button>}</span>}>

          <div className="row gap10 cp-head-actions">
          <Button className="cp-head-action" onClick={() => router.open({ kind: "change", companyID: c.id })}>记一次变更</Button>
          <Button className="cp-head-action" kind="primary" icon="shippingbox" title={`准备文件包（${shortcutLabel("E", true)}）`} onClick={() => router.open({ kind: "packet", companyID: c.id })}>准备文件包</Button>
          <ActionMenu icon="ellipsis" ariaLabel="更多" align="end" showsChevron={false} entries={[
            item("上传文件…", "square.and.arrow.up", () => upload()),
            item("复制公司摘要", "doc.on.doc", () => { void platform().copyText(store.companySummary(c)); store.showToast("公司资料摘要已复制。"); }),
            item("导出全部档案…", "archivebox", () => router.open({ kind: "exportAll", companyID: c.id })),
            item("在股权结构中查看", "point.3.connected.trianglepath.dotted", () => router.update((r) => { r.section = "structure"; r.selectedCompanyID = c.id; })),
            item("更多资料（曾用名、别名、备注）…", "pencil", () => router.open({ kind: "editCompany", companyID: c.id })),
            divider,
            item("删除公司", "trash", () => setDeleting(true), { destructive: true }),
          ]} />
          </div>
        </PageHeader>
        <OnboardingChecklist c={c} onUpload={() => router.open({ kind: "onboardUpload", companyID: c.id })} />
        {/* 5.6：单页两栏，去掉摘要条和页签 */}
        <div className="company-page-grid">
          <div className="col gap24 company-main-col">
            <Officers c={c} />
            <Shareholders c={c} />
            <Archive c={c} onUpload={(typeID) => upload(typeID)} />
            <EvidenceList target="company" id={c.id} title="其他文件里的依据" />
            <SendRecords c={c} />
          </div>
          <div className="col gap24 company-side-col">
            <Dues c={c} />
            <Agent c={c} />
            <AddressCard c={c} />
            <History key={c.id} c={c} />
          </div>
        </div>
      </div></div>
      {deleting && <DeleteCompanySheet company={c} onClose={() => setDeleting(false)} onDeleted={() => {
        setDeleting(false);
        router.update((r) => { r.selectedCompanyID = null; r.companyOpen = false; });
      }} />}
      {stageNode}
      <UploadProgress count={busy} />
    </DropTarget>
  );
}

/** 5.6 建档清单：按法域模板生成，完成后自动收起；可以“稍后继续”，之后保留恢复入口。 */
function OnboardingChecklist({ c, onUpload }: { c: Company; onUpload: () => void }) {
  const { store, router } = useApp();
  const key = `onboard:dismiss:${c.id}`;
  const [dismissed, setDismissed] = useState(() => platform().prefGet(key) === "1");
  const [open, setOpen] = useState(false);
  const [needs, setNeeds] = useState(false); // rc.8（P1-3）
  const [noAgent, setNoAgent] = useState(() => platform().prefGet(`onboard:noagent:${c.id}`) === "1");
  useEffect(() => { if (!open) return; const h = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); }; window.addEventListener("keydown", h); return () => window.removeEventListener("keydown", h); }, [open]);
  const recent = D.daysBetween(c.trackingSince, store.today) <= 30;
  const agentTimer = useRef<number>();
  useEffect(() => () => window.clearTimeout(agentTimer.current), []);
  const allItems = store.archive(c);
  // rc.9：常备文件只有“需要 / 不适用或不归我保管”；完成 = 需要的都已上传
  const needItems = allItems.filter((i) => i.custody !== "na");
  const mineMissing = needItems.filter((i) => !hasFile(i.state));
  const hasTemplate = store.templateItems(c.jurisdiction).length > 0;
  // beta.14：确认过任意一件就算完成；不再随“下一件”变化而重新变成未完成
  const companyObs = store.openObligations.filter((o) => o.company.id === c.id).sort((a, b) => (a.due < b.due ? -1 : 1));
  const confirmedRec = store.data.records.filter((r) => r.companyID === c.id && r.dateConfirmed).sort((a, b) => (a.dueDate < b.dueDate ? -1 : 1))[0];
  const anyConfirmed = !!confirmedRec;
  const confirmedName = confirmedRec ? store.data.library.rules.find((r) => r.id === confirmedRec.ruleID)?.name ?? "申报" : "";
  const next = companyObs.find((o) => !o.record?.dateConfirmed) ?? companyObs[0];
  const steps: { title: string; meta: string; done: boolean; action?: [string, () => void]; alt?: [string, () => void]; filing?: typeof next }[] = hasTemplate ? [
    { title: "董事和高管", meta: store.officers(c.id).length ? `已录入 ${store.officers(c.id).length} 项任职` : "录入董事、公司秘书等", done: store.officers(c.id).length > 0, action: ["添加", () => router.open({ kind: "change", companyID: c.id })] },
    { title: `常备文件 · 已有 ${needItems.length - mineMissing.length}/${needItems.length}`, meta: mineMissing.length ? `还缺：${mineMissing.slice(0, 3).map((i) => archiveItemName(i)).join("、")}${mineMissing.length > 3 ? ` 等 ${mineMissing.length} 项` : ""}` : needItems.length ? "需要的都已上传" : "这家公司没有需要的常备文件", done: !mineMissing.length, action: ["上传", onUpload] },
    { title: "确认首次申报日期", filing: !confirmedRec && next ? next : undefined, meta: confirmedRec ? `已确认：${confirmedName} · ${confirmedRec.overrideDue ?? confirmedRec.dueDate}${confirmedRec.status === "done" || confirmedRec.completedOn ? "（已完成）" : ""}` : next ? `按规则推算，${next.rule.name}第一次要在下面这天前办好。和中介或注册文件核对后确认，之后就按这个日期提醒。` : "这个法域没有申报规则", done: !next || anyConfirmed || !!next.record?.dateConfirmed },
    { title: "默认中介", meta: c.defaultPartyID ? store.party(c.defaultPartyID)?.name ?? "" : noAgent ? "已选择暂不设置" : "申报默认交给谁，之后每件事可以另选", done: !!c.defaultPartyID || noAgent,
      action: ["指定", () => {
        // beta.13：直接打开中介选择，不只是滚过去
        const el = document.querySelector(".overview-agent button.select") as HTMLElement | null;
        if (!el) return;
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
        window.clearTimeout(agentTimer.current);
        if (reduce) { el.focus(); el.click(); }
        else agentTimer.current = window.setTimeout(() => { if (el.isConnected) { el.focus(); el.click(); } }, 320);
      }],
      alt: ["暂不设置", () => { platform().prefSet(`onboard:noagent:${c.id}`, "1"); setNoAgent(true); }] },
  ] : [
    { title: "补法域模板", meta: `${store.jurisdictionName(c.jurisdiction)}还没有常备文件和申报规则，补好后同法域的公司自动沿用`, done: false, action: ["补模板", () => { router.archiveScope = c.jurisdiction; router.openSettings("archiveItems"); }] },
    { title: "董事和高管", meta: store.officers(c.id).length ? `已录入 ${store.officers(c.id).length} 项任职` : "录入董事、公司秘书等", done: store.officers(c.id).length > 0, action: ["添加", () => router.open({ kind: "change", companyID: c.id })] },
  ];
  const done = steps.filter((x) => x.done).length;
  // beta.13：最后一步完成的那一刻，放一个简短的完成动效
  const prevDone = useRef(done);
  const [celebrate, setCelebrate] = useState(false);
  useEffect(() => {
    if (prevDone.current < steps.length && done === steps.length) { setCelebrate(true); setOpen(false); const t = setTimeout(() => setCelebrate(false), 2200); prevDone.current = done; return () => clearTimeout(t); }
    prevDone.current = done;
  }, [done, steps.length]);
  if (!recent) return null;
  if (celebrate) return (
    <div className="ob-celebrate" role="status">
      <span className="ob-burst" aria-hidden="true">{Array.from({ length: 10 }, (_, i) => <i key={i} style={{ ["--a" as string]: `${i * 36}deg` }} />)}</span>
      <span className="ob-emblem"><Icon name="checkmark" size={26} strokeWidth={3.5} /></span>
      <b>建档完成</b><span className="t-meta muted">{c.name} 的基本资料都齐了。</span>
    </div>
  );
  if (done === steps.length) return null;
  const firstTodo = steps.findIndex((x) => !x.done);
  const overdue = store.openObligations.filter((o) => o.company.id === c.id && o.due < store.today);
  // beta.10：“稍后继续”后不消失，留一个安静的恢复入口。
  if (dismissed && !open) return (
    <div className="onboard-resume-row"><button className="onboard-resume" onClick={() => setOpen(true)}>建档 {done} / {steps.length} · 继续</button></div>
  );
  return (
    <section className="onboard-brief col gap8" aria-label="建档进度">
      {/* beta.20 Notice（Figma R6·A）：逾期与建档进度拆成两条，带容器；只露一个次要按钮，关闭进 … */}
      {overdue.length > 0 && <Note tone="bad" action={<Button size="small" onClick={() => router.go("due")}>去申报日历</Button>}>
        <b>{overdue[0].rule.name}逾期 {D.daysBetween(overdue[0].due, store.today)} 天{overdue.length > 1 ? `，另有 ${overdue.length - 1} 项逾期` : ""}</b></Note>}
      <Note tone="neutral" icon="list.bullet.rectangle" action={<span className="row gap4 note-action">
        <Button size="small" onClick={() => setOpen(true)}>继续建档</Button>
        {!dismissed && <ActionMenu icon="ellipsis" ariaLabel="建档提示的更多操作" size="small" kind="quiet" showsChevron={false} align="end" entries={[
          item("关闭提示（之后可从“建档 N/M”继续）", "xmark", () => { platform().prefSet(key, "1"); setDismissed(true); }),
        ]} />}</span>}>
        <span>建档还差 {steps.length - done} 步{firstTodo >= 0 ? ` · 下一步：${steps[firstTodo].title.split(" · ")[0]}` : ""}</span></Note>
      {needs && <CompanyNeedsSheet companyID={c.id} onClose={() => setNeeds(false)} />}
      {open && <Modal onClose={() => setOpen(false)}>
        <SheetScaffold title="建档清单" context={<><JurisdictionBadge code={c.jurisdiction} size={22} /><span>{c.name}</span></>} subtitle={`已完成 ${done}/${steps.length}`} width={600} onCloseButton={() => setOpen(false)}
          leading={<Button kind="quiet" size="small" onClick={() => setNeeds(true)}>设置需要哪些材料…</Button>}
          trailing={<Button onClick={() => setOpen(false)}>{done === steps.length ? "完成" : "关闭"}</Button>}>
          <div className="ob-list">
            {steps.map((x, i) => (
              <div key={x.title} className={`ob-row ${x.done ? "done" : i === firstTodo ? "current" : ""}`}>
                <span className={`ob-mark ${x.done ? "on" : ""}`}>{x.done ? <Icon name="checkmark" size={11} strokeWidth={3.5} /> : i + 1}</span>
                <span className="col grow u-min-width-0"><b>{x.title}</b><span className="t-meta muted">{x.meta}</span>
                  {/* beta.17：首次申报日期就地确认，不再跳去申报日历 */}
                  {!x.done && x.filing && <FilingConfirm o={x.filing} />}</span>
                {!x.done && !x.filing && <span className="ob-actions">
                  {x.alt && <Button size="small" kind="quiet" onClick={x.alt[1]}>{x.alt[0]}</Button>}
                  {x.action && <Button size="small" kind={i === firstTodo ? "primary" : "secondary"} onClick={() => { setOpen(false); x.action![1](); }}>{x.action[0]}</Button>}
                </span>}
              </div>))}
          </div>
        </SheetScaffold>
      </Modal>}
    </section>
  );
}

/** beta.17：建档清单里就地确认首次申报日期：显示推算日期，可改，确认后按这天提醒。 */
function FilingConfirm({ o }: { o: Obligation }) {
  const { store } = useApp();
  const [day, setDay] = useState<D.Day>(o.due);
  return <span className="ob-filing">
    <span className="ob-filing-name">{o.rule.name}</span>
    <DateField value={day} onChange={(d) => d && setDay(d)} allowsClear={false} ariaLabel={`${o.rule.name}截止日`} minWidth={168} />
    <Button size="small" kind="primary" onClick={() => { store.confirmDue(o, day); store.showToast(`已确认：${o.rule.name} ${D.long(day)} 前办好。`); }}>{day === o.due ? "日期没错，确认" : "按这天确认"}</Button>
  </span>;
}

/** 关联到这家公司的个人文件（董事同意书、委任书等）。 */
function RelatedPersonFiles({ c }: { c: Company }) {
  const { store, router } = useApp();
  const docs = store.relatedPersonDocuments(c.id);
  if (!docs.length) return null;
  return (
    <KitCard title="相关的个人文件">
      <div className="col">{docs.map((d) => (
        <div key={d.id} className="doc-row">
          <span className="doc-ic"><Icon name="doc.text" size={15} /></span>
          <span className="col grow u-min-width-0"><span className="ellipsis u-font-weight-fw-strong">{store.docType(d.typeID)?.name ?? "文件"}</span>
            <button className="link nav t-meta u-text-align-left" onClick={() => router.openPerson(d.owner.id)}>{store.nameOf(d.owner)}</button></span>
          <span className="t-meta muted num">{d.issueDate ?? d.addedOn}</span>
          <Button size="small" kind="quiet" onClick={() => router.open({ kind: "document", id: d.id })}>查看</Button>
        </div>
      ))}</div>
    </KitCard>
  );
}

/** 右栏：下一件事 + 接下来。 */
function NextUp({ c }: { c: Company }) {
  const { store, router } = useApp();
  const list = store.openObligations.filter((o) => o.company.id === c.id).sort((a, b) => (a.due < b.due ? -1 : 1));
  const next = list[0];
  if (!next) return (
    <KitCard tone="green-card" className="overview-next"><span className="row gap10"><span className="doc-ic"><Icon name="checkmark" size={16} strokeWidth={3} /></span><span className="col"><span className="t-subtitle">没有待办</span><span className="t-meta muted">这家公司暂时没有要申报的事。</span></span></span></KitCard>
  );
  const left = D.daysBetween(store.today, next.due);
  const party = store.responsibleParty(next);
  return (
    <>
      <KitCard tone={left < 0 ? "red" : left <= 30 ? "amber" : undefined} className="nextup overview-next">
        <span className="cue"><Icon name={left < 0 ? "exclamationmark.circle.fill" : "clock"} size={14} />下一件事</span>
        <div className="t-headline">{next.rule.name}</div>
        <p className="why">{D.long(next.due)}截止 · {leftText(left)}{next.record?.dateConfirmed ? "" : " · 日期按规则推算"}</p>
        <span className="t-meta why">{party ? `交给 ${party.name}` : "还没有指定中介"}</span>
        <div className="row gap8"><Button onClick={() => router.openDue(next.key)}>去处理</Button>{!next.record?.dateConfirmed && <Button kind="quiet" onClick={() => store.confirmDue(next)}>确认日期</Button>}</div>
      </KitCard>
      {list.length > 1 && <KitCard title="接下来" className="overview-horizon">
        <div className="horizon">{list.slice(1, 6).map((o) => (
          <button key={o.key} onClick={() => router.openDue(o.key)}><span className="d">{D.short(o.due)}</span><span className="u-font-weight-fw-strong">{o.rule.name}</span></button>
        ))}</div>
      </KitCard>}
    </>
  );
}

/** 5.4.2：股东合计已满但信息不全（缺生效日期、代持未填受益人、合计超 100%）时，直接说明缺什么，并给出补填入口。 */
function HolderGapNote({ c }: { c: Company }) {
  const { store, router } = useApp();
  const st = store.shareholderCheckApplies(c) ? store.shareholderStatus(c.id) : null;
  if (st?.kind !== "pending") return null;
  // 合计超 100% 已由上方的警告条说明，这里不再重复。
  const reasons = st.reasons.filter((r) => !/超过 100%/.test(r));
  if (!reasons.length) return null;
  return <div className="note warn holder-gap-note" role="note">
    <span className="note-body">股东信息待补：{reasons.join("；")}。</span>
    <button className="link nav label-action note-action" onClick={() => router.open({ kind: "editCompany", companyID: c.id })}>去补填</button>
  </div>;
}

/** 公司背后的人：股东和董事一览，点进人员与持股页签编辑。 */
function PeopleSummary({ c }: { c: Company }) {
  const { store, router } = useApp();
  const hs = store.directShareholders(c.id);
  const os = store.officers(c.id);
  const pids = [...new Set(os.map((a) => a.personID))];
  return (
    <KitCard title={<h2 className="t-subtitle">公司背后的人</h2>} className="overview-people" action={<button className="link nav label-action" onClick={() => router.set("companyTab", 1)}>编辑</button>}>
      <HolderGapNote c={c} />
      {hs.length || pids.length ? <div className="people-grid" role="table" aria-label="股东和董事">
        {hs.map((h) => (
          <div key={h.id} className="people-row" role="row">
            <span role="cell" className="row gap10 u-min-width-0">
              {h.holder.kind === "person" ? <Avatar name={store.nameOf(h.holder)} size={28} /> : <JurisdictionBadge code={store.company(h.holder.id)?.jurisdiction ?? ""} size={28} tint={companyTint(store, h.holder.id)} />}
              <button className="v4-link name-2 u-text-align-left u-color-ink" title={store.nameOf(h.holder)} onClick={() => h.holder.kind === "company" ? router.openCompany(h.holder.id) : router.openPerson(h.holder.id)}>{store.nameOf(h.holder)}</button>
            </span>
            <span role="cell" className="t-meta muted ellipsis role">股东{h.isNominee ? " · 代持" : ""}</span>
            <span role="cell" className="pct num">{percentLabel(h.percent)}</span>
          </div>
        ))}
        {pids.map((pid) => (
          <div key={pid} className="people-row" role="row">
            <span role="cell" className="row gap10 u-min-width-0"><Avatar name={store.person(pid)?.name ?? "?"} size={28} />
              <button className="v4-link name-2 u-text-align-left u-color-ink" title={store.person(pid)?.name} onClick={() => router.openPerson(pid)}>{store.person(pid)?.name}</button></span>
            {(() => { const t = [...new Set(os.filter((a) => a.personID === pid).map((a) => a.title))].join("、"); return <span role="cell" className="t-meta muted ellipsis role" title={t}>{t}</span>; })()}
            <span role="cell" className="pct num" aria-label="无持股比例" />
          </div>
        ))}
      </div> : <span className="muted">还没有股东和董事。<button className="link nav" onClick={() => router.set("companyTab", 1)}>去添加</button></span>}
    </KitCard>
  );
}

function Card({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return <KitCard title={title} action={aside} className={className}><div className="col">{children}</div></KitCard>;
}

function KV({ k, children }: { k: string; children: ReactNode }) {
  return <div className="cp-kv"><span className="muted">{k}</span><span className="row u-justify-content-flex-end u-min-width-0 u-flex-1">{children}</span></div>;
}

function AddressCard({ c }: { c: Company }) {
  const { store } = useApp();
  return (
    <Card title="注册地址">
      <InlineText wrap value={c.registeredAddress} label="注册地址" placeholder="未填写，点这里填" onCommit={(v) => store.editCompanyField(c, "registeredAddress", v.trim(), "注册地址")} />
      {store.pendingChanges(c.id).filter((ch) => ch.pending?.field === "registeredAddress").map((ch) =>
        <span key={ch.id} className="t-meta muted">{ch.effectiveOn} 起改为：{String(ch.pending!.value)}</span>)}
    </Card>
  );
}

export function Basics({ c }: { c: Company }) {
  const { store } = useApp();
  const forms = store.jurisdiction(c.jurisdiction)?.entityForms ?? [];
  return (
    <Card title="基本信息" className="overview-basics" >
      <KV k="注册编号"><InlineText value={c.registrationNumber} label="注册编号" placeholder="未填写" className="mono u-text-align-right" onCommit={(v) => store.editCompanyField(c, "registrationNumber", v.trim(), "注册编号")} /></KV>
      <KV k="成立日期"><DateField inline ariaLabel="成立日期" value={c.incorporationDate} onChange={(d) => store.editCompanyField(c, "incorporationDate", d, "成立日期")} placeholder="未填写" minWidth={128} /></KV>
      <KV k="注册地址"><InlineText className="u-text-align-right" value={c.registeredAddress} label="注册地址" placeholder="未填写" onCommit={(v) => store.editCompanyField(c, "registeredAddress", v.trim(), "注册地址")} /></KV>
      <KV k="财年截止"><InlineText value={c.fiscalYearEnd} label="财年结束（月-日）" className="mono u-text-align-right u-width-90px" onCommit={(v) => { const t = v.trim(); const m = /^(\d{2})-(\d{2})$/.exec(t); if (m && D.isRealDay(2000, +m[1], +m[2])) store.editCompanyField(c, "fiscalYearEnd", t, "财年结束日"); else if (t) store.setError(m ? `没有这一天：${+m[1]} 月没有 ${+m[2]} 日。` : "财年结束日的格式应为 月-日，例如 03-31。"); }} /></KV>
    </Card>
  );
}

function Shareholders({ c }: { c: Company }) {
  const { store, router } = useApp();
  const hs = store.directShareholders(c.id);
  const { isNew, rowRef } = useListMotion(hs.map((h) => h.id));
  const total = hs.reduce((a, h) => a + h.percent, 0);
  const [adding, setAdding] = useState(false);
  const [editPct, setEditPct] = useState<{ h: (typeof hs)[number]; percent: number } | null>(null);
  const [grouping, setGrouping] = useState(false);
  return (
    <Card title="股东" aside={<span className="row gap10"><span className="t-meta muted">合计 <b className="num" style={{ color: total > 100.005 ? "var(--red-text)" : total > 0 && Math.abs(total - 100) > 0.01 ? "var(--amber-text)" : "var(--ink)" }}>{percentLabel(total)}</b></span>
      {hs.length > 1 && total <= 100.005 && <Button size="small" kind="quiet" onClick={() => setGrouping(true)}>调整比例</Button>}</span>}>
      {total > 100.005 && <Note tone="warn" action={<Button size="small" onClick={() => setGrouping(true)}>调整比例</Button>}>股东比例合计 {percentLabel(total)}，超过 100%。穿透比例和导出结果可能不准确。</Note>}
      <HolderGapNote c={c} />
      <div className="pt-table">
      {hs.length > 0 && <div className="pt-row pt-head pt-share"><span>股东</span><span>持股</span><span>自</span><span>依据</span><span /></div>}
      {hs.map((h) => (
          <div key={h.id} ref={rowRef(h.id)} tabIndex={-1} data-evidence-record={`holding:${h.id}`}
            className={`pt-row pt-share ${isNew(h.id) ? "cp-new" : ""} ${router.evidenceRecordFocus?.target === "holding" && router.evidenceRecordFocus.id === h.id ? "evidence-record-focus" : ""}`}>
            <span className="pt-name">
              {/* beta.15：姓名文字就是首列左轴；法人股东的法域徽章放在名字后面，不再占一列把名字推进去 */}
              <button className="v4-link u-text-align-left" onClick={() => h.holder.kind === "company" ? router.openCompany(h.holder.id) : router.openPerson(h.holder.id)}>{store.nameOf(h.holder)}</button>
              {h.holder.kind === "company" && <span className="v4-code pt-badge" title={store.jurisdictionName(store.company(h.holder.id)?.jurisdiction ?? "")}>{badgeText(store.company(h.holder.id)?.jurisdiction)}</span>}
              {h.isNominee && <span className="muted t-meta">名义</span>}</span>
            <span className="pct-cell"><InlineText value={String(h.percent)} label="持股比例" className="num pct-input u-font-weight-fw-strong" onCommit={(v) => { const n = parseFloat(v); if (Number.isFinite(n) && n !== h.percent) { if (n > 0 && n <= 100) setEditPct({ h, percent: n }); else store.setError("持股比例应在 0 到 100 之间。"); } }} /><span className="muted">%</span></span>
            <span className="t-body muted">{h.from ? D.long(h.from) : <button className="pill warn" onClick={() => router.open({ kind: "editCompany", companyID: c.id })}>{h.fromNeedsReview ? "日期缺失 · 请补填" : "补日期"}</button>}</span>
            <span className="cp-verify"><VerifyChip kind="holding" item={h} companyID={c.id} /></span>
            <ActionMenu icon="ellipsis" ariaLabel={`股东 ${store.nameOf(h.holder)} 的更多操作`} size="small" kind="quiet" showsChevron={false} align="end" entries={[
              item("移除（记为不再持股）", "xmark", () => store.endHolding(h), { destructive: true }),
            ]} />
          </div>))}
      </div>
      {!hs.length && <span className="row gap8 u-padding-6px-0"><span className="v4-chip chip-pending">股东待补</span><span className="muted t-meta">还不知道股东，可以先空着。</span></span>}
      <button className="cp-add" onClick={() => setAdding(true)}>+ 添加股东</button>
      {editPct && <ShareChangeSheet company={c} changes={[editPct]} onClose={() => setEditPct(null)} />}
      {grouping && <GroupAdjustSheet company={c} onClose={() => setGrouping(false)} />}
      {adding && <EntrySheet company={c} mode="holding" onClose={() => setAdding(false)} />}
    </Card>
  );
}

function Officers({ c }: { c: Company }) {
  const { store, router } = useApp();
  const os = store.officers(c.id);
  const { isNew, rowRef } = useListMotion(os.map((a) => a.id));
  const [adding, setAdding] = useState(false);
  return (
    <Card title="董事和高管">
      <div className="pt-table">
      {os.length > 0 && <div className="pt-row pt-head"><span>姓名</span><span>职务</span><span>就任</span><span>依据</span><span /></div>}
      {[...new Set(os.map((a) => a.personID))].flatMap((pid) => {
        const p = store.person(pid);
        return os.filter((a) => a.personID === pid).map((a, k) => (
          <div key={a.id} ref={rowRef(a.id)} tabIndex={-1} data-evidence-record={`appointment:${a.id}`}
            className={`pt-row ${k ? "pt-cont" : ""} ${isNew(a.id) ? "cp-new" : ""} ${router.evidenceRecordFocus?.target === "appointment" && router.evidenceRecordFocus.id === a.id ? "evidence-record-focus" : ""}`}>
            {!k ? <span className="pt-name"><button className="v4-link u-text-align-left" title={p?.name} onClick={() => router.openPerson(pid)}>{p?.name}</button></span> : <span className="pt-name pt-same" aria-hidden="true">同上</span>}
            <span><RoleChip a={a} c={c} /></span>
            <span className="t-body muted">{a.from ? D.long(a.from) : a.fromNeedsReview ? <button className="pill warn" title="旧版本保存时丢失了就任日，变更历史里也找不到，请补填" onClick={() => router.open({ kind: "editCompany", companyID: c.id })}>日期缺失 · 请补填</button> : "—"}</span>
            <span className="cp-verify"><VerifyChip kind="appointment" item={a} companyID={c.id} /></span>
            <ActionMenu icon="ellipsis" ariaLabel={`${p?.name} 的${a.title}：更多操作`} size="small" kind="quiet" showsChevron={false} align="end" entries={[
              item("卸任（记入历史）", "xmark", () => store.endAppointment(a), { destructive: true }),
            ]} />
          </div>));
      })}
      </div>
      {!os.length && <span className="muted t-meta u-padding-6px-0">还没有董事或高管。</span>}
      <button className="cp-add" onClick={() => setAdding(true)}>+ 添加董事或高管</button>
      {adding && <EntrySheet company={c} mode="appointment" onClose={() => setAdding(false)} />}
    </Card>
  );
}

/** 5.6 职务标签：点开就地编辑——写法、常用职务、就任 / 离任日期。只是更正，不记为变更。 */
function RoleChip({ a, c }: { a: Appointment; c: Company }) {
  const { store, router } = useApp();
  const ref0 = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(a.title);
  useEffect(() => { if (open) setTitle(a.title || roleByID(a.roleID)?.name || ""); }, [open, a.title, a.roleID]);
  const role = roleByID(a.roleID);
  const list = [...rolesFor(c.jurisdiction, c.entityForm, "manager"), ...rolesFor(c.jurisdiction, c.entityForm, "representative")];
  const commitTitle = () => { const t = title.trim(); if (t && t !== a.title) store.editAppointment(a, { title: t }); };
  const person = store.person(a.personID)?.name ?? "";
  return (
    <>
      <button ref={ref0} className="v4-chip btnlike role-chip" onClick={() => setOpen((o) => !o)} title="点按修改职务">{a.title || role?.name}<Icon name="chevron.down" size={8} /></button>
      <Popover anchor={ref0} open={open} onClose={() => { commitTitle(); setOpen(false); }} align="start" ariaLabel={`${person} 的职务`}>
        <div className="col gap12 role-editor">
          <div className="row gap8"><b className="grow ellipsis">{person} · {a.title || role?.name}</b><span className="t-small faint">Esc</span></div>
          <label className="col gap6"><span className="t-label muted">职位名称</span>
            <TextField value={title} onChange={setTitle} onEnter={() => { commitTitle(); setOpen(false); }} ariaLabel="职位名称" autoFocus /></label>
          {list.length > 0 && <div className="col gap6"><span className="t-label muted">常用</span>
            <div className="row gap6 wrap">{list.map((r) => (
              <button key={r.id} className={`choice-chip ${a.roleID === r.id ? "on" : ""}`} aria-pressed={a.roleID === r.id}
                onClick={() => { store.setAppointmentRole(a, r.id); setTitle(r.name); }}>{roleLabel(r)}</button>))}</div></div>}
          <div className="row gap10">
            <label className="col gap6 grow"><span className="t-label muted">就任日期</span><DateField value={a.from} onChange={(from) => store.editAppointment(a, { from })} placeholder="日期未知" minWidth={150} /></label>
            <label className="col gap6 grow"><span className="t-label muted">离任日期</span><DateField value={a.to} onChange={(to) => store.editAppointment(a, { to })} placeholder="在任" minWidth={150} /></label>
          </div>
          <div className="row gap8"><span className="t-small faint grow">只改写法或补录，不会生成申报</span>
            <Button size="small" kind="quiet" onClick={() => { setOpen(false); router.open({ kind: "changeFrom", companyID: c.id, changeKind: "directorChange", appointmentID: a.id }); }}>记为离任…</Button>
            <Button size="small" kind="primary" onClick={() => { commitTitle(); setOpen(false); }}>完成</Button></div>
        </div>
      </Popover>
    </>
  );
}

function History({ c }: { c: Company }) {
  const { store } = useApp();
  const [page, setPage] = useState(1);
  const [openID, setOpenID] = useState<string | null>(null);
  const list = store.data.changes.filter((x) => x.companyID === c.id).reverse()
    .sort((a, b) => b.effectiveOn.localeCompare(a.effectiveOn) || b.recordedOn.localeCompare(a.recordedOn));
  const pages = Math.ceil(list.length / 30);
  const current = Math.max(1, Math.min(page, pages));
  const rows = list.slice((current - 1) * 30, current * 30);
  const { isNew, rowRef } = useListMotion(list.map((x) => x.id));
  const historyTop = useRef<HTMLDivElement>(null);
  function changePage(next: number) {
    setPage(next);
    requestAnimationFrame(() => historyTop.current?.scrollIntoView({ block: "start" }));
  }
  return (
    <div ref={historyTop}><Card title="变更历史" aside={list.length ? <span className="t-meta muted">{list.length} 条</span> : undefined}>
      <div className="hist-list">
      {rows.map((x) => { const open = openID === x.id; return (
        <div key={x.id} ref={rowRef(x.id)} className={`hist-item ${open ? "open" : ""} ${isNew(x.id) ? "cp-new" : ""}`}>
          <button className="hist-head" aria-expanded={open} onClick={() => setOpenID(open ? null : x.id)}>
            <span className="hist-date num">{x.effectiveUnknown ? "日期未知" : x.effectiveOn}</span>
            <span className={`hist-sum grow ${open ? "" : "ellipsis"}`}>{x.summary}</span>
            <Icon name="chevron.down" size={11} className="hist-chev" />
          </button>
          {open && <div className="hist-body">
            <span className="t-meta muted">录入 {D.list(x.recordedOn)}{x.backfill ? "，补录" : ""}{x.asOf ? `，最晚自 ${D.list(x.asOf)}` : ""}</span>
            <label className="row gap8"><span className="t-meta muted">生效日期</span>
              {x.effectiveUnknown ? <DateField value={undefined} placeholder="补生效日期" onChange={(d) => d && store.setChangeDate(x.id, d)} minWidth={140} />
                : <DateField value={x.effectiveOn} onChange={(d) => d && store.setChangeDate(x.id, d)} allowsClear={false} minWidth={140} />}</label>
          </div>}
        </div>); })}
      </div>
      {pages > 1 && <PreviewPager label="变更历史翻页" page={current} pages={pages} onPageChange={changePage} />}
      {!list.length && <span className="muted t-meta u-padding-6px-0">还没有变更记录。公司信息有变时，用“记一次变更”记下来。</span>}
    </Card></div>
  );
}

/** 5.6 申报（右栏）：日期两行文字 + 事项 + 剩余天数；未确认的标“推算”，确认放到申报详情里。 */
function Dues({ c }: { c: Company }) {
  const { store, router } = useApp();
  const list = store.openObligations.filter((o) => o.company.id === c.id).sort((a, b) => (a.due < b.due ? -1 : 1));
  const shown = list.slice(0, 6);
  return (
    <Card title="申报" className="company-filings-card" aside={list.length > 0 && <button className="link nav t-meta" onClick={() => router.openDue(list[0].key, { companyID: c.id })}>全部 {list.length} 件 ›</button>}>
      {shown.map((o) => (
        <button key={o.key} className="side-filing" onClick={() => router.openDue(o.key)}>
          <span className="col side-filing-date"><b>{D.short(o.due)}</b><span className="t-small muted">{D.weekdayName(o.due).replace("星期", "周")}</span></span>
          <span className="col grow u-min-width-0 u-gap-1px">
            <b className="ellipsis">{o.rule.name}</b>
            <span className="t-small muted ellipsis">{o.record?.dateConfirmed ? "" : "推算 · "}{store.responsibleParty(o)?.name ?? "未指定中介"}</span>
          </span>
          <FilingDeadlinePill days={D.daysBetween(store.today, o.due)} />
        </button>
      ))}
      {!list.length && <span className="muted t-meta u-padding-6px-0">这家公司暂时没有到期事项。</span>}
    </Card>
  );
}

/** 5.6 常备文件：与“其他文件里的依据”同一种行样式——图标块 + 文件名 + 类型与日期 + 状态。缺项可就地标“不适用”，可撤销。 */
function Archive({ c, onUpload }: { c: Company; onUpload: (typeID: string) => void }) {
  const [needs, setNeeds] = useState(false); // rc.8（P1-3）
  const { store, router } = useApp();
  const items = store.archive(c);
  const owner = ref("company", c.id);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const needed = items.filter((i) => i.custody !== "na");
  const held = needed.filter((i) => hasFile(i.state) && i.state.kind !== "fileMissing").length;
  const na = items.filter((i) => i.custody === "na");
  const sorted = [...needed.filter((i) => !hasFile(i.state)), ...needed.filter((i) => hasFile(i.state))];
  // beta.10：新归档的文件回到卡片里高亮一下，让人看到改了哪里。
  const { isNew: isNewDoc } = useListMotion(needed.flatMap((i) => i.document ? [i.document.id] : []));
  const tone = (i: ArchiveItem) => !hasFile(i.state) ? "missing" : i.state.kind === "expired" || i.state.kind === "fileMissing" ? "bad" : i.state.kind === "valid" ? "" : "warn";
  const docLine = (i: ArchiveItem, d: NonNullable<ArchiveItem["document"]>, sub: boolean) => {
    // beta.14：长期有效的证件到期日留空是正常的，不报“日期待补”
    const longTerm = expiryLabel(d, store.docType(d.typeID)) === "长期";
    const date = d.expiryDate ? `${D.list(d.expiryDate)} 到期` : longTerm ? (d.issueDate ? `${D.list(d.issueDate)} 签发 · 长期有效` : "长期有效") : d.issueDate ? `${D.list(d.issueDate)} 签发` : "日期待补";
    const open = expanded.has(i.typeID);
    return (
      <div key={d.id} className={`doc-row ${sub ? "doc-row-sub" : ""} ${isNewDoc(d.id) ? "cp-new" : ""}`}>
        <span className={`doc-ic ${sub ? "" : tone(i)}`}><Icon name="doc.text" size={15} /></span>
        <button className="col grow doc-row-main u-min-width-0" onClick={() => router.open({ kind: "document", id: d.id })}>
          <span className="ellipsis doc-row-title">{documentLabel(d, archiveItemName(i))}</span>
          <span className="t-meta muted ellipsis">{documentLabel(d, archiveItemName(i)) === archiveItemName(i) ? date : `${archiveItemName(i)} · ${date}`}</span>
        </button>
        {!sub && i.copies > 0 && <button className="doc-row-more t-meta" aria-expanded={open} onClick={() => setExpanded((s) => { const n = new Set(s); if (open) n.delete(i.typeID); else n.add(i.typeID); return n; })}>
          另有 {i.copies} 份<Icon name={open ? "chevron.up" : "chevron.down"} size={9} /></button>}
        {!sub && itemStatus(i).key !== "held" && <StatusTag s={itemStatus(i)} />}
        {!sub && i.state.kind === "fileMissing" && <button className="link t-meta" onClick={() => void store.relocateDocument(d)}>重新定位</button>}
        {!sub && (i.state.kind === "expiring" || i.state.kind === "expired") && <button className="link t-meta" onClick={() => onUpload(i.typeID)}>上传新版</button>}
      </div>
    );
  };
  const row = (i: ArchiveItem) => {
    const d = i.document;
    if (!d) return (
      <div key={i.typeID} className="doc-row">
        <span className="doc-ic missing"><Icon name="plus" size={15} /></span>
        <span className="col grow u-min-width-0">
          <span className="ellipsis doc-row-title muted">{archiveItemName(i)}</span>
          <span className="t-meta muted">还没有归档 · {store.jurisdictionName(c.jurisdiction)}常备</span>
        </span>
        {/* beta.18 RowActions：一个可见按钮 + “…” */}
        <span className="row-actions"><Button size="small" onClick={() => onUpload(i.typeID)}>上传</Button>
          <ActionMenu icon="ellipsis" ariaLabel={`${archiveItemName(i)} 的更多操作`} size="small" kind="quiet" showsChevron={false} align="end" entries={[
            item("标为不适用或不归我保管", "minus.circle", () => store.setCustody([owner], [i.typeID], "na")),
          ]} /></span>
      </div>
    );
    return <div key={i.typeID} className="col">{docLine(i, d, false)}{expanded.has(i.typeID) && i.others.map((o) => docLine(i, o, true))}</div>;
  };
  return (
    <Card className="tour-files archive-card" title="常备文件" aside={<span className="row gap10"><span className="t-meta muted">{needed.length ? `已有 ${held} / ${needed.length}` : ""}</span><button className="link t-meta" onClick={() => setNeeds(true)}>设置需要哪些材料</button><button className="link t-meta" onClick={() => onUpload("")}>+ 上传</button></span>}>
      {needs && <CompanyNeedsSheet companyID={c.id} onClose={() => setNeeds(false)} />}
      {!needed.length && <span className="t-meta muted">这个法域还没有常备文件，可以在“设置 → 法域与常备文件”里添加。</span>}
      <div className="col archive-list">{sorted.map(row)}</div>
      {na.length > 0 && <details className="archive-na">
        <summary className="t-meta muted">不适用或不归我保管 {na.length} 项</summary>
        {na.map((i) => <div key={i.typeID} className="doc-row"><span className="doc-ic"><Icon name="minus" size={15} /></span><span className="grow muted">{archiveItemName(i)}</span>
          <button className="link t-meta" onClick={() => store.setCustody([owner], [i.typeID], null)}>恢复为需要</button></div>)}
      </details>}
    </Card>
  );
}

function Agent({ c }: { c: Company }) {
  const { store, router } = useApp();
  const p = store.party(c.defaultPartyID);
  const contact = p ? contactsOf(p)[0] : undefined;
  return (
    <Card title="默认中介" className="overview-agent" aside={p && <button className="link nav t-meta" onClick={() => router.openAgent(p.id)}>查看中介</button>}>
      <div className="cp-line">
        <SelectField options={[["", "未指定"] as [string, string], ...store.data.parties.map((x) => [x.id, x.name] as [string, string])]} value={c.defaultPartyID ?? ""}
          onChange={(v) => store.upsertCompany({ ...c, defaultPartyID: v || undefined })} minWidth={240} />
      </div>
      {contact && (
        <div className="cp-kv">
          <span className="muted">主对接人</span>
          <span className="row gap8 u-min-width-0 u-flex-1 u-justify-content-flex-end">
            <span className="ellipsis u-font-weight-fw-strong u-flex-none u-max-width-40pct">{contact.name}</span>
            {contact.email && <button className="link t-meta ellipsis u-min-width-0" title="复制邮箱" onClick={() => { void platform().copyText(contact.email); store.showToast("邮箱已复制。"); }}>{contact.email}</button>}
          </span>
        </div>
      )}
      <span className="t-meta muted">申报事项默认交给它；单件事可以在申报日历里另外指定。</span>
    </Card>
  );
}
