// 公司页：列表 + 详情；矩阵与结构在单独文件。移植自 CompaniesView.swift / CompanyArchiveView.swift。

import { cmdKey } from "../ui/keys";
import { EmptyArt } from "../ui/EmptyArt";
import { companyTint } from "../ui/uistyle";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as D from "../domain/day";
import {
  type ArchiveItem, type Company, type Document, type DocumentType, type GroupRow, type NodeRef,
  archiveItemName, changeKindLabel, companyStatusLabel, hasFile, isActiveOn, isNotApplicable, itemMarkLabel, itemMarks, ref, latinPad, latinPadStart, archiveCounts } from "../domain/models";
import { type Obligation, daysLeft, expiryLabel, obligationDone, percentLabel } from "../domain/engine";
import { isMember, sourceLabel } from "../domain/groups";
import { useApp } from "../state/hooks";
import { nonArchiveTypeIDs, ungrouped } from "../state/store";
import { platform } from "../platform/platform";
import { Icon } from "../ui/Icon";
import {
  hasActiveModal, ActionMenu, Avatar, Banner, Button, Card, Checkbox, CountBadge, EmptyStateView, Metrics, PageHeader, ProgressTrack, FieldRow, FormGroup, JurisdictionBadge, type MenuEntry, Modal, Pill,
  Popover, ProgressCapsule, RadioGroup, Segmented, SelectField, SheetScaffold, Switch, TextField, divider, header, item, useContextMenu,
  StickyBar,
} from "../ui/kit";
import { shortcutLabel, useProgressive } from "../ui/kit";
import { DropTarget, DropZone, useDropTarget } from "../ui/drop";
import { GroupIcon } from "./Shell";
import {
  CompanyWaitingLine, FileThumb, ObligationRow, ReissueRequestSheet, StatusPill, TrustBadge, stateColor, stateLine, useStageFile,
} from "./common";
import { SlideBg } from "../ui/motion";
import { CompanyPage } from "./CompanyPage";

const isForming = (c: Company) => c.status === "forming";
const searchText = (c: Company) => [c.name, ...c.formerNames, ...c.aliases, c.registrationNumber].join(" ").toLowerCase();
let companyRowFocusReturn: string | null = null;

/** 品牌筛选：公司总览、股权结构、文件共用 router.groupFilter。品牌色只出现在圆点上。 */
const listMemory: { query: string; sort: "attention" | "name" | "due" } = { query: "", sort: "attention" };

export function GroupFilter({ children }: { children?: ReactNode } = {}) {
  const { store, router } = useApp();
  const group = router.groupFilter;
  const gs = [...store.data.groups].sort((a, b) => a.name.localeCompare(b.name));
  // beta.30（规范：工具栏永远一行）：放不下的品牌收进“+N”，当前选中的品牌始终可见
  const wrap = useRef<HTMLDivElement>(null);
  const widths = useRef(new Map<string, number>());
  const [fit, setFit] = useState<number>(gs.length);
  const keys = gs.map((g) => g.id);
  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const measure = () => {
      const seg = el.querySelector<HTMLElement>(":scope > .seg"); if (!seg) return;
      seg.querySelectorAll<HTMLElement>("button[data-k]").forEach((b) => widths.current.set(b.dataset.k!, b.offsetWidth));
      const others = ([...el.children] as HTMLElement[]).filter((c) => c !== seg && !c.classList.contains("seg-more") && !c.classList.contains("spacer")).reduce((n, c) => n + c.offsetWidth + 8, 0) + (children ? 24 : 0);
      const fixed = [...seg.querySelectorAll<HTMLElement>("button:not([data-k])")].reduce((n, b) => n + b.offsetWidth + 2, 0) + 8;
      // rc.2：先看能不能全放下（不预留“+N”）；放不下再给“+N”留 56 的位置
      const need = keys.reduce((t, k) => t + (widths.current.get(k) ?? 120) + 2, 0);
      const base = el.clientWidth - others - fixed - 8;
      let n = keys.length;
      if (need > base) { let room = base - 56; n = 0; for (const k of keys) { const w = (widths.current.get(k) ?? 120) + 2; if (room - w < 0) break; room -= w; n++; } }
      setFit((f) => (f === n ? f : n));
    };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el); if (el.parentElement) ro.observe(el.parentElement);
    return () => ro.disconnect();
  }, [keys.join(","), !!children]);
  let shown = gs.slice(0, fit);
  const sel = gs.find((g) => g.id === group);
  if (sel && !shown.includes(sel)) shown = [...shown.slice(0, Math.max(0, fit - 1)), sel];
  const hidden = gs.filter((g) => !shown.includes(g));
  return (
    <div ref={wrap} className="row gap8 wrap" role="group" aria-label="按品牌筛选">
      <div className="seg slide-host">
        <SlideBg />
        <button aria-pressed={!group} className={!group ? "on" : ""} onClick={() => router.set("groupFilter", null)}>全部<span className="seg-count">{store.data.companies.length}</span></button>
        {shown.map((x) => (
          <button key={x.id} data-k={x.id} aria-pressed={group === x.id} className={group === x.id ? "on" : ""} onClick={() => router.set("groupFilter", x.id)}>
            <span className="gdot" style={{ background: store.brandColor(x) }} />{x.name}<span className="seg-count">{store.companyIDsForFilter(x.id)?.size ?? 0}</span>
          </button>
        ))}
        {store.ungroupedCompanies.length > 0 && gs.length > 0 && <button aria-pressed={group === ungrouped} className={group === ungrouped ? "on" : ""} onClick={() => router.set("groupFilter", ungrouped)}>未归入品牌<span className="seg-count">{store.ungroupedCompanies.length}</span></button>}
      </div>
      {hidden.length > 0 && <span className="seg-more"><ActionMenu title={`+${hidden.length}`} ariaLabel={`其余 ${hidden.length} 个品牌`} align="end" showsChevron={false} kind="quiet" size="small"
        entries={hidden.map((x) => item(`${x.name}（${store.companyIDsForFilter(x.id)?.size ?? 0}）`, undefined, () => router.set("groupFilter", x.id)))} /></span>}
      <ActionMenu icon="gearshape" ariaLabel="管理品牌" align="end" showsChevron={false} kind="quiet" size="small" entries={[
        ...(store.group(group) ? [item(`编辑“${store.group(group)!.name}”…`, "pencil", () => router.openSettings("groups", group))] : []),
        item("新建品牌…", "plus", () => router.openSettings("groups", "new")),
        item("管理全部品牌…", "square.stack.3d.up", () => router.openSettings("groups")),
      ]} />
      {children && <><span className="spacer" />{children}</>}
    </div>
  );
}

export function CompaniesView() {
  const { store, router } = useApp();
  const c = router.companyOpen && router.selectedCompanyID ? store.company(router.selectedCompanyID) : undefined;
  if (c) return <CompanyPage key={c.id} company={c} />;
  return <Overview />;
}

type Health = ReturnType<typeof alertInfo> & { c: Company; next?: Obligation; held: number; total: number; configured: boolean; agent: number };

function Overview() {
  const { store, router } = useApp();
  // beta.10：进公司再返回时，保留搜索词和排序。
  const [query, setQueryRaw] = useState(listMemory.query);
  const [sort, setSortRaw] = useState<"attention" | "name" | "due">(listMemory.sort);
  const setQuery = (v: string) => { listMemory.query = v; setQueryRaw(v); };
  const setSort = (v: "attention" | "name" | "due") => { listMemory.sort = v; setSortRaw(v); };
  const search = useRef<HTMLInputElement>(null);
  const f = router.groupFilter;
  const scope = store.companyIDsForFilter(f);
  const live = store.data.companies.filter((c) => (!scope || scope.has(c.id)));
  const active = live.filter((c) => c.status !== "dissolved" && c.status !== "redomiciled");
  const q = query.trim().toLowerCase();
  const rows: Health[] = useMemo(() => live.map((c) => {
    const cnt = store.companyCounts(c);
    const next = store.openObligations.filter((o) => o.company.id === c.id).sort((a, b) => (a.due < b.due ? -1 : 1))[0];
    return { c, next, held: cnt.held, total: cnt.total, configured: cnt.configured, agent: cnt.agent, ...alertInfo(store, c, next) };
  }), [store.data, store.today, store.missingFiles, f]);
  const shown = rows.filter((r) => !q || searchText(r.c).includes(q) || store.jurisdictionName(r.c.jurisdiction).toLowerCase().includes(q))
    .sort((a, b) => sort === "name" ? a.c.name.localeCompare(b.c.name, "zh")
      : sort === "due" ? (a.next?.due ?? "9999").localeCompare(b.next?.due ?? "9999")
      : b.severity - a.severity || (a.next?.due ?? "9999").localeCompare(b.next?.due ?? "9999") || a.c.name.localeCompare(b.c.name, "zh"));
  const prog = useProgressive(shown.length, `${q}|${sort}|${router.groupFilter ?? ""}`);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (!hasActiveModal() && cmdKey(e) && e.key.toLowerCase() === "f") { e.preventDefault(); search.current?.focus(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  useEffect(() => {
    const id = companyRowFocusReturn;
    if (!id) return;
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLButtonElement>(`[data-company-row-open="${CSS.escape(id)}"]`)?.focus();
      companyRowFocusReturn = null;
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  const obligations = store.openObligations.filter((o) => !scope || scope.has(o.company.id));
  const overdue = obligations.filter((o) => o.due < store.today).length;
  const soon = obligations.filter((o) => o.due >= store.today && D.daysBetween(store.today, o.due) <= 30).length;
  const miss = store.missingSummary(f);
  const unv = store.unverified.filter((x) => !scope || scope.has(x.item.companyID)).length;
  const conf = rows.filter((r) => r.configured);
  const unconfigured = rows.length - conf.length;
  const held = conf.reduce((s, r) => s + r.held, 0), total = conf.reduce((s, r) => s + r.total, 0);
  const pct = total ? Math.round((held / total) * 100) : null;
  const countFiles = (kind: keyof Health["files"]) => rows.reduce((sum, r) => sum + r.files[kind], 0);
  const expired = countFiles("expired"), expiring = countFiles("expiring");
  const unavailable = countFiles("fileMissing"), needsUpdate = countFiles("needsUpdate"), undated = countFiles("unknown");
  // 只有逾期、过期、缺依据、缺件、未配置都为 0 时才算“没有待办”；按紧急程度列出
  const todo: { text: string; go: () => void; label: string }[] = [
    overdue ? { text: `${overdue} 件申报已逾期`, go: () => router.go("due"), label: "打开申报日历" } : null,
    expired ? { text: `${expired} 份文件已逾期`, go: () => router.go("files"), label: "查看文件" } : null,
    unv ? { text: `${unv} 条股权或任职还没附依据`, go: () => router.go("verify"), label: "去补依据" } : null,
    soon ? { text: `30 天内有 ${soon} 件要申报`, go: () => router.go("due"), label: "打开申报日历" } : null,
    miss.companies ? { text: `${miss.companies} 家公司还缺常备文件（共 ${miss.items} 项）`, go: () => router.go("files"), label: "查看缺的文件" } : null,
    expiring ? { text: `${expiring} 份文件即将到期`, go: () => router.go("files"), label: "查看文件" } : null,
    unavailable ? { text: `${unavailable} 份文件的源文件不可用`, go: () => router.go("files"), label: "查看文件" } : null,
    needsUpdate ? { text: `${needsUpdate} 份文件需更新`, go: () => router.go("files"), label: "查看文件" } : null,
    undated ? { text: `${undated} 份文件日期待补`, go: () => router.go("files"), label: "查看文件" } : null,
  ].filter((x): x is { text: string; go: () => void; label: string } => !!x);
  const tone = overdue || expired ? "bad" : "warn";

  // beta.10：空白工作区直接给出三个起点。
  if (!store.data.companies.length) return (
    <div className="page"><div className="page-inner">
      <div className="start-empty">
        <EmptyArt name="folder" />{/* rc.10（规范 22）：空公司首页插画 */}
        <h1 className="start-title">从这里开始建档</h1>
        <p className="start-sub">选一种你手上最方便的起点，之后随时可以补其他资料。</p>
        <div className="start-cards">
          <div className="start-card"><b>新建第一家公司</b><span>填注册名和法域就能开始，其余稍后补。</span><Button kind="primary" onClick={() => router.open({ kind: "newCompany" })}>新建公司</Button></div>
          <div className="start-card"><b>从文件开始</b><span>把注册证书、章程等文件拖进来，Charter 认出公司后帮你建档。</span><Button onClick={() => void router.chooseFiles(null)}>选择文件</Button></div>
          <div className="start-card"><b>新建品牌</b><span>先建好品牌，再把公司放进去。适合管理多家关联公司。</span><Button onClick={() => router.open({ kind: "newGroup" })}>新建品牌</Button></div>
        </div>
        {store.data.groups.length > 0 && <p className="start-sub">已经有 {store.data.groups.length} 个品牌，新建的公司可以直接放进去。</p>}
      </div>
    </div></div>
  );
  const group = f && f !== ungrouped ? store.group(f) : undefined;
  const tool = (
          <div className="toolbar">
            <label className="search u-width-240px" title={`搜索公司（${shortcutLabel("F")}）`}>
              <Icon name="magnifyingglass" size={14} />
              <input ref={search} className="field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索公司、编号或法域" />
            </label>
          </div>
  );
  const page = (
    <div className="page"><div className="page-inner">
      <PageHeader title="公司总览" subtitle={`${active.length} 家公司`}>
        <Button kind="primary" icon="plus" title={`新建公司（${shortcutLabel("N")}）`} onClick={() => router.open(group ? { kind: "newCompanyInGroup", group: group.id } : { kind: "newCompany" })}>新建公司</Button>
      </PageHeader>
      <StickyBar label="筛选公司" headFor=".tour-companies table">{store.data.groups.length > 0 ? <GroupFilter>{tool}</GroupFilter> : <div className="row gap8"><span className="spacer" />{tool}</div>}</StickyBar>
      <Card flush className="tour-companies">
        <div className="u-overflow-x-auto">
          <table className="table">
            <thead><tr><th>公司</th><th>下一项申报</th><th>常备文件</th><th>中介</th></tr></thead>
            <tbody>
              {shown.slice(0, prog.limit).map((r) => <OverviewRow key={r.c.id} h={r} />)}
            </tbody>
          </table>
          {prog.sentinel}
          {!shown.length && <EmptyStateView symbol="magnifyingglass" art="magnifier" title={`没有找到“${query}”`} message="换个关键词，或清除筛选。" />}
        </div>
        <div className="tfoot"><span>显示 {shown.length} / {rows.length} 家</span><span>点按一行打开公司</span></div>
      </Card>
    </div></div>
  );
  return (
    <DropTarget className="u-flex-1 u-min-height-0 u-display-flex u-flex-direction-column" message={group && `松开即可归档到${latinPadStart(group.name)}`}
      onDrop={group ? (paths) => router.startImport(paths, { kind: "group", id: group.id }) : undefined}>
      {page}
    </DropTarget>
  );
}

function OverviewRow({ h }: { h: Health }) {
  const { store, router } = useApp();
  const ctx = useContextMenu();
  const { c, next, severity } = h;
  const left = next ? D.daysBetween(store.today, next.due) : null;
  const gs = store.groupsContaining(c.id);
  const menu: MenuEntry[] = [
    item("打开公司", "building.2", () => router.openCompany(c.id)),
    item("复制注册编号", "doc.on.doc", () => void platform().copyText(c.registrationNumber)),
    item("导出文件…", "archivebox", () => router.open({ kind: "exportAll", companyID: c.id })),
    item("在股权结构中查看", "point.3.connected.trianglepath.dotted", () => router.update((r) => { r.section = "structure"; r.selectedCompanyID = c.id; })),
  ];
  const statusPill = c.status !== "active" ? <Pill text={companyStatusLabel[c.status]} kind="neutral" />
    : severity === 2 ? <Pill text="需处理" kind="bad" /> : severity === 1 ? <Pill text="留意" kind="warn" /> : <Pill text="正常" kind="valid" />;
  const open = () => { companyRowFocusReturn = c.id; router.openCompany(c.id); };
  return (
    <tr className="click company-row" onClick={open} onContextMenu={(e) => ctx.open(e, menu)} title={h.text || c.name}>
      <td>
        <button type="button" className="row gap12 company-row-open" data-company-row-open={c.id}
          title={`打开公司：${c.name}`} onClick={(e) => { e.stopPropagation(); open(); }}>
          <JurisdictionBadge code={c.jurisdiction} size={34} />
          <span className="col u-min-width-0">
            <span className="t-row name-2">{c.name}</span>
            <span className="t-meta muted row gap6">{gs.map((g) => <span key={g.id} className="gdot" style={{ background: store.brandColor(g) }} title={g.name} />)}{store.jurisdictionName(c.jurisdiction)}{c.registrationNumber ? `  ${c.registrationNumber}` : ""}</span>
          </span>
        </button>
      </td>
      <td>{next && left !== null ? <span className="col company-deadline"><span className="ellipsis u-max-width-240px u-font-weight-fw-strong">{next.rule.name}</span>
        <span className="t-meta num" style={{ color: left < 0 ? "var(--red-text)" : left <= 30 ? "var(--amber-text)" : "var(--muted)", fontWeight: left <= 30 ? 700 : 400 }}>{D.short(next.due)} · {left < 0 ? `逾期 ${-left} 天` : left === 0 ? "今天" : `${left} 天后`}</span></span>
        : <span className="muted">—</span>}</td>
      <td>{h.configured && h.total ? <Pill text={h.held < h.total ? `缺 ${h.total - h.held} 份 · ${h.held}/${h.total}` : `齐全 · ${h.total} 份`} kind={h.held < h.total ? "warn" : "valid"} />
        : <span className="t-meta faint" title="这个法域还没有常备文件">—</span>}</td>
      <td><span className="row gap8"><span className="t-meta muted ellipsis u-max-width-200px">{c.defaultPartyID ? store.party(c.defaultPartyID)?.name : "—"}</span>{c.status !== "active" && statusPill}</span></td>
    </tr>
  );
}

function alertInfo(store: ReturnType<typeof useApp>["store"], c: Company, next?: Obligation) {
  const alerts: string[] = [];
  const o = store.complianceOn ? next : undefined;
  const left = o ? daysLeft(o, store.today) : 999;
  if (o && left <= 30) alerts.push(left < 0 ? `合规事项“${o.rule.name}”已逾期` : `合规事项“${o.rule.name}”${left} 天后到期`);
  const files = store.companyFileAlerts(c);
  if (files.expired) alerts.push(`${files.expired} 份文件已逾期`);
  if (files.needsUpdate) alerts.push(`${files.needsUpdate} 份文件需更新`);
  if (files.expiring) alerts.push(`${files.expiring} 份文件即将到期`);
  if (files.unknown) alerts.push(`${files.unknown} 份文件日期待补`);
  if (files.fileMissing) alerts.push(`${files.fileMissing} 份文件的源文件不可用`);
  const severity = left < 0 || files.expired ? 2 : alerts.length ? 1 : 0;
  return { severity, text: alerts.join("，"), files };
}

export function ChangeRowMenu({ companyID, appointmentID, holdingID }: { companyID: string; appointmentID?: string; holdingID?: string }) {
  const { router } = useApp();
  return <ActionMenu icon="ellipsis" kind="quiet" size="small" align="end" ariaLabel="更多操作" entries={[
    item(holdingID ? "记录变更（股权转让）…" : "记录变更（离任或变更）…", "arrow.triangle.2.circlepath",
      () => router.open({ kind: "changeFrom", companyID, changeKind: holdingID ? "shareholderChange" : "directorChange", appointmentID, holdingID })),
  ]} />;
}


// MARK: - 档案清单








// MARK: - 历史版本



// MARK: - 合规事项


// MARK: - 变更记录


// MARK: - 自定义清单

export interface ItemDraft { name: string; category: string; validity: DocumentType["validity"]; months: number }
export const newItemDraft = (): ItemDraft => ({ name: "", category: "", validity: "permanent", months: 6 });

export function ArchiveItemFields({ draft, onChange }: { draft: ItemDraft; onChange: (d: ItemDraft) => void }) {
  const { store } = useApp();
  const cats = [...new Set(store.data.library.documentTypes.map((t) => t.category).filter(Boolean))].sort();
  const months = [...new Set([1, 3, 6, 12, 24, 36, draft.months])].sort((a, b) => a - b);
  return (
    <div className="col u-gap-18px">
      <FormGroup title="基本信息">
        <FieldRow label="名称"><TextField value={draft.name} onChange={(name) => onChange({ ...draft, name })} placeholder="例如：开曼注册办事处地址证明" autoFocus /></FieldRow>
        <FieldRow label="类别" hint="用于矩阵的列，跨法域把同类文件放在一起">
          <SelectField options={[["", "新类别（与名称相同）"] as [string, string], ...cats.map((c) => [c, c] as [string, string])]} value={draft.category} onChange={(category) => onChange({ ...draft, category })} minWidth={220} />
        </FieldRow>
      </FormGroup>
      <FormGroup title="有效期">
        <RadioGroup options={[["permanent", "长期有效"], ["monthsAfterIssue", "签发后若干个月"], ["expiryOnDocument", "按文件上的到期日"]] as [ItemDraft["validity"], string][]} value={draft.validity} onChange={(validity) => onChange({ ...draft, validity })} />
        {draft.validity === "monthsAfterIssue" && <FieldRow label="有效月数" hint="从签发日起算">
          <SelectField options={months.map((m) => [m, `${m} 个月`] as [number, string])} value={draft.months} onChange={(m) => onChange({ ...draft, months: m })} minWidth={140} />
        </FieldRow>}
      </FormGroup>
    </div>
  );
}

export function CompanyItemsSheet({ companyID, onClose }: { companyID: string; onClose: () => void }) {
  const { store } = useApp();
  const [creating, setCreating] = useState(false);
  const c = store.company(companyID);
  if (!c) return (
    <Modal onClose={onClose}><SheetScaffold title="找不到这家公司" subtitle="它可能已被删除。" width={420} trailing={<Button kind="primary" onClick={onClose}>关闭</Button>}><span /></SheetScaffold></Modal>
  );
  const jName = store.jurisdictionName(c.jurisdiction);
  const template = store.templateItems(c.jurisdiction);
  const a = c.archive ?? { added: [], removed: [], marks: {}, notes: {} };
  const current = store.itemIDs(c);
  const candidates = store.data.library.documentTypes.filter((t) => t.owner === "company" && !current.includes(t.id) && !nonArchiveTypeIDs.has(t.id) && (!t.jurisdictions.length || t.jurisdictions.includes(c.jurisdiction)));
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="调整常备文件" subtitle={`只调整 ${c.name} 的常备文件。${jName}所有公司通用的清单在“设置 → 法域与常备文件”里改。`} width={600} height={760}
        trailing={<Button kind="primary" onClick={onClose}>完成</Button>}>
        <div className="col u-gap-18px">
          <div className="col gap6">
            <FormGroup title={`${jName}通用文件类型`}>
              {!template.length && <span className="muted">{jName}还没有通用条目。</span>}
              {template.map((id) => <Checkbox key={id} checked={!a.removed.includes(id)} onChange={(on) => (on ? store.addItem(id, c.id) : store.removeItem(id, c.id))}>{store.docType(id)?.name ?? id}</Checkbox>)}
            </FormGroup>
            <span className="t-meta muted u-padding-left-4px">取消勾选只影响这家公司。已归档的文件不会删除，会出现在“其他文件”里。</span>
          </div>
          <FormGroup title="只给这家公司加的文件类型">
            {!a.added.length && <span className="muted">还没有单独加的文件类型。</span>}
            {a.added.map((id) => <div key={id} className="row"><span className="grow">{store.docType(id)?.name ?? id}</span><Button kind="quiet" size="small" onClick={() => store.dropItem(id, c.id)}>去掉</Button></div>)}
            <div className="row gap8">
              {candidates.length > 0 && <ActionMenu title="从已有类型添加" icon="plus" size="small" entries={candidates.map((t) => item(t.name, undefined, () => store.addItem(t.id, c.id)))} />}
              <Button size="small" icon="square.and.pencil" onClick={() => setCreating(true)}>新建文件类型…</Button>
            </div>
          </FormGroup>
        </div>
      </SheetScaffold>
      {creating && <NewCompanyItemSheet company={c} jName={jName} onClose={() => setCreating(false)} />}
    </Modal>
  );
}

function NewCompanyItemSheet({ company, jName, onClose }: { company: Company; jName: string; onClose: () => void }) {
  const { store } = useApp();
  const [draft, setDraft] = useState(newItemDraft());
  const [toTemplate, setToTemplate] = useState(false);
  const valid = !!draft.name.trim();
  const create = () => {
    if (!valid) return;
    const t = store.createItem({ name: draft.name.trim(), category: draft.category, jurisdiction: toTemplate ? company.jurisdiction : undefined, validity: draft.validity,
      months: draft.validity === "monthsAfterIssue" ? draft.months : undefined, scope: company.jurisdiction });
    if (!toTemplate) store.addItem(t.id, company.id);
    store.showToast(`已添加文件类型 ${t.name}`);
    onClose();
  };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="新建文件类型" subtitle={`加到 ${company.name} 的常备文件。`} width={520} onSubmit={create}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" disabled={!valid} onClick={create}>添加文件类型</Button></>}>
        <div className="col gap16">
          <ArchiveItemFields draft={draft} onChange={setDraft} />
          <FormGroup title="适用范围"><Checkbox checked={toTemplate} onChange={setToTemplate}>同时加到{jName}所有公司的通用条目</Checkbox></FormGroup>
        </div>
      </SheetScaffold>
    </Modal>
  );
}

void useMemo;
