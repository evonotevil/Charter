// 股权结构（5.1）：按设计系统的 StructureChart 重做。
// 节点是带 4px 底边的立体卡片，点阵背景；公司用方形法域徽章（按品牌着色），个人用圆形紫色头像；
// 连线 2px 圆角折线，比例写在浅绿小胶囊里；无依据为虚线，代持为琥珀色。
// 点选节点高亮整条控制链并在右侧出摘要；双击打开。搜索并居中、折叠、以它为中心、键盘切换、导出图片；另有缩进列表视图。

import { cmdKey } from "../ui/keys";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Day } from "../domain/day";
import * as D from "../domain/day";
import { type Company, type Holding, type NodeRef, isActiveOn, ref, sameRef, refKey, latinPad, hasBasis } from "../domain/models";
import { indirectPortfolio, percentLabel } from "../domain/engine";
import { safeName } from "../domain/folder";
import { buildSnapshot, focusChain, timelineStops } from "../domain/graph";
import { NODE_H, NODE_W, type TreeLayout, chainOf, layoutTree, pathLength } from "../domain/tree";
import { useApp } from "../state/hooks";
import type { ShareholderStatus, Store } from "../state/store";
import { platform } from "../platform/platform";
import { requestSampleDemo } from "../state/demo";
import { reducedMotion } from "../ui/motion";
import { Icon } from "../ui/Icon";
import { hasActiveModal, ActionMenu, Avatar, shortcutLabel, Button, Card, EmptyStateView, JurisdictionBadge, PageHeader, Pill, item, divider , Segmented , Note } from "../ui/kit";
import { badgeText } from "../ui/kit";
import { companyTint } from "../ui/uistyle";
import { tok } from "../ui/lighttokens";
import { CompanyChips } from "./PropChips";
import { GroupFilter } from "./Companies";
import { leftText } from "./InfoCard";
import "./layout557.css";

// MARK: - 股东核对的展示

export const holderStatusLabel = (s: ShareholderStatus) => (s.kind === "missing" ? "没有股东" : s.kind === "partial" ? `合计 ${percentLabel(s.total)}` : s.kind === "pending" ? s.short[0] + (s.short.length > 1 ? ` 等 ${s.short.length} 项` : "") : "完整");
export const holderStatusDetail = (s: ShareholderStatus) => s.kind === "missing" ? "还没有录入任何股东。"
  : s.kind === "partial" ? `已录入的股东合计 ${percentLabel(s.total)}，另有 ${percentLabel(Math.max(0, 100 - s.total))} 未录入。`
    : s.kind === "pending" ? s.reasons.join("；") + "。" : "股东比例合计 100%，信息齐全。";
export const holderStatusColor = (s: ShareholderStatus) => ({ missing: "var(--red)", partial: "var(--amber)", pending: "var(--amber-text)", complete: "var(--green)" })[s.kind];
const holderStatusTone = (s: ShareholderStatus) => (s.kind === "missing" ? "bad" : s.kind === "complete" ? "valid" : "warn") as "bad" | "valid" | "warn";

const viewKey = "structure.view";
const LEVEL_MS = 440;

type Xf = { x: number; y: number; k: number };
const clampK = (k: number) => Math.min(2.5, Math.max(0.25, k));

export function StructureView() {
  const { store, router } = useApp();
  const [view, setViewState] = useState<"chart" | "list">(() => (platform().prefGet(viewKey) === "list" ? "list" : "chart"));
  const setView = (v: "chart" | "list") => { setViewState(v); platform().prefSet(viewKey, v); };
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [center, setCenter] = useState<string | null>(null);
  const [personSel, setPersonSel] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [stopIndex, setStopIndex] = useState<number | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const chartApi = useRef<{ centerOn: (k: string) => void; fit: () => void } | null>(null);

  const group = router.groupFilter;
  const dataVersion = [store.data.companies, store.data.holdings, store.data.groups, store.data.people, store.today] as const;
  const scope = (day?: Day) => store.brandScope(group, day);
  const stops = useMemo(() => timelineStops(store.data.holdings, scope() ?? new Set(store.data.companies.map((c) => c.id)), store.today), [group, ...dataVersion]);
  useEffect(() => { setStopIndex(null); setCenter(null); setCollapsed(new Set()); }, [group]);
  useEffect(() => { if (!showHistory) setStopIndex(null); }, [showHistory]);
  const asOf = showHistory && stops.length ? stops[Math.min(stopIndex ?? stops.length - 1, stops.length - 1)] : store.today;
  const isToday = asOf === store.today;

  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of store.data.companies) m.set("company:" + c.id, c.name);
    for (const p of store.data.people) m.set("person:" + p.id, p.name);
    return m;
  }, [store.data.companies, store.data.people]);
  const snapshot = useMemo(() => buildSnapshot({ dissolvedOn: dissolvedDates(store), today: store.today, companies: store.data.companies, holdings: store.data.holdings, scope: scope(asOf), asOf, names, savedPositions: new Map() }), [asOf, group, ...dataVersion]);
  const allKeys = new Set(snapshot.nodes.map(refKey));
  const centerKey = center && allKeys.has(center) ? center : null;
  const layout = useMemo(() => layoutTree({ nodes: snapshot.nodes, holdings: snapshot.activeHoldings, collapsed, names, only: centerKey ? chainOf(centerKey, snapshot.activeHoldings) : null }),
    [snapshot, collapsed, centerKey, names]);

  const selectedKey = personSel && layout.nodes.has(personSel) ? personSel
    : router.selectedCompanyID && allKeys.has("company:" + router.selectedCompanyID) ? "company:" + router.selectedCompanyID : null;
  const select = (k: string | null) => {
    if (k?.startsWith("person:")) { setPersonSel(k); router.set("selectedCompanyID", null); }
    else { setPersonSel(null); router.set("selectedCompanyID", k ? k.slice(8) : null); }
  };
  const selRef = selectedKey ? toRef(selectedKey) : null;
  const chain = useMemo(() => focusChain(selRef, snapshot.activeHoldings), [selectedKey, snapshot]);
  const open = (k: string) => { const r = toRef(k); if (r.kind === "company") { router.companyTab = 0; router.openCompany(r.id); } else router.openPerson(r.id); };
  const toggleFold = (k: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  // 搜索：名称、别名、注册编号
  const q = query.trim().toLowerCase();
  const matches = useMemo(() => !q ? [] : snapshot.nodes.map(refKey).filter((k) => {
    const r = toRef(k);
    if (r.kind === "company") { const c = store.company(r.id); return !!c && [c.name, ...c.formerNames, ...c.aliases, c.registrationNumber].join(" ").toLowerCase().includes(q); }
    const p = store.person(r.id); return !!p && [p.name, ...p.aliases].join(" ").toLowerCase().includes(q);
  }), [q, snapshot]);
  const jump = (k: string) => {
    // 被折叠藏起来的：展开它的上级；不在“以它为中心”范围内的：退出中心模式
    if (centerKey && !chainOf(centerKey, snapshot.activeHoldings).has(k)) setCenter(null);
    if (collapsed.size && !layout.nodes.has(k)) {
      const ancestors = new Set<string>([k]);
      const parents = new Map<string, string[]>();
      for (const h of snapshot.activeHoldings) {
        const child = "company:" + h.companyID;
        const holders = parents.get(child) ?? [];
        holders.push(refKey(h.holder));
        parents.set(child, holders);
      }
      const expanded = new Set(collapsed);
      for (const child of ancestors) {
        for (const holder of parents.get(child) ?? []) {
          if (holder === k) continue;
          expanded.delete(holder);
          ancestors.add(holder);
        }
      }
      setCollapsed(expanded);
    }
    select(k);
    requestAnimationFrame(() => requestAnimationFrame(() => chartApi.current?.centerOn(k)));
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (!hasActiveModal() && cmdKey(e) && e.key.toLowerCase() === "f") { e.preventDefault(); search.current?.focus(); search.current?.select(); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  if (!store.data.companies.length) return (
    <div className="page"><div className="page-inner">
      <PageHeader title="股权结构" />
      <Card>
        <EmptyStateView symbol="point.3.connected.trianglepath.dotted" art="folder" title="还没有公司" message="从最上层的控股公司开始建，下面的公司选它做股东，结构图会自己连起来。" actionTitle="新建公司" action={() => router.open({ kind: "newCompany" })} />
        <div className="row u-justify-content-center"><Button onClick={() => requestSampleDemo(platform())}>先看示例数据</Button></div>
      </Card>
    </div></div>
  );

  const g = store.group(group);
  const excluded = g?.excludedCompanyIDs?.length ?? 0;
  const checkOn = router.structureCheck;
  const unchecked = checkOn ? snapshot.companies.filter((c) => store.shareholderCheckApplies(c) && store.shareholderStatus(c.id, asOf).kind !== "complete").length : 0;
  return (
    <div className="page-fill">
      <PageHeader title="股权结构"
        subtitle={isToday ? `${snapshot.companies.length} 家公司，${snapshot.activeHoldings.length} 条持股${snapshot.activeHoldings.filter((h) => !hasBasis(h)).length ? `，其中 ${snapshot.activeHoldings.filter((h) => !hasBasis(h)).length} 条无依据` : ""}${centerKey ? ` · 只看“${names.get(centerKey)}”的上下游` : ""}`
          : <span className="amber-text u-font-weight-fw-strong">历史视图：{D.year(asOf)} 年末的持股。</span>}>
        <Button kind="primary" icon="plus" title={`新建公司（${shortcutLabel("N", true)}）`} onClick={() => router.open({ kind: "newCompany" })}>新建公司</Button>
      </PageHeader>
      <div className="toolbar">
        {store.data.groups.length > 0 && <GroupFilter />}
        {g && excluded > 0 && <button className="link nav t-meta" title={`这些公司股权能推导到，但你把它们排除在${latinPad(g.name)}之外`} onClick={() => router.openSettings("groups", g.id)}>已排除 {excluded} 家</button>}
        <span className="spacer" />
        <div className="search structure-search">
          <Icon name="magnifyingglass" size={14} />
          <input ref={search} className="field" value={query} placeholder="搜索并定位" title={`搜索并定位（${shortcutLabel("F")}）`} aria-label="在结构图中搜索"
            onChange={(e) => setQuery(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && matches[0]) jump(matches[0]); if (e.key === "Escape") { e.stopPropagation(); setQuery(""); } }} />
          {q && <span className="t-meta muted u-position-absolute u-right-10px">{matches.length ? `${matches.length} 个` : "没有"}</span>}
        </div>
        <Segmented ariaLabel="视图" value={view} onChange={setView} options={[["chart", <><Icon name="point.3.connected.trianglepath.dotted" size={13} />结构图</>], ["list", <><Icon name="list.bullet.indent" size={13} />列表</>]]} />
        {checkOn && <button className="choice-chip on" aria-pressed title="关闭股东核对" onClick={() => router.set("structureCheck", false)}>核对股东{unchecked ? ` · ${unchecked}` : ""}<Icon name="xmark" size={9} /></button>}
        {stops.length > 1 && <button className={`choice-chip ${showHistory ? "on" : ""}`} aria-pressed={showHistory} title="回看历年的持股结构" onClick={() => setShowHistory(!showHistory)}>历史</button>}
        <ActionMenu icon="ellipsis" ariaLabel="更多" align="end" showsChevron={false} entries={[
          ...(stops.length > 1 ? [item(showHistory ? "关闭历史视图" : "回看历年持股…", "clock.arrow.circlepath", () => setShowHistory(!showHistory))] : []),
          item(checkOn ? "关闭股东核对" : "核对股东录入情况", "checklist", () => router.set("structureCheck", !checkOn)),
          item("查询链条…", "arrow.triangle.branch", () => router.open({ kind: "chainQuery", from: selRef?.kind === "person" ? selRef : undefined, to: selRef?.kind === "company" ? selRef.id : undefined }), { shortcut: shortcutLabel("L") }),
          ...(centerKey ? [item("显示全部", "arrow.up.left.and.arrow.down.right", () => setCenter(null))] : []),
          ...(collapsed.size ? [item("全部展开", "chevron.down", () => setCollapsed(new Set()))] : []),
          divider,
          item("导出图片（PNG）…", "square.and.arrow.up", () => void exportChart(store, layout, store.filterName(group), asOf, false)),
          item("导出 PDF…", "doc.text", () => void exportChart(store, layout, store.filterName(group), asOf, true)),
        ]} />
      </div>
      {showHistory && stops.length > 1 && <Segmented ariaLabel="历史年份" className="seg-scroll" value={asOf} onChange={(d) => setStopIndex(stops.indexOf(d))} options={stops.map((d) => [d, <span className="num">{d === store.today ? "今天" : D.year(d)}</span>])} />}
      <div className="row grow structure-workspace">
        {view === "chart"
          ? <Chart layout={layout} snapshotKey={`${group ?? "all"}|${centerKey ?? ""}|${asOf}`} chain={chain} selectedKey={selectedKey} select={select} open={open} toggleFold={toggleFold}
              matches={new Set(matches)} checkOn={checkOn && isToday} asOf={asOf} totals={snapshot.totalsByCompany} api={chartApi} isToday={isToday} />
          : <TreeList layout={layout} holdings={snapshot.activeHoldings} collapsed={collapsed} toggleFold={toggleFold} selectedKey={selectedKey} select={select} open={open} matches={new Set(matches)} checkOn={checkOn && isToday} asOf={asOf} />}
        {selectedKey && <aside className="chart-side" aria-label="摘要">
          <Summary key={selectedKey} k={selectedKey} asOf={asOf} isToday={isToday} centered={centerKey === selectedKey}
            onCenter={() => { setCenter(centerKey === selectedKey ? null : selectedKey); setCollapsed(new Set()); }} onClose={() => select(null)} open={() => open(selectedKey)} />
          {checkOn && <CheckList companies={snapshot.companies} asOf={asOf} onPick={(c) => jump("company:" + c.id)} />}
        </aside>}
        {!selectedKey && checkOn && <aside className="chart-side"><CheckList companies={snapshot.companies} asOf={asOf} onPick={(c) => jump("company:" + c.id)} /></aside>}
      </div>
    </div>
  );
}

const toRef = (k: string): NodeRef => { const i = k.indexOf(":"); return ref(k.slice(0, i) as "company" | "person", k.slice(i + 1)); };

// MARK: - 结构图

type ChartProps = {
  layout: TreeLayout; snapshotKey: string; chain: { nodes: Set<string>; edges: Set<string> }; selectedKey: string | null; select: (k: string | null) => void; open: (k: string) => void;
  toggleFold: (k: string) => void; matches: Set<string>; checkOn: boolean; asOf: Day; totals: Map<string, number>; api: React.MutableRefObject<{ centerOn: (k: string) => void; fit: () => void } | null>; isToday: boolean;
};

function Chart({ layout, snapshotKey, chain, selectedKey, select, open, toggleFold, matches, checkOn, asOf, totals, api, isToday }: ChartProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 800, h: 500 });
  const [xf, setXf] = useState<Xf>({ x: 0, y: 0, k: 1 });
  const [animating, setAnimating] = useState(false);
  const animatingRef = useRef(false);
  const animationTimer = useRef<number>();
  const compositingTimer = useRef<number>();
  const userMoved = useRef(false);
  const xfRef = useRef(xf);
  const scrollPad = Math.max(size.w, size.h) + 64;
  const scrollPadRef = useRef(scrollPad);
  const commitXf = (next: Xf) => { xfRef.current = next; setXf(next); };

  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(el);
    setSize({ w: el.clientWidth, h: el.clientHeight });
    return () => ro.disconnect();
  }, []);

  const stopSmooth = (keepRenderedPosition: boolean) => {
    if (!animatingRef.current) return;
    if (animationTimer.current !== undefined) window.clearTimeout(animationTimer.current);
    animationTimer.current = undefined;
    if (keepRenderedPosition && canvas.current) {
      const matrix = new DOMMatrixReadOnly(getComputedStyle(canvas.current).transform);
      const rendered = { x: scrollPad - (wrap.current?.scrollLeft ?? scrollPad), y: scrollPad - (wrap.current?.scrollTop ?? scrollPad), k: matrix.a };
      commitXf(rendered);
    }
    animatingRef.current = false;
    setAnimating(false);
  };
  const beginDirectManipulation = () => {
    if (compositingTimer.current !== undefined) window.clearTimeout(compositingTimer.current);
    compositingTimer.current = undefined;
    wrap.current?.setAttribute("data-directing", "true");
  };
  const finishDirectManipulation = () => {
    if (compositingTimer.current !== undefined) window.clearTimeout(compositingTimer.current);
    compositingTimer.current = window.setTimeout(() => {
      compositingTimer.current = undefined;
      wrap.current?.removeAttribute("data-directing");
    }, 180);
  };
  const smooth = (next: Xf) => {
    if (reducedMotion()) { stopSmooth(false); commitXf(next); return; }
    if (animationTimer.current !== undefined) window.clearTimeout(animationTimer.current);
    animatingRef.current = true;
    setAnimating(true); commitXf(next);
    animationTimer.current = window.setTimeout(() => {
      animationTimer.current = undefined;
      animatingRef.current = false;
      setAnimating(false);
    }, 340);
  };
  useEffect(() => () => {
    if (animationTimer.current !== undefined) window.clearTimeout(animationTimer.current);
    if (compositingTimer.current !== undefined) window.clearTimeout(compositingTimer.current);
  }, []);
  const fitXf = (): Xf => {
    // 太大的图不缩到看不清：最小 55%，从顶层居中开始，其余拖动或滚动查看
    const k = Math.max(0.85, clampK(Math.min((size.w - 48) / layout.width, (size.h - 72) / layout.height, 1.1)));
    const top = layout.roots.map((r) => layout.nodes.get(r)!).filter(Boolean);
    const cx = layout.width * k <= size.w ? (size.w - layout.width * k) / 2
      : size.w / 2 - (top.length ? (Math.min(...top.map((n) => n.x)) + Math.max(...top.map((n) => n.x))) / 2 : layout.width / 2) * k;
    return { k, x: Math.min(24, Math.max(size.w - layout.width * k - 24, cx)) === cx ? cx : Math.min(24, Math.max(size.w - layout.width * k - 24, cx)), y: Math.max(36, (size.h - layout.height * k) / 2) };
  };
  const fit = (anim = true) => { userMoved.current = false; anim ? smooth(fitXf()) : commitXf(fitXf()); };
  const centerOn = (k: string) => {
    const n = layout.nodes.get(k); if (!n) return;
    const z = Math.max(xfRef.current.k, 0.8);
    userMoved.current = true;
    smooth({ k: z, x: size.w / 2 - n.x * z, y: size.h / 2 - n.y * z });
  };
  api.current = { centerOn, fit };

  // 筛选、切换中心后自动缩放到合适视野；用户手动缩放或拖动过就不再自动调整（直到下次筛选）。
  const lastKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (lastKey.current !== snapshotKey) { lastKey.current = snapshotKey; userMoved.current = false; commitXf(fitXf()); return; }
    if (!userMoved.current) commitXf(fitXf());
  }, [snapshotKey, layout, size.w, size.h]);

  // 生长动画：首次打开和切换品牌后整棵树按层生长；之后只让新增的节点和连线生长。
  const [grow, setGrow] = useState<Map<string, number> | null>(null);
  const seen = useRef<{ key: string; nodes: Set<string> } | null>(null);
  useLayoutEffect(() => {
    const keys = new Set(layout.nodes.keys());
    const group = snapshotKey.split("|")[0];
    const prev = seen.current;
    let m: Map<string, number>;
    if (!prev || prev.key !== group) {
      const maxL = Math.max(0, ...[...layout.nodes.values()].map((n) => n.layer));
      m = new Map([...layout.nodes.values()].map((n) => [n.key, maxL > 3 ? Math.min(n.layer, 2) : n.layer]));
    } else m = new Map([...keys].filter((k) => !prev.nodes.has(k)).map((k) => [k, 0]));
    seen.current = { key: group, nodes: keys };
    if (!m.size || reducedMotion()) { setGrow(null); return; }
    setGrow(m);
    const total = (Math.max(...m.values()) + 1) * LEVEL_MS + 400;
    const t = window.setTimeout(() => setGrow(null), total);
    return () => window.clearTimeout(t);
  }, [layout]);

  // 普通双指滚动由浏览器合成器原生平移。只有指针位于图内且 ⌘/Ctrl
  // 有效时，才临时安装可取消的 wheel 监听，避免缩放整个应用。没有修饰键时
  // 始终只有 passive 监听，不会把普通滚动变成等待主线程的阻塞区域。
  useEffect(() => {
    const el = wrap.current; if (!el) return;
    let pointerInside = false;
    let modifierDown = false;
    let blocking = false;
    let gestureTimer: number | undefined;
    const zoomWheel = (e: WheelEvent) => {
      userMoved.current = true;
      stopSmooth(true);
      beginDirectManipulation();
      finishDirectManipulation();
      const r = el.getBoundingClientRect(), ax = e.clientX - r.left, ay = e.clientY - r.top;
      const cur = xfRef.current, factor = Math.exp(-e.deltaY * 0.01), k = clampK(cur.k * factor);
      commitXf({ k, x: ax - ((ax - cur.x) / cur.k) * k, y: ay - ((ay - cur.y) / cur.k) * k });
    };
    const blockedWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      zoomWheel(e);
      if (!modifierDown) refreshGestureTrap();
    };
    const removeBlocker = () => {
      if (!blocking) return;
      blocking = false;
      el.removeEventListener("wheel", blockedWheel);
    };
    const installBlocker = () => {
      if (blocking || !pointerInside) return;
      blocking = true;
      el.addEventListener("wheel", blockedWheel, { passive: false });
    };
    function refreshGestureTrap() {
      if (gestureTimer !== undefined) window.clearTimeout(gestureTimer);
      installBlocker();
      gestureTimer = window.setTimeout(() => {
        gestureTimer = undefined;
        if (!modifierDown) removeBlocker();
      }, 180);
    }
    const passiveWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        if (blocking) return;
        // Physical pinch can report Ctrl without a keyboard event. The first event
        // reaches this passive path; Chromium's visual pinch remains at scale 1,
        // then subsequent events in the gesture are locally cancelled.
        zoomWheel(e);
        refreshGestureTrap();
        return;
      }
      userMoved.current = true;
      stopSmooth(true);
    };
    const pointerState = (e: PointerEvent) => {
      pointerInside = true;
      modifierDown = e.ctrlKey || e.metaKey;
      if (modifierDown) installBlocker(); else if (gestureTimer === undefined) removeBlocker();
    };
    const pointerLeave = () => {
      pointerInside = false;
      modifierDown = false;
      if (gestureTimer !== undefined) window.clearTimeout(gestureTimer);
      gestureTimer = undefined;
      removeBlocker();
    };
    const keyDown = (e: KeyboardEvent) => {
      if (!pointerInside || (e.key !== "Control" && e.key !== "Meta") && !e.ctrlKey && !e.metaKey) return;
      modifierDown = true;
      installBlocker();
    };
    const keyUp = (e: KeyboardEvent) => {
      if (e.key !== "Control" && e.key !== "Meta") return;
      modifierDown = e.ctrlKey || e.metaKey;
      if (!modifierDown && gestureTimer === undefined) removeBlocker();
    };
    const blur = () => {
      modifierDown = false;
      if (gestureTimer !== undefined) window.clearTimeout(gestureTimer);
      gestureTimer = undefined;
      removeBlocker();
    };
    el.addEventListener("wheel", passiveWheel, { passive: true });
    el.addEventListener("pointerenter", pointerState);
    el.addEventListener("pointermove", pointerState);
    el.addEventListener("pointerleave", pointerLeave);
    window.addEventListener("keydown", keyDown);
    window.addEventListener("keyup", keyUp);
    window.addEventListener("blur", blur);
    return () => {
      if (gestureTimer !== undefined) window.clearTimeout(gestureTimer);
      removeBlocker();
      el.removeEventListener("wheel", passiveWheel);
      el.removeEventListener("pointerenter", pointerState);
      el.removeEventListener("pointermove", pointerState);
      el.removeEventListener("pointerleave", pointerLeave);
      window.removeEventListener("keydown", keyDown);
      window.removeEventListener("keyup", keyUp);
      window.removeEventListener("blur", blur);
    };
  }, [scrollPad]);

  // State stores the chart position used by fit/center/zoom. Native scrolling updates
  // the ref without rerendering the graph on every trackpad event.
  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    if (scrollPadRef.current !== scrollPad) {
      const previousPad = scrollPadRef.current;
      scrollPadRef.current = scrollPad;
      if (userMoved.current) {
        const current = { ...xfRef.current,
          x: previousPad - el.scrollLeft,
          y: previousPad - el.scrollTop };
        commitXf(current);
        el.scrollTo({ left: scrollPad - current.x, top: scrollPad - current.y });
      } else {
        const desired = xfRef.current;
        el.scrollTo({ left: scrollPad - desired.x, top: scrollPad - desired.y });
      }
      return;
    }
    el.scrollTo({ left: scrollPad - xf.x, top: scrollPad - xf.y,
      behavior: animating && !reducedMotion() ? "smooth" : "auto" });
  }, [xf, scrollPad, animating]);

  // 5.3.1：pad/原生滚动位置迁移完成后，再把选中节点和左右一段关系留在安全区内；
  // 只平移，不改缩放。这样右侧摘要改变 viewport 宽度时不会被 stale React state 覆盖。
  useLayoutEffect(() => {
    if (!selectedKey || !size.w) return;
    const n = layout.nodes.get(selectedKey); if (!n) return;
    const { k, x, y } = xfRef.current;
    const padX = 150 * k + 32, padY = 70 * k + 32;
    const sx = x + n.x * k, sy = y + n.y * k;
    const dx = sx < padX ? padX - sx : sx > size.w - padX ? size.w - padX - sx : 0;
    const dy = sy < padY ? padY - sy : sy > size.h - padY ? size.h - padY - sy : 0;
    if (dx || dy) smooth({ k, x: x + dx, y: y + dy });
  }, [selectedKey, size.w, size.h, scrollPad]);

  const scrolled = () => {
    const el = wrap.current; if (!el) return;
    const cur = xfRef.current;
    xfRef.current = { ...cur, x: scrollPad - el.scrollLeft, y: scrollPad - el.scrollTop };
  };
  const zoomBy = (f: number) => {
    userMoved.current = true;
    const cur = xfRef.current, k = clampK(cur.k * f);
    smooth({ k, x: size.w / 2 - ((size.w / 2 - cur.x) / cur.k) * k, y: size.h / 2 - ((size.h / 2 - cur.y) / cur.k) * k });
  };

  const panStart = (e: React.PointerEvent) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest(".node, .chart-tools, .chart-legend")) return;
    const sx = e.clientX, sy = e.clientY;
    stopSmooth(true);
    const startLeft = wrap.current?.scrollLeft ?? 0, startTop = wrap.current?.scrollTop ?? 0;
    let moved = false;
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      if (!moved) beginDirectManipulation();
      moved = true; userMoved.current = true;
      if (wrap.current) {
        wrap.current.scrollLeft = startLeft - ev.clientX + sx;
        wrap.current.scrollTop = startTop - ev.clientY + sy;
      }
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      el.removeEventListener("lostpointercapture", cancel);
      if (moved) finishDirectManipulation(); else select(null);
    };
    const cancel = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", cancel);
      el.removeEventListener("lostpointercapture", cancel);
      if (moved) finishDirectManipulation();
    };
    el.addEventListener("pointermove", move); el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", cancel); el.addEventListener("lostpointercapture", cancel);
  };

  // 键盘：↑ 上级、↓ 下级、← → 同层相邻；回车打开，Esc 取消选择，空格折叠。
  const onKey = (e: React.KeyboardEvent) => {
    if (e.target !== e.currentTarget) return;
    const cur = selectedKey ? layout.nodes.get(selectedKey) : undefined;
    const go = (k?: string) => {
      e.preventDefault();
      if (!k) return;
      select(k);
      const n = layout.nodes.get(k)!, cur = xfRef.current;
      const sx = cur.x + n.x * cur.k, sy = cur.y + n.y * cur.k;
      if (sx < 60 || sy < 60 || sx > size.w - 60 || sy > size.h - 60) centerOn(k);
    };
    if (!cur) { if (e.key.startsWith("Arrow")) go(layout.roots[0]); return; }
    const row = layout.layers[cur.layer];
    const near = (list: string[]) => list.sort((a, b) => Math.abs(layout.nodes.get(a)!.x - cur.x) - Math.abs(layout.nodes.get(b)!.x - cur.x))[0];
    if (e.key === "ArrowUp") go(near([...cur.parents]));
    else if (e.key === "ArrowDown") go(near([...cur.children]));
    else if (e.key === "ArrowLeft") go(row[row.indexOf(cur.key) - 1]);
    else if (e.key === "ArrowRight") go(row[row.indexOf(cur.key) + 1]);
    else if (e.key === "Enter") { e.preventDefault(); open(cur.key); }
    else if (e.key === " ") { e.preventDefault(); if (cur.children.length || cur.folded) toggleFold(cur.key); }
    else if (e.key === "Escape") { e.preventDefault(); select(null); }
  };

  const focusing = !!selectedKey;
  return (
    <div className={`chart-wrap ${animating ? "animating" : ""} ${focusing ? "focusing" : ""} ${xf.k < 0.6 ? "lod" : ""}`} style={{ ["--k" as any]: xf.k }}>
      <div ref={wrap} className="chart-viewport" tabIndex={0} onScroll={scrolled} onKeyDown={onKey} onPointerDown={panStart}
        role="application" aria-label="股权结构图。方向键在节点间移动，回车打开，空格折叠。">
        <div className="chart-scroll-space" style={{
          width: Math.max(size.w + scrollPad * 2, layout.width * xf.k + scrollPad * 2),
          height: Math.max(size.h + scrollPad * 2, layout.height * xf.k + scrollPad * 2),
        }}>
          <div ref={canvas} className="chart-canvas" style={{ left: scrollPad, top: scrollPad, width: layout.width, height: layout.height, transform: `scale(${xf.k})` }}>
            <ChartDrawing layout={layout} chain={chain} selectedKey={selectedKey} select={select} open={open} toggleFold={toggleFold}
              matches={matches} checkOn={checkOn} asOf={asOf} totals={totals} isToday={isToday} wrap={wrap} grow={grow} />
          </div>
        </div>
      </div>
      <div className="chart-legend" aria-hidden><span><i />有依据</span><span><i className="pending" />无依据</span><span><i className="nominee" />代持</span></div>
      <div className="chart-tools">
        <Button size="small" icon="minus" ariaLabel="缩小" onClick={() => zoomBy(1 / 1.2)} />
        <Button size="small" onClick={() => fit()} title="缩放到合适视野"><span className="num">{Math.round(xf.k * 100)}%</span></Button>
        <Button size="small" icon="plus" ariaLabel="放大" onClick={() => zoomBy(1.2)} />
      </div>
    </div>
  );
}

// 平移和缩放只移动画布。节点和连线在数据、选中项或生长动画改变时才重绘。
const ChartDrawing = memo(function ChartDrawing({ layout, chain, selectedKey, select, open, toggleFold, matches, checkOn, asOf, totals, isToday, wrap, grow }:
  Omit<ChartProps, "snapshotKey" | "api"> & { wrap: React.RefObject<HTMLDivElement>; grow: Map<string, number> | null }) {
  const { store } = useApp();
  const focusing = !!selectedKey;
  const lvl = (k: string) => grow?.get(k);
  return (
    <>
      <svg className="edges u-position-absolute u-inset-0 u-overflow-visible u-pointer-events-none" width={layout.width} height={layout.height} aria-hidden>
        {layout.edges.map((e) => {
          const hl = chain.edges.has(e.holding.id);
          const l = lvl(e.to);
          const len = pathLength(e.points);
          const growing = l !== undefined;
          return <path key={e.id} d={e.path} className={`${!hasBasis(e.holding) ? "pending" : ""} ${e.holding.isNominee ? "nominee" : ""} ${hl ? "hl" : ""} ${growing ? "grow" : ""}`}
            style={growing ? { ["--len" as any]: len, animationDelay: `${Math.max(0, l - 1) * LEVEL_MS + (l ? 80 : 0)}ms` } : undefined} />;
        })}
        {layout.edges.map((e) => {
          const hl = chain.edges.has(e.holding.id);
          const text = e.holding.isNominee ? `代持 ${percentLabel(e.holding.percent)}` : percentLabel(e.holding.percent);
          const w = [...text].reduce((a, ch) => a + (ch.codePointAt(0)! > 0x2e80 ? 11 : 7), 16);
          const l = lvl(e.to);
          return <g key={e.id + "l"} className={`lbl ${hl ? "hl" : ""} ${e.holding.isNominee ? "nominee" : ""} ${l !== undefined ? "grow" : ""}`} style={l !== undefined ? { animationDelay: `${l * LEVEL_MS}ms` } : undefined}>
            <rect x={e.label.x - w / 2} y={e.label.y - 10} width={w} height={20} rx={10} />
            <text x={e.label.x} y={e.label.y + 4} textAnchor="middle">{text}</text>
          </g>;
        })}
      </svg>
      {[...layout.nodes.values()].map((n) => {
        const sel = n.key === selectedKey;
        const l = lvl(n.key);
        return (
          <div key={n.key} className={`node ${chain.nodes.has(n.key) && focusing ? "chain" : ""} ${matches.has(n.key) ? "match" : ""} ${l !== undefined ? "grow" : ""}`} aria-current={sel || undefined}
            role="group" aria-label={store.nameOf(n.ref)} title={store.nameOf(n.ref)}
            style={{ left: n.x - NODE_W / 2, top: n.y - NODE_H / 2, width: NODE_W, height: NODE_H, ...(l !== undefined ? { animationDelay: `${l * LEVEL_MS}ms` } : null) }}
            onClick={(e) => { e.stopPropagation(); select(n.key); wrap.current?.focus({ preventScroll: true }); }} onDoubleClick={() => open(n.key)}>
            <NodeBody n={n.ref} isToday={isToday} />
            {(n.folded || n.children.length > 0) && <button className="fold" title={n.folded ? (n.hiddenBelow ? `展开下面 ${n.hiddenBelow} 家` : "展开下属连线") : "收起下级"} aria-label={n.folded ? "展开" : "收起"}
              onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); toggleFold(n.key); }}><Icon name={n.folded ? "plus" : "minus"} size={8} strokeWidth={3} />{n.hiddenBelow || null}</button>}
            {checkOn && n.ref.kind === "company" && (() => { const c = store.company(n.ref.id); if (!c || !store.shareholderCheckApplies(c)) return null; const st = store.shareholderStatus(c.id, asOf);
              return st.kind !== "complete" && <span className={`pill ${holderStatusTone(st)} u-position-absolute u-right-m8 u-top-m11 u-height-20px`}>{holderStatusLabel(st)}</span>; })()}
            {n.ref.kind === "company" && (totals.get(n.ref.id) ?? 0) > 100.005 && <span className="u-position-absolute u-left-0 u-right-0 u-bottom-m24 u-display-flex u-justify-content-center"><Pill text={`合计 ${percentLabel(totals.get(n.ref.id) ?? 0)}`} kind="bad" /></span>}
            {n.ref.kind === "company" && (totals.get(n.ref.id) ?? 0) < 99.5 && (totals.get(n.ref.id) ?? 0) > 0 && !n.children.length && <span className="t-label u-position-absolute u-left-0 u-right-0 u-bottom-m20 u-text-align-center">另有 {percentLabel(100 - (totals.get(n.ref.id) ?? 0))} 未录入</span>}
          </div>
        );
      })}
    </>
  );
});

function NodeBody({ n, isToday }: { n: NodeRef; isToday: boolean }) {
  const { store } = useApp();
  if (n.kind === "person") {
    const p = store.person(n.id);
    const nominee = store.data.holdings.some((h) => h.holder.kind === "person" && h.holder.id === n.id && h.isNominee);
    return <>
      <Avatar name={p?.name ?? "?"} size={36} dashed={nominee} />
      <span className="col u-min-width-0"><span className="nm name-2">{p?.name}</span><span className="sub">{nominee ? "名义股东" : "个人股东"}</span></span>
    </>;
  }
  const c = store.company(n.id);
  const g = store.brandOf(n.id);
  const color = g ? store.brandColor(g) : null;
  const next = isToday ? store.openObligations.find((o) => o.company.id === n.id) : undefined;
  const left = next ? D.daysBetween(store.today, next.due) : 999;
  const sub = left < 0 ? `逾期：${next!.rule.name}` : left <= 30 ? `${left} 天后：${next!.rule.name}` : store.jurisdictionName(c?.jurisdiction ?? "");
  return <>
    <span className="u-display-inline-flex" data-tip={g ? g.name : "各品牌共用"}><JurisdictionBadge code={c?.jurisdiction ?? ""} size={36} tint={companyTint(store, n.id)} /></span>
    <span className="col u-min-width-0">
      <span className="nm name-2" title={c?.name}>{c?.name}</span>
      <span className="sub ellipsis" style={left <= 30 ? { color: left < 0 ? "var(--red-text)" : "var(--amber-text)", fontWeight: 700 } : undefined}>{sub}</span>
    </span>
  </>;
}

// MARK: - 列表视图（缩进）

function TreeList({ layout, holdings, collapsed, toggleFold, selectedKey, select, open, matches, checkOn, asOf }: {
  layout: TreeLayout; holdings: Holding[]; collapsed: Set<string>; toggleFold: (k: string) => void; selectedKey: string | null; select: (k: string) => void; open: (k: string) => void;
  matches: Set<string>; checkOn: boolean; asOf: Day;
}) {
  const { store } = useApp();
  const rows: { key: string; depth: number; via?: Holding; path: string; repeat: boolean }[] = [];
  const shown = new Set<string>();
  const walk = (k: string, depth: number, via: Holding | undefined, path: Set<string>, pk: string) => {
    const repeat = shown.has(k);
    shown.add(k);
    rows.push({ key: k, depth, via, path: pk, repeat });
    if (collapsed.has(k) || repeat || path.has(k)) return;
    const next = new Set(path); next.add(k);
    const kids = holdings.filter((h) => refKey(h.holder) === k && layout.nodes.has("company:" + h.companyID))
      .sort((a, b) => b.percent - a.percent || store.nameOf(ref("company", a.companyID)).localeCompare(store.nameOf(ref("company", b.companyID)), "zh"));
    for (const h of kids) walk("company:" + h.companyID, depth + 1, h, next, pk + ">" + h.id);
  };
  for (const r of layout.roots) walk(r, 0, undefined, new Set(), r);
  for (const k of layout.nodes.keys()) if (!shown.has(k)) walk(k, 0, undefined, new Set(), k);
  return (
    <div className="card flush grow scroll u-min-height-0" role="tree" aria-label="股权结构列表">
      {rows.map((r) => {
        const n = toRef(r.key);
        const kids = holdings.some((h) => refKey(h.holder) === r.key);
        const c = n.kind === "company" ? store.company(n.id) : undefined;
        const st = checkOn && c && store.shareholderCheckApplies(c) ? store.shareholderStatus(c.id, asOf) : null;
        return (
          <div key={r.path} role="treeitem" aria-selected={r.key === selectedKey} aria-expanded={kids && !r.repeat ? !collapsed.has(r.key) : undefined} tabIndex={0}
            className="tree-row u-cursor-pointer" style={{ ["--depth" as any]: r.depth, background: matches.has(r.key) && r.key !== selectedKey ? "var(--blue-soft)" : undefined }}
            onClick={() => select(r.key)} onDoubleClick={() => open(r.key)}
            onKeyDown={(e) => {
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter") open(r.key);
              if (e.key === " " && kids && !r.repeat) { e.preventDefault(); toggleFold(r.key); }
            }}>
            {kids && !r.repeat ? <button className="tw" aria-label={collapsed.has(r.key) ? "展开" : "收起"} onDoubleClick={(e) => e.stopPropagation()} onClick={(e) => { e.stopPropagation(); toggleFold(r.key); }}>
              <Icon name="chevron.right" size={11} className={`chev ${collapsed.has(r.key) ? "" : "open"}`} /></button> : <span className="tw" />}
            {n.kind === "company" ? <JurisdictionBadge code={c?.jurisdiction ?? ""} size={28} tint={companyTint(store, n.id)} /> : <Avatar name={store.nameOf(n)} size={28} />}
            <span className="col u-min-width-0">
              <span className="ellipsis u-font-weight-fw-strong">{store.nameOf(n)}</span>
              {r.repeat && <span className="t-meta muted">同一家公司，已在上面列出</span>}
            </span>
            {r.via && !hasBasis(r.via) && <span className="pending-dot" title="无依据" aria-label="无依据" />}
            {r.via?.isNominee && <Pill text="代持" kind="warn" />}
            {st && st.kind !== "complete" && <Pill text={holderStatusLabel(st)} kind={holderStatusTone(st)} />}
            {r.via && <span className="pctc">{percentLabel(r.via.percent)}</span>}
          </div>
        );
      })}
    </div>
  );
}

// MARK: - 摘要

function Summary({ k, asOf, isToday, centered, onCenter, onClose, open }: { k: string; asOf: Day; isToday: boolean; centered: boolean; onCenter: () => void; onClose: () => void; open: () => void }) {
  const { store, router } = useApp();
  const n = toRef(k);
  const close = <button className="v4-x" aria-label="关闭摘要" title="关闭（Esc）" onClick={onClose}><Icon name="xmark" size={11} /></button>;
  const actions = <div className="row gap8 wrap">
    <Button kind="primary" onClick={open}>{n.kind === "company" ? "打开公司" : "打开人员"}</Button>
    <ActionMenu icon="ellipsis" ariaLabel="更多" align="end" showsChevron={false} entries={[
      item(centered ? "显示全部" : "以它为中心", "point.3.connected.trianglepath.dotted", onCenter),
      ...(n.kind === "company" ? [
        divider,
        item("添加上级…", "arrow.up", () => router.open({ kind: "addRelation", companyID: n.id, upward: true })),
        item("添加下级…", "arrow.down", () => router.open({ kind: "addRelation", companyID: n.id, upward: false })),
        item("复制摘要", "doc.on.doc", () => { const c = store.company(n.id); if (c) { void platform().copyText(store.companySummary(c, asOf)); store.showToast("公司资料摘要已复制。"); } }),
      ] : []),
    ]} />
  </div>;
  if (n.kind === "person") {
    const p = store.person(n.id);
    const owned = indirectPortfolio(n, store.data.companies, store.data.holdings, asOf);
    const directOwn = store.data.holdings.filter((h) => sameRef(h.holder, n) && isActiveOn(h, asOf));
    const roles = store.data.appointments.filter((a) => a.personID === n.id && isActiveOn(a, asOf));
    return (
      <Card className="chart-summary">
        <div className="row start gap12"><Avatar name={p?.name ?? "?"} size={44} /><span className="col grow u-min-width-0"><span className="t-title">{p?.name}</span><span className="t-meta muted">个人</span></span>{close}</div>
        {actions}
        <div className="chart-summary-scroll">
          <div className="col gap6"><span className="t-label">直接持股</span>
            {directOwn.length ? directOwn.map((h) => <div key={h.id} className="row gap8"><span className="ellipsis grow">{store.company(h.companyID)?.name}</span>{h.isNominee && <Pill text="名义股东" kind="warn" />}<span className="pct">{percentLabel(h.percent)}</span></div>) : <span className="muted">没有直接持股</span>}</div>
          {owned.length > 0 && <div className="col gap6"><span className="t-label">间接持有（经其他公司）</span>
            {owned.map((x) => <div key={x.company.id} className="col"><div className="row gap8"><span className="ellipsis grow">{x.company.name}</span>{x.viaNominee && <Pill text="含代持" kind="warn" />}<span className="pct">{percentLabel(x.indirect)}</span></div>
              {x.direct > 0.0001 && <span className="t-meta muted">合计（含直接）{percentLabel(x.total)}</span>}</div>)}</div>}
          {roles.length > 0 && <div className="col gap6"><span className="t-label">任职</span>{roles.map((a) => <div key={a.id} className="row gap8"><span className="ellipsis grow">{store.company(a.companyID)?.name}</span><span className="t-meta muted">{a.title}</span></div>)}</div>}
        </div>
      </Card>
    );
  }
  const c = store.company(n.id);
  if (!c) return null;
  const holders = store.data.holdings.filter((h) => h.companyID === c.id && isActiveOn(h, asOf)).sort((a, b) => b.percent - a.percent);
  const subs = store.data.holdings.filter((h) => h.holder.kind === "company" && h.holder.id === c.id && isActiveOn(h, asOf));
  const b = store.breakdownOf(c.id, asOf);
  const officers = store.officers(c.id, asOf);
  const people = [...new Set(officers.map((a) => a.personID))];
  const next = isToday ? store.openObligations.find((o) => o.company.id === c.id) : undefined;
  const left = next ? D.daysBetween(store.today, next.due) : 0;
  return (
    <Card className="chart-summary">
      <div className="row start gap12">
        <JurisdictionBadge code={c.jurisdiction} size={44} tint={companyTint(store, c.id)} />
        <span className="col grow u-min-width-0 u-gap-6px"><span className="t-card name-2">{c.name}</span><span className="row gap6 wrap"><CompanyChips c={c} /></span></span>
        {close}
      </div>
      {actions}
      <div className="chart-summary-scroll">
        {next && <Note tone={left < 0 ? "bad" : left <= 30 ? "warn" : "neutral"} icon="clock" action={<button className="link nav t-row note-action" onClick={() => router.openDue(next.key)}>查看</button>}><span className="row gap8"><b className="grow ellipsis">{next.rule.name}</b><span className="t-meta">{leftText(left)}</span></span></Note>}
        <div className="col gap6"><span className="t-label">直接股东</span>
          {holders.length ? holders.map((h) => (
            <div key={h.id} className="row gap8">
              <button className="ellipsis grow u-text-align-left u-font-weight-fw-strong" onClick={() => h.holder.kind === "company" ? router.update((r) => { r.selectedCompanyID = h.holder.id; }) : router.openPerson(h.holder.id)}>{store.nameOf(h.holder)}</button>
              {!hasBasis(h) && <span className="pending-dot" title="无依据" aria-label="无依据" />}{h.isNominee && <Pill text="代持" kind="warn" />}
              <span className="pct">{percentLabel(h.percent)}</span>
            </div>)) : <span className="muted">未录入</span>}
        </div>
        {b.owners.length > 0 && <div className="col gap6"><span className="t-label">间接持有（穿透计算）</span>
          {b.owners.slice(0, 6).map((u) => <div key={refKey(u.owner)} className="row gap8"><span className="ellipsis grow">{store.nameOf(u.owner)}</span>{u.viaNominee && <Pill text="含代持" kind="warn" />}<span className="pct">{percentLabel(u.percent)}</span></div>)}
          {b.unknown > 0.005 && <div className="row gap8 amber-text"><span className="grow">未识别</span><span className="pct">{percentLabel(b.unknown)}</span></div>}
        </div>}
        <div className="col gap6"><span className="t-label">下属公司</span>
          {subs.length ? <span className="row gap6 wrap">{subs.map((h) => <button key={h.id} className="v4-chip btnlike jchip" onClick={() => router.update((r) => { r.selectedCompanyID = h.companyID; })}><span className="v4-code" style={companyTint(store, h.companyID)} aria-hidden>{badgeText(store.company(h.companyID)?.jurisdiction)}</span>{store.company(h.companyID)?.name}<span className="muted num">{percentLabel(h.percent)}</span></button>)}</span> : <span className="muted">没有</span>}
        </div>
        {people.length > 0 && <div className="col gap6"><span className="t-label">董事和高管</span>
          {people.map((pid) => <div key={pid} className="row gap8"><button className="ellipsis grow u-text-align-left u-font-weight-fw-strong" onClick={() => router.openPerson(pid)}>{store.person(pid)?.name}</button><span className="t-meta muted">{officers.filter((a) => a.personID === pid).map((a) => a.title).join("、")}</span></div>)}
        </div>}
      </div>
    </Card>
  );
}

/** 5.4.2：标题按问题拆开——缺股东（没有或合计不足）与股东信息待补（合计已满但缺日期、受益人等）。 */
export function checkTitle(list: ShareholderStatus[]) {
  const lack = list.filter((s) => s.kind === "missing" || s.kind === "partial").length;
  const info = list.filter((s) => s.kind === "pending").length;
  if (!lack && !info) return "股东都已录入完整";
  return [lack ? `缺股东 ${lack} 家` : "", info ? `股东信息待补 ${info} 家` : ""].filter(Boolean).join(" · ");
}

function CheckList({ companies, asOf, onPick }: { companies: Company[]; asOf: Day; onPick: (c: Company) => void }) {
  const { store } = useApp();
  const rank = (s: ShareholderStatus) => ({ missing: 0, partial: 1, pending: 2, complete: 3 })[s.kind];
  const items = companies.filter((c) => store.shareholderCheckApplies(c)).map((c) => [c, store.shareholderStatus(c.id, asOf)] as const)
    .filter(([, s]) => s.kind !== "complete").sort((a, b) => rank(a[1]) - rank(b[1]) || a[0].name.localeCompare(b[0].name, "zh"));
  return (
    <Card title={checkTitle(items.map(([, s]) => s))}>
      {items.map(([c, s]) => (
        <button key={c.id} className="row gap8 check-row u-text-align-left" data-tip={holderStatusDetail(s)} onClick={() => onPick(c)}>
          <span className="gdot" style={{ background: holderStatusColor(s) }} /><span className="ellipsis grow u-min-width-0">{c.name}</span><span className="t-meta muted nowrap">{holderStatusLabel(s)}</span>
        </button>
      ))}
    </Card>
  );
}

// MARK: - 导出图片

/** 单页 PDF，内嵌一张 JPEG（DCTDecode），页面尺寸按图片比例，单位 pt。 */
function jpegPDF(jpeg: Uint8Array, w: number, h: number, pageW: number, pageH: number): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let len = 0;
  const push = (b: Uint8Array | string) => { const x = typeof b === "string" ? enc.encode(b) : b; parts.push(x); len += x.length; };
  push("%PDF-1.4\n");
  const obj = (n: number, body: (Uint8Array | string)[]) => { offsets[n] = len; push(`${n} 0 obj\n`); body.forEach(push); push("\nendobj\n"); };
  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
  obj(1, ["<< /Type /Catalog /Pages 2 0 R >>"]);
  obj(2, ["<< /Type /Pages /Kids [3 0 R] /Count 1 >>"]);
  obj(3, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`]);
  obj(4, [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`, jpeg, "\nendstream"]);
  obj(5, [`<< /Length ${content.length} >>\nstream\n${content}\nendstream`]);
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n` + [1, 2, 3, 4, 5].map((i) => String(offsets[i]).padStart(10, "0") + " 00000 n \n").join(""));
  push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(len); let o = 0; for (const x of parts) { out.set(x, o); o += x.length; }
  return out;
}

async function exportChart(store: Store, layout: TreeLayout, title: string, asOf: Day, pdf: boolean) {
  const p = platform();
  const heading = `${title} 股权结构`;
  const snapshotDate = `截至 ${D.long(asOf)}`;
  const name = `${safeName(heading)} ${snapshotDate}.${pdf ? "pdf" : "png"}`;
  const path = await p.saveDialog({ defaultName: name, extensions: [pdf ? "pdf" : "png"], title: "导出结构图" });
  if (!path) return;
  const head = 80, scale = 2;
  const W = layout.width, H = layout.height + head;
  const cv = document.createElement("canvas"); cv.width = W * scale; cv.height = H * scale;
  const g = cv.getContext("2d")!; g.scale(scale, scale);
  const sans = 'Inter, "PingFang SC", "Microsoft YaHei UI", sans-serif', display = 'Nunito, "PingFang SC", "Microsoft YaHei UI", sans-serif';
  g.fillStyle = tok("surface"); g.fillRect(0, 0, W, H);
  g.fillStyle = tok("line"); for (let x = 10; x < W; x += 20) for (let y = head + 10; y < H; y += 20) { g.beginPath(); g.arc(x, y, 1.2, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = tok("ink"); g.font = `900 22px ${display}`; g.fillText(heading, 48, 38, W - 96);
  g.fillStyle = tok("muted"); g.font = `14px ${sans}`; g.fillText(snapshotDate, 48, 61);
  g.translate(0, head);
  for (const e of layout.edges) {
    g.strokeStyle = e.holding.isNominee ? tok("amber") : tok("line-strong"); g.lineWidth = 2; g.lineCap = "round"; g.setLineDash(hasBasis(e.holding) ? [] : [6, 5]);
    g.stroke(new Path2D(e.path));
  }
  g.setLineDash([]);
  for (const e of layout.edges) {
    const text = e.holding.isNominee ? `代持 ${percentLabel(e.holding.percent)}` : percentLabel(e.holding.percent);
    g.font = `800 11px ${sans}`; const w = g.measureText(text).width + 16;
    g.beginPath(); g.roundRect(e.label.x - w / 2, e.label.y - 10, w, 20, 10); g.fillStyle = e.holding.isNominee ? tok("amber-soft") : tok("green-soft"); g.fill();
    g.fillStyle = e.holding.isNominee ? tok("amber-text") : tok("green-text"); g.textAlign = "center"; g.fillText(text, e.label.x, e.label.y + 4); g.textAlign = "left";
  }
  const clip = (t: string, w: number) => { if (g.measureText(t).width <= w) return t; let x = t; while (x && g.measureText(x + "…").width > w) x = x.slice(0, -1); return x + "…"; };
  for (const n of layout.nodes.values()) {
    const x = n.x - NODE_W / 2, y = n.y - NODE_H / 2;
    g.beginPath(); g.roundRect(x, y + 4, NODE_W, NODE_H, 12); g.fillStyle = tok("line"); g.fill();
    g.beginPath(); g.roundRect(x, y, NODE_W, NODE_H, 12); g.fillStyle = tok("surface"); g.fill(); g.strokeStyle = tok("line"); g.lineWidth = 2; g.stroke();
    if (n.ref.kind === "company") {
      const co = store.company(n.ref.id)!;
      const b = store.brandOf(n.ref.id);
      g.beginPath(); g.roundRect(x + 12, y + 12, 36, 36, 10); g.fillStyle = b ? store.brandColor(b) + "38" : tok("surface-sunken"); g.fill();
      g.fillStyle = tok("ink"); g.font = `800 11px ${sans}`; g.textAlign = "center"; g.fillText(co.jurisdiction, x + 30, y + 34); g.textAlign = "left";
      g.font = `700 12.5px ${sans}`; g.fillText(clip(co.name, NODE_W - 72), x + 58, y + 27);
      g.fillStyle = tok("muted"); g.font = `11px ${sans}`; g.fillText(clip(store.jurisdictionName(co.jurisdiction), NODE_W - 72), x + 58, y + 44);
    } else {
      g.fillStyle = tok("purple-soft"); g.beginPath(); g.arc(x + 30, y + 30, 18, 0, Math.PI * 2); g.fill();
      g.fillStyle = tok("purple-text"); g.font = `800 15px ${sans}`; g.textAlign = "center"; g.fillText([...store.nameOf(n.ref)][0] ?? "", x + 30, y + 35); g.textAlign = "left";
      g.fillStyle = tok("ink"); g.font = `700 12.5px ${sans}`; g.fillText(clip(store.nameOf(n.ref), NODE_W - 72), x + 58, y + 27);
      g.fillStyle = tok("muted"); g.font = `11px ${sans}`; g.fillText("个人股东", x + 58, y + 44);
    }
  }
  if (pdf) {
    const blob: Blob = await new Promise((res) => cv.toBlob((b) => res(b!), "image/jpeg", 0.92));
    await p.writeBytes(path, jpegPDF(new Uint8Array(await blob.arrayBuffer()), cv.width, cv.height, W, H));
  } else {
    const blob: Blob = await new Promise((res) => cv.toBlob((b) => res(b!), "image/png"));
    await p.writeBytes(path, new Uint8Array(await blob.arrayBuffer()));
  }
  store.showToast("结构图已导出。", () => void p.reveal(path), p.os === "windows" ? "在资源管理器中显示" : "在访达中显示");
}

/** 5.5.5：已注销公司的注销生效日（取最近一次状态变更的生效日）。 */
function dissolvedDates(store: { data: { companies: { id: string; status: string }[]; changes: { companyID?: string; kind: string; effectiveOn: string; effectiveUnknown?: boolean }[] } }) {
  const m = new Map<string, string>();
  for (const c of store.data.companies) {
    if (c.status !== "dissolved") continue;
    const ch = store.data.changes.filter((x) => x.companyID === c.id && x.kind === "statusChange" && !x.effectiveUnknown).sort((a, b) => b.effectiveOn.localeCompare(a.effectiveOn))[0];
    if (ch) m.set(c.id, ch.effectiveOn);
  }
  return m;
}
