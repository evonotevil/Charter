import { archiveItemName, hasFile } from "../domain/models";
import { defaultTemplate, renderMail, templatesOf } from "../domain/mailTemplate";
// 申报日历：横幅、范围页签、按月时间线（打勾完成）+ 右侧详情（找谁办、对接人、邮件草稿）。

import { companyTint, isNarrowWindow } from "../ui/uistyle";
import { type CSSProperties, type ReactNode, type RefObject, forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useApp } from "../state/hooks";
import * as D from "../domain/day";
import { type Obligation, obligationStatus } from "../domain/engine";
import { filingChecklistCSV, type FilingChecklistRow } from "../domain/filingChecklist";
import { contactsOf } from "../domain/models";
import { platform } from "../platform/platform";
import { CALENDAR_SUBSCRIPTION_DAYS, writeCalendarFile } from "../services/packets";
import { ActionMenu, Banner, Button, Card, DateField, PageHeader, Popover, PopoverRow, SelectField, Tabs, divider, header, item, TextField, useFocusReturn } from "../ui/kit";
import { badgeText, useProgressive } from "../ui/kit";
import { PickChip } from "./PropChips";
import { useStageFile } from "./common";
import { FilingDeadlinePill, leftText } from "./InfoCard";
import { Icon } from "../ui/Icon";
import { reducedMotion, TweenNumber, useChildMotion } from "../ui/motion";
import type { Document } from "../domain/models";
import "./layout557.css";
import "./due558.css";
import { DueCompletionQueue, DueUndoTimer } from "./dueUndo";

type Range = 90 | 365 | 0;
const rangeLabels: Record<Range, string> = { 90: "90 天内", 365: "一年内", 0: "全部" };
type CompletionNotice = { id: number; key: string; text: string; undo: () => void };
type BurstOrigin = { id: number; x: number; y: number };
type PlayBurst = (button: HTMLButtonElement, id: number) => void;

// beta.10：离开日历再回来（比如去公司页看一眼）时保留筛选。
const dueMemory: { range?: Range; group: string; company: string; party: string } = { group: "", company: "", party: "" };

export function DueView({ feedback }: { feedback: ReactNode }) {
  const { store, router } = useApp();
  const [scopedCompany] = useState(() => router.dueCompanyScope);
  useEffect(() => { router.dueCompanyScope = null; }, [router]);
  const [range, setRange] = useState<Range>(() => {
    if (scopedCompany) return 0;
    if (dueMemory.range !== undefined && !router.selectedObligationKey) return dueMemory.range;
    const requested = store.openObligations.find((o) => o.key === router.selectedObligationKey);
    return requested && D.daysBetween(store.today, requested.due) > 365 ? 0 : 365;
  });
  // 5.6：按品牌、公司、中介筛选，可与时间范围叠加。
  const [fGroup, setFGroupRaw] = useState(scopedCompany ? "" : dueMemory.group);
  const [fCompany, setFCompany] = useState(scopedCompany ?? dueMemory.company);
  // beta.10：换品牌时，公司条件如果不在新品牌里就清掉，界面、数量和导出始终一致。
  const setFGroup = (g: string) => { setFGroupRaw(g); if (g && fCompany && !store.companyIDsForFilter(g)?.has(fCompany)) setFCompany(""); };
  const [fParty, setFParty] = useState(scopedCompany ? "" : dueMemory.party);
  useEffect(() => { Object.assign(dueMemory, { range, group: fGroup, company: fCompany, party: fParty }); }, [range, fGroup, fCompany, fParty]);
  const groupScope = fGroup ? store.companyIDsForFilter(fGroup) : null;
  const list = useMemo(() => store.openObligations
    .filter((o) => !range || D.daysBetween(store.today, o.due) <= range)
    .filter((o) => (!groupScope || groupScope.has(o.company.id)) && (!fCompany || o.company.id === fCompany) && (!fParty || store.responsibleParty(o)?.id === fParty))
    .sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : a.company.name.localeCompare(b.company.name))), [store.data, range, store.today, fGroup, fCompany, fParty]);
  const sel = list.find((o) => o.key === router.selectedObligationKey) ?? list[0];
  const selectedKey = sel?.key ?? null;
  useEffect(() => {
    if (selectedKey !== router.selectedObligationKey) router.set("selectedObligationKey", selectedKey);
  }, [router, selectedKey, router.selectedObligationKey]);
  // 5.4：窄窗口（单栏）里详情改成右侧抽屉，点击事项后打开并聚焦
  const pageRef = useRef<HTMLDivElement>(null);
  const narrow = useCalendarDrawerLayout(pageRef);
  const [drawer, setDrawer] = useState(false);
  useEffect(() => { if (!narrow) setDrawer(false); }, [narrow]);
  const soon = list.filter((o) => D.daysBetween(store.today, o.due) <= 30).length;
  const [completion, setCompletion] = useState<CompletionNotice | null>(null);
  const completionTimer = useRef(new DueUndoTimer());
  const completionQueue = useRef(new DueCompletionQueue());
  useEffect(() => () => {
    completionTimer.current.cancel();
    completionQueue.current.dispose();
  }, []);
  // 5.5.8：完成提示独立于全局提示。复制邮件不打断计时；连续完成只保留最近一项的撤销。
  const finish = (o: Obligation, receipt?: Document, pendingSequence?: number) => {
    let id = pendingSequence;
    if (id === undefined) {
      completionQueue.current.cancel(o.key);
      setLeaving((current) => { const next = new Set(current); next.delete(o.key); return next; });
      id = completionQueue.current.begin();
    }
    const result = store.complete(o, receipt, { toast: false });
    if (!completionQueue.current.isLatest(id)) return;
    setCompletion({ id, key: o.key, text: `已完成：${o.company.name} · ${o.rule.name}`, undo: result.undo });
    completionTimer.current.start(() => setCompletion((current) => current?.id === id ? null : current));
  };
  const listRef = useChildMotion<HTMLDivElement>(String(range));

  const months: { label: string; items: Obligation[] }[] = [];
  for (const o of list) {
    if (o.due < store.today) {
      if (months[0]?.label !== "已逾期") months.unshift({ label: "已逾期", items: [] });
      months[0].items.push(o);
      continue;
    }
    const label = D.year(o.due) === D.year(store.today) ? `${D.month(o.due)}月` : `${D.year(o.due)}年${D.month(o.due)}月`;
    if (months[months.length - 1]?.label !== label) months.push({ label, items: [] });
    months[months.length - 1].items.push(o);
  }
  // 5.6.0 RC：事项很多时分批渲染；当前选中项始终在已渲染范围内
  const prog = useProgressive(list.length, `${range}|${fGroup}|${fCompany}|${fParty}`, 150, sel ? list.indexOf(sel) : 0);
  let rendered = 0;

  const subscribe = async () => {
    let path: string;
    try { path = await writeCalendarFile(store); }
    catch { store.showToast("日历文件写入失败，未生成订阅文件。", undefined, "", "calendar-error"); return; }
    try {
      await platform().reveal(path);
      store.showToast(store.data.settings.calendarEnabled && store.complianceOn
        ? "日历订阅文件已生成。申报事项有变动时，Charter 会更新这份文件。"
        : "日历订阅文件已生成。若要持续更新，请在提醒设置里开启“保持订阅文件更新”。");
    } catch { store.showToast("日历文件已生成，但没能在文件夹中显示。", undefined, "", "failure"); }
  };

  const exportList = async (format: "pdf" | "csv") => {
    const exportedOn = store.today;
    const rangeLabel = rangeLabels[range];
    const rows: FilingChecklistRow[] = list.map(o => ({
      due: o.due,
      company: o.company.name,
      jurisdiction: store.jurisdictionName(o.company.jurisdiction),
      filing: o.rule.name,
      agent: store.responsibleParty(o)?.name ?? "",
      dateConfirmed: !!o.record?.dateConfirmed,
      overdue: o.due < exportedOn,
    }));
    try {
      const path = await platform().saveDialog({
        defaultName: `申报日历清单-${rangeLabel}-${exportedOn}.${format}`,
        extensions: [format],
      });
      if (!path) return;
      if (format === "csv") {
        await platform().writeText(path, filingChecklistCSV(rows, exportedOn));
      } else {
        const { writeFilingChecklistPDF } = await import("../services/filingChecklistPDF");
        await platform().writeBytes(path, await writeFilingChecklistPDF({ rangeLabel, exportedOn, rows }));
      }
      store.showToast(`已导出 ${list.length} 件申报事项${overdue ? `，其中 ${overdue} 件已逾期` : ""}。`, () => void platform().reveal(path), "显示文件", overdue ? "overdue" : "success");
    } catch (e) { store.setError(`导出失败：${(e instanceof Error ? e.message : String(e))}`); }
  };

  const overdue = list.filter((o) => o.due < store.today).length;
  const [done, setDone] = useState<string[]>([]);
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set());
  const playBurst = useRef<PlayBurst>(null);
  // beta.16：列表复选框和详情菜单共用同一套办结后焦点：按当前可见事项的整体顺序取下一件（跨月、逾期分组连续），
  // 没有下一件取上一件，列表空了落到页面标题。
  const nextVisibleKey = (key: string) => {
    const all = [...document.querySelectorAll<HTMLElement>(".due-page .req[data-mid]:not(.leaving)")];
    const at = all.findIndex((r) => r.dataset.mid === key);
    return at >= 0 ? (all[at + 1] ?? all[at - 1])?.dataset.mid : undefined;
  };
  const focusAfterFinish = (nextKey: string | undefined, onlyIfLost?: HTMLElement) => {
    requestAnimationFrame(() => requestAnimationFrame(() => {
      const a = document.activeElement as HTMLElement | null;
      if (onlyIfLost && a && a !== document.body && a.isConnected && a !== onlyIfLost) return;
      const target = nextKey ? document.querySelector<HTMLElement>(`[data-mid="${CSS.escape(nextKey)}"] .check`) : null;
      (target ?? document.querySelector<HTMLElement>(".due-page .page-head h1"))?.focus();
    }));
  };
  const finishFromDetail = (o: Obligation, receipt?: Document) => { const nextKey = nextVisibleKey(o.key); finish(o, receipt); focusAfterFinish(nextKey); };
  const tick = (o: Obligation, button: HTMLButtonElement) => {
    // beta.14：完成后键盘焦点移到下一件（没有就上一件），不掉到页面顶部
    const nextKey = nextVisibleKey(o.key);
    const sequence = completionQueue.current.schedule(o.key, (pendingSequence) => {
      setLeaving((current) => { const next = new Set(current); next.delete(o.key); return next; });
      finish(o, undefined, pendingSequence);
      setDone((d) => [...d, o.key]);
      focusAfterFinish(nextKey, button);
    });
    if (sequence === null) return;
    setLeaving((current) => new Set(current).add(o.key));
    playBurst.current?.(button, sequence);
  };
  const undoCompletion = () => {
    if (!completion) return;
    const { key, undo } = completion;
    completionTimer.current.cancel();
    setCompletion(null);
    undo();
    setDone((keys) => keys.filter((item) => item !== key));
    setDrawer(false);
    store.showToast("已撤销，事项已回到申报日历。");
    router.set("selectedObligationKey", key);
    requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(`.req-main[data-key="${CSS.escape(key)}"]`)?.focus()));
  };
  // 5.6：续期类事项（到期日来自某份文件）点圆圈先选“上传新证并完成”还是“只标完成”。
  const [renewFor, setRenewFor] = useState<{ o: Obligation; anchor: HTMLButtonElement } | null>(null);
  const [startRenewStage, renewStageNode] = useStageFile();
  const renewalType = (o: Obligation) => o.rule.schedule.kind === "documentExpiry" ? o.rule.schedule.documentTypeID : undefined;
  const uploadAndFinish = (o: Obligation) => {
    const typeID = renewalType(o)!;
    const current = store.ownedDocuments({ kind: "company", id: o.company.id }).filter((d) => d.typeID === typeID).sort((a, b) => ((a.expiryDate ?? "") < (b.expiryDate ?? "") ? 1 : -1))[0];
    void startRenewStage({ owner: { kind: "company", id: o.company.id }, typeID, replaces: current, form: current?.form, onArchived: (n) => finish(o, n) });
  };
  const tone = overdue ? "bad" : soon ? "warn" : "ok";
  return (
    <div className="page due-page"><div className="page-inner due-page-inner" ref={pageRef} data-drawer-layout={narrow || undefined}>
      <BurstLayer ref={playBurst} scrollArea={listRef} />
      {renewStageNode}
      {renewFor && <Popover anchor={{ current: renewFor.anchor }} open onClose={() => setRenewFor(null)} align="end" ariaLabel="标为已完成">
        <div className="col gap8 renew-pop">
          <b className="t-subtitle">{renewFor.o.rule.name}</b>
          <span className="t-meta muted">这件事办完会拿到新的{store.docType(renewalType(renewFor.o) ?? "")?.name ?? "文件"}。</span>
          <PopoverRow title="上传新证并完成" icon="square.and.arrow.up" onClick={() => { const o = renewFor.o; setRenewFor(null); uploadAndFinish(o); }} />
          <PopoverRow title="只标完成" icon="checkmark.circle" onClick={() => { const { o, anchor } = renewFor; setRenewFor(null); tick(o, anchor); }} />
        </div>
      </Popover>}
      <PageHeader title="申报日历" subtitle={`${rangeLabels[range]} ${list.length} 件`}>
        <Button icon="bell" onClick={() => router.openSettings("reminders")}>提醒设置</Button>
        <ActionMenu icon="ellipsis" ariaLabel="更多" align="end" showsChevron={false} entries={[
          header(`当前清单 · ${rangeLabels[range]}`),
          item("导出清单 PDF…", "doc.text", () => void exportList("pdf")),
          item("导出清单 CSV（Excel 可打开）…", "tablecells", () => void exportList("csv")),
          divider,
          header(`含逾期及未来 ${CALENDAR_SUBSCRIPTION_DAYS} 天内的未完成申报`),
          item("生成申报日历订阅文件（.ics）", "calendar.badge.plus", () => void subscribe()),
        ]} />
      </PageHeader>
      {/* beta.18 FilterBar：品牌胶囊在左，“筛选”菜单合并公司和中介，范围分段在右；同一行最多三种控件 */}
      <div className="row gap8 wrap due-filters filter-bar">
        {store.data.groups.length > 0 && <div className="seg due-groups" role="group" aria-label="品牌"><button className={!fGroup ? "on" : ""} onClick={() => setFGroup("")}>全部</button>{store.data.groups.map((g) => <button key={g.id} className={fGroup === g.id ? "on" : ""} onClick={() => setFGroup(g.id)}><span className="gdot" style={{ background: store.brandColor(g) }} />{g.name}</button>)}</div>}
        <span className="spacer" />
        <ActionMenu title={`筛选${[fCompany, fParty].filter(Boolean).length ? ` · ${[fCompany, fParty].filter(Boolean).length}` : ""}`} icon="slider.horizontal.3" size="small" align="end" entries={[
          header("公司"), item("全部公司", !fCompany ? "checkmark" : undefined, () => setFCompany("")),
          ...store.data.companies.filter((c) => !groupScope || groupScope.has(c.id)).map((c) => item(c.name, fCompany === c.id ? "checkmark" : undefined, () => setFCompany(c.id))),
          divider, header("中介"), item("全部中介", !fParty ? "checkmark" : undefined, () => setFParty("")),
          ...store.data.parties.map((p) => item(p.name, fParty === p.id ? "checkmark" : undefined, () => setFParty(p.id))),
          ...((fGroup || fCompany || fParty) ? [divider, item("清除筛选", "xmark", () => { setFGroup(""); setFCompany(""); setFParty(""); })] : []),
        ]} />
        <div className="seg" role="group" aria-label="时间范围">{([90, 365, 0] as Range[]).map((r) => <button key={r} className={range === r ? "on" : ""} aria-pressed={range === r} onClick={() => setRange(r)}>{rangeLabels[r]}</button>)}</div>
      </div>
      {!list.length ? (
        <Card><div className="celebrate"><span className="emblem"><Icon name="checkmark" size={30} strokeWidth={3} /></span><div className="t-headline">{done.length ? "全部完成！" : "这段时间没有申报事项"}</div><p className="muted">事项按公司的法域和成立日期自动排出。新建公司后这里会出现它的申报事项。</p></div></Card>
      ) : (
        <div className="two due-layout">
          <Card flush className="tour-due due-list-pane">
            <div ref={listRef} className="due-list-scroll" role="list" aria-label="申报事项">
              {months.map((m) => { const from = rendered; rendered += m.items.length; if (from >= prog.limit) return null; return (
                <div key={m.label}>
                  <div className={`tl-month ${m.label === "已逾期" ? "overdue" : ""}`}><span>{m.label}</span><span className="row gap10"><span className="num">{m.items.length} 件</span></span></div>
                  {m.items.slice(0, prog.limit - from).map((o) => {
                    const on = o.key === sel?.key, left = D.daysBetween(store.today, o.due), party = store.responsibleParty(o);
                    return (
                      // 5.4：行本身不再是按钮；选中用 aria-current 标在行内的按钮上，“标为已完成”是并列的独立控件
                      <div key={o.key} data-mid={o.key} role="listitem" className={`req ${leaving.has(o.key) ? "leaving" : ""}`} data-on={on || undefined}>
                        <button type="button" className="req-main" aria-current={on ? "true" : undefined} data-key={o.key}
                          onClick={() => { router.set("selectedObligationKey", o.key); if (narrow) setDrawer(true); }}>
                        <span className="date col"><span>{D.short(o.due)}</span><span className="t-meta muted req-weekday">{D.weekdayName(o.due).replace("星期", "周")}</span></span>
                        <span className="col u-min-width-0">
                          <span className="title ellipsis">{o.rule.name}</span>
                          <span className="row gap6 t-meta muted u-min-width-0"><span className="v4-code req-jur">{badgeText(o.company.jurisdiction)}</span><span className="ellipsis">{o.company.name}</span></span>
                        </span>
                        <span className="col req-right"><FilingDeadlinePill days={left} />
                          <span className="t-meta muted ellipsis">{party ? party.name : "未指定中介"}</span></span>
                        </button>
                        <button className="check" role="checkbox" aria-checked={leaving.has(o.key)} aria-label={`标为已完成：${o.rule.name}`} title="标为已完成"
                          onClick={(e) => { e.stopPropagation(); if (renewalType(o)) setRenewFor({ o, anchor: e.currentTarget }); else tick(o, e.currentTarget); }}>
                          <Icon name="checkmark" size={14} strokeWidth={3.5} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              ); })}
              {prog.sentinel}
            </div>
          </Card>
          {sel && !narrow && <div className="detail-pane"><DueDetail key={sel.key} o={sel} onFinish={finishFromDetail} /></div>}
          {sel && narrow && drawer && <DueDrawer onClose={() => { setDrawer(false); requestAnimationFrame(() => document.querySelector<HTMLElement>(`.req-main[data-key="${CSS.escape(sel.key)}"]`)?.focus()); }}><DueDetail key={sel.key} o={sel} onFinish={(o2, r) => { const nextKey = nextVisibleKey(o2.key); setDrawer(false); finish(o2, r); focusAfterFinish(nextKey); }} /></DueDrawer>}
        </div>
      )}
      <div className="two due-feedback-layer">
        <div className="due-feedback">
          {feedback}
          {completion && <div className="due-undo no-drag"
            onMouseEnter={() => completionTimer.current.pause("pointer")} onMouseLeave={() => completionTimer.current.resume("pointer")}
            onFocusCapture={() => completionTimer.current.pause("focus")}
            onBlurCapture={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) completionTimer.current.resume("focus"); }}>
            <span className="dot"><Icon name="checkmark" size={13} strokeWidth={3.5} /></span>
            <span className="due-undo-message" role="status" aria-live="polite">{completion.text}</span>
            <button type="button" className="no-drag" onClick={undoCompletion}>撤销</button>
          </div>}
        </div>
      </div>
    </div></div>
  );
}

function scrollBurstViewport(layer: HTMLElement, list: HTMLElement) {
  layer.style.setProperty("--burst-scroll-x", `${-list.scrollLeft}px`);
  layer.style.setProperty("--burst-scroll-y", `${-list.scrollTop}px`);
}

function positionBurstViewport(layer: HTMLElement, list: HTMLElement) {
  const box = list.getBoundingClientRect();
  const page = layer.parentElement!.getBoundingClientRect();
  const x = box.left + list.clientLeft, y = box.top + list.clientTop;
  Object.assign(layer.style, { left: `${x - page.left}px`, top: `${y - page.top}px`, width: `${list.clientWidth}px`, height: `${list.clientHeight}px` });
  scrollBurstViewport(layer, list);
  return { x, y };
}

/** 彩点存储列表内容坐标，随滚动自然移出视区。最后一个事项提交时，独立的层仍能播放完毕。 */
const BurstLayer = forwardRef<PlayBurst, { scrollArea: RefObject<HTMLDivElement> }>(function BurstLayer({ scrollArea }, ref) {
  const layer = useRef<HTMLDivElement>(null);
  const [bursts, setBursts] = useState<BurstOrigin[]>([]);
  useImperativeHandle(ref, () => (button, id) => {
    const list = scrollArea.current;
    if (reducedMotion() || !layer.current || !list) return;
    const box = button.getBoundingClientRect();
    const viewport = positionBurstViewport(layer.current, list);
    const origin = { id, x: box.left + box.width / 2 - viewport.x + list.scrollLeft, y: box.top + box.height / 2 - viewport.y + list.scrollTop };
    setBursts((active) => [...active, origin]);
  }, [scrollArea]);
  const playing = bursts.length > 0;
  useEffect(() => {
    if (!playing) return;
    const list = scrollArea.current, viewport = layer.current;
    if (!list || !viewport) return;
    const onScroll = () => scrollBurstViewport(viewport, list);
    const resize = new ResizeObserver(() => { if (list.isConnected) positionBurstViewport(viewport, list); });
    resize.observe(list);
    list.addEventListener("scroll", onScroll, { passive: true });
    return () => { list.removeEventListener("scroll", onScroll); resize.disconnect(); };
  }, [playing, scrollArea]);
  return <div className="due-burst-layer" ref={layer} aria-hidden>
    {bursts.map((origin) => <Burst key={origin.id} origin={origin}
      onEnd={() => setBursts((active) => active.filter((burst) => burst.id !== origin.id))} />)}
  </div>;
});

function Burst({ origin, onEnd }: { origin: BurstOrigin; onEnd: () => void }) {
  const colors = ["var(--green)", "var(--amber)", "var(--blue-text)", "var(--purple-text)", "var(--red)"];
  return <span className="burst" style={{ left: origin.x, top: origin.y }}
    onAnimationEnd={(event) => { if (event.target === event.currentTarget) onEnd(); }}>{Array.from({ length: 10 }, (_, i) => {
    const a = (i / 10) * Math.PI * 2, r = 22 + (i % 3) * 6;
    return <i key={i} style={{ background: colors[i % colors.length], "--x": `${Math.cos(a) * r}px`, "--y": `${Math.sin(a) * r}px` } as CSSProperties} />;
  })}</span>;
}

function DueDetail({ o, onFinish }: { o: Obligation; onFinish: (o: Obligation, receipt?: Document) => void }) {
  const { store, router } = useApp();
  const party = store.responsibleParty(o);
  const contacts = party ? contactsOf(party) : [];
  const own = !!party && party.id !== o.company.defaultPartyID;
  const to = contacts[0];
  const hello = to ? (/[A-Za-z]/.test(to.name) ? `Hi ${to.name.split(" ")[0]},` : `${to.name}，您好：`) : "您好：";
  const tpls = templatesOf(store.data.settings);
  const [tplID, setTplID] = useState(defaultTemplate(store.data.settings).id);
  const tpl = tpls.find((x) => x.id === tplID) ?? tpls[0];
  const missingDocs = store.archive(o.company).filter((i) => i.custody !== "na" && !hasFile(i.state)).map((i) => archiveItemName(i)).join("、") || "无";
  const defaultMail = renderMail(tpl, { 联系人: hello, 公司名: o.company.name, 申报事项: o.rule.name, 截止日: D.long(o.due), 剩余天数: String(Math.max(0, D.daysBetween(store.today, o.due))), 中介名称: party?.name ?? "", 缺件清单: missingDocs, 法域: store.jurisdictionName(o.company.jurisdiction), 我的署名: store.data.settings.mailSignature ?? "" });
  const [edit, setEdit] = useState<{ text: string; basedOn: string } | null>(null);
  const mail = edit?.text ?? defaultMail;
  const needsReview = !!edit && edit.basedOn !== defaultMail;
  const parties = [...store.data.parties].sort((a, b) => a.name.localeCompare(b.name));
  const [startStage, stageNode] = useStageFile();
  const left = D.daysBetween(store.today, o.due);
  return (
    <section className="card due-detail" aria-label="事项详情">
      <div className="col gap6 due-detail-head appear">
        <button className="t-label ellipsis u-text-align-left u-max-width-100pct" onClick={() => router.openCompany(o.company.id)}>{store.jurisdictionName(o.company.jurisdiction)} · {o.company.name}</button>
        <div className="t-title">{o.rule.name}</div>
        <div className="muted t-meta">{D.long(o.due)}截止 · {leftText(D.daysBetween(store.today, o.due))}{o.rule.localName ? " · " + o.rule.localName : ""}</div>
      </div>
      <div className="due-detail-scroll">
        <div className="col gap10 due-sec">
          <span className="v4-label">截止日期</span>
          <div className="row gap10 wrap">
          <span className="col grow u-min-width-0 u-gap-2px">
            <span className="row gap6 u-font-weight-fw-strong"><Icon name={o.record?.dateConfirmed ? "checkmark.circle" : "info.circle"} size={13} />{o.record?.dateConfirmed ? "日期已确认" : "日期按规则推算"}</span>
            <span className="t-meta muted">{o.record?.dateConfirmed ? "可随时改。" : `${store.scheduleText(o.rule.schedule)}。和中介核对后确认或修改。`}</span>
          </span>
          <DateField value={o.due} onChange={(d) => d && store.confirmDue(o, d)} ariaLabel="申报截止日" allowsClear={false} minWidth={150} />
          {!o.record?.dateConfirmed && <Button onClick={() => store.confirmDue(o)}>确认这个日期</Button>}
          </div>
        </div>
        <div className="col gap10 due-sec">
          <div className="row u-justify-content-space-between">
            <span className="v4-label">找谁办</span>
            {own ? <PickChip label="此事项单独指定" title="点按改回公司默认中介" width={220}>{(close) => <>
              <PopoverRow title={`改回公司默认中介${store.party(o.company.defaultPartyID) ? `（${store.party(o.company.defaultPartyID)!.name}）` : ""}`} icon="arrow.uturn.backward" onClick={() => { close(); store.resetObligationParty(o); }} />
            </>}</PickChip> : <span className="v4-label">公司默认中介</span>}
          </div>
          <SelectField<string> minWidth={200} placeholder="选择中介" value={party?.id ?? ""} options={parties.map((p) => [p.id, p.name] as [string, string])}
            onChange={(id) => { store.setObligationParty(o, id); store.showToast("已为这一项指定中介，公司默认中介不变。"); }} />
          {contacts.map((c) => (
            <div key={c.id} className="row u-justify-content-space-between u-gap-8px">
              <span className="ellipsis"><b className="u-font-weight-fw-strong">{c.name}</b>{c.role ? " · " + c.role : ""}</span>
              <button className="link t-meta muted" title="复制邮箱" onClick={() => { void platform().copyText(c.email); store.showToast("邮箱已复制。"); }}>{c.email}</button>
            </div>
          ))}
          {party && !contacts.length && <span className="row gap8"><span className="t-meta muted grow">这家中介还没有对接人。</span><Button size="small" kind="quiet" onClick={() => router.openAgent(party.id)}>添加对接人</Button></span>}
          {party && (() => { const all = store.openForParty(party.id).filter((x) => x.key !== o.key); const late = all.filter((x) => x.due < store.today).length;
            return all.length > 0 && <button className="link nav t-meta u-text-align-left" onClick={() => router.openAgent(party.id)} title="打开这家中介">这家中介还有 {all.length} 件{late ? `（${late} 件已逾期）` : ""}，可以一起问 ›</button>; })()}
        </div>
        <div className="col gap10 due-sec">
          <span className="row gap8"><span className="v4-label grow">邮件</span><SelectField minWidth={150} value={tpl.id} onChange={(v) => { setTplID(v); setEdit(null); }} options={tpls.map((x) => [x.id, `模板：${x.name}`] as [string, string])} /><Button size="small" kind="quiet" onClick={() => router.openSettings("mailTemplates")}>编辑模板</Button></span>
          <TextField multiline rows={7} ariaLabel="邮件草稿" value={mail} onChange={(text) => setEdit(text === defaultMail ? null : { text, basedOn: defaultMail })} />
          {needsReview && <span role="status" className="t-meta amber-text">已保留你编辑的草稿。请核对截止日（{D.long(o.due)}）和收件人。</span>}
          <div className="row u-justify-content-flex-end">
          <Button size="small" icon="doc.on.doc" onClick={() => {
          void platform().copyText(mail);
          store.showToast(needsReview ? `已复制手工草稿，请核对截止日（${D.long(o.due)}）和收件人。` : to ? `已复制，粘贴到邮箱发给 ${to.name}。` : "邮件已复制。");
        }}>复制邮件</Button>
          </div>
        </div>
      </div>
      <div className="row gap8 due-detail-actions">
        <span className="t-meta muted grow">办完后：</span>
        <ActionMenu title="标为已完成" icon="checkmark" align="end" kind="primary" entries={[
          item("标为已完成", "checkmark", () => onFinish(o)),
          item("附上回执并完成…", "paperclip", () => void startStage({ typeID: "common.receipt", owner: { kind: "company", id: o.company.id }, onArchived: (d) => onFinish(o, d) })),
        ]} />
        {stageNode}
      </div>
    </section>
  );
}

/** 侧栏自动收起的窄窗口，或放大后放不下两栏的内容区，点事项打开抽屉。 */
function useCalendarDrawerLayout(ref: React.RefObject<HTMLElement>) {
  const [narrow, setNarrow] = useState(isNarrowWindow);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const observer = new ResizeObserver(([entry]) => {
      setNarrow(isNarrowWindow() || entry.contentRect.width < 720);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}

/** 右侧抽屉：打开时聚焦关闭入口，Esc 或点遮罩关闭，焦点回到原来的行。 */
function DueDrawer({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  useFocusReturn(box);
  const closeRef = useRef(onClose); closeRef.current = onClose;
  useEffect(() => {
    closeButton.current?.focus();
    // 5.4.1：抽屉里打开的对话框（.overlay）或弹层在上面时，Esc 先关它们
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector(".popover:not(.ghost-out), .overlay:not(.ghost-out)")) { e.stopPropagation(); closeRef.current(); return; }
    };
    document.addEventListener("keydown", key, true); return () => document.removeEventListener("keydown", key, true);
  }, []);
  return (
    <div className="drawer-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div ref={box} className="drawer" role="dialog" aria-modal="true" aria-label="申报事项详情" tabIndex={-1}>
        <div className="row due-drawer-header"><h2 className="t-sheet">申报事项详情</h2><button ref={closeButton} type="button" className="icon-btn sunken due-drawer-close" aria-label="关闭申报事项详情" title="关闭" onClick={onClose}><Icon name="xmark" size={16} /></button></div>
        {children}
      </div>
    </div>
  );
}
