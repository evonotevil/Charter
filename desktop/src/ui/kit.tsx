// 组件库：与 Swift 版 Kit / DesignSystem / Components 一一对应。

import { EmptyArt, type EmptyArtName } from "./EmptyArt";
import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import * as D from "../domain/day";
import type { Day } from "../domain/day";
import { SlideBg, TweenNumber, reducedMotion } from "./motion";
import { Icon } from "./Icon";
import { platform } from "../platform/platform";

/** 快捷键的显示：Mac 用 ⌘ / ⇧，Windows 用 Ctrl+ / Ctrl+Shift+。 */
export function shortcutLabel(key: string, shift = false) {
  return platform().os === "mac" ? `${shift ? "⇧" : ""}⌘${key}` : `${shift ? "Ctrl+Shift+" : "Ctrl+"}${key}`;
}

/** 页面级快捷键须让当前对话框及教程先处理键盘输入。 */
export function hasActiveModal() {
  return !!document.querySelector('[aria-modal="true"]:not(.ghost-out)');
}

export type BtnKind = "primary" | "secondary" | "accent" | "quiet" | "danger";
export type BtnSize = "small" | "regular" | "large";

export function Button(p: {
  kind?: BtnKind; size?: BtnSize; icon?: string; children?: ReactNode; onClick?: (e: React.MouseEvent) => void; disabled?: boolean;
  title?: string; className?: string; style?: CSSProperties; type?: "button" | "submit"; autoFocus?: boolean; ariaLabel?: string;
  ariaExpanded?: boolean; ariaControls?: string; buttonRef?: React.Ref<HTMLButtonElement>;
  /** 看起来禁用、但仍可聚焦，悬停和读屏能读到原因（describedBy）。点击不执行 onClick。 */
  softDisabled?: boolean; describedBy?: string;
}) {
  const iconOnly = !p.children && !!p.icon;
  return (
    <button ref={p.buttonRef} type={p.type ?? "button"} className={`btn ${p.kind ?? "secondary"} ${p.size === "regular" || !p.size ? "" : p.size} ${iconOnly ? "icon" : ""} ${p.className ?? ""}`}
      onClick={p.softDisabled ? undefined : p.onClick} disabled={p.disabled} aria-disabled={p.softDisabled || undefined} aria-describedby={p.describedBy}
      aria-expanded={p.ariaExpanded} aria-controls={p.ariaControls} title={p.title} style={p.style} autoFocus={p.autoFocus} aria-label={p.ariaLabel ?? (iconOnly ? p.title : undefined)}>
      {p.icon && <Icon name={p.icon} size={p.size === "small" ? 13 : 15} />}
      {p.children}
    </button>
  );
}

export type PillKind = "neutral" | "valid" | "warn" | "bad" | "strong" | "lime" | "outline";
export const Pill = ({ text, kind = "neutral", title, icon }: { text: string; kind?: PillKind; title?: string; icon?: string }) =>
  <span className={`pill ${kind}${icon ? " risk-pill" : ""}`} title={title}>{icon && <Icon name={icon} size={12} />}{text}</span>;

export const CountBadge = ({ count, tone }: { count: number; inverted?: boolean; tone?: "bad" | "neutral" }) =>
  <span className={`badge ${tone ?? ""}`}>{count}</span>;

export function Avatar({ name, size = 30, dashed, highlighted }: { name: string; size?: number; dashed?: boolean; highlighted?: boolean }) {
  return (
    <span className={`avatar ${dashed ? "dashed" : ""}`} aria-hidden
      style={{ width: size, height: size, fontSize: size * 0.42, ...(highlighted ? { boxShadow: "0 0 0 2px var(--green)" } : {}) }}>
      {[...name][0] ?? ""}
    </span>
  );
}

import { badgeText } from "./badge";
export { badgeText, setBadgeSource } from "./badge";

export const JurisdictionBadge = ({ code, size = 36, highlighted, tint }: { code: string; size?: number; highlighted?: boolean; tint?: CSSProperties }) => {
  const fontSize = size <= 20 ? 9.5 : size <= 36 ? 12 : 14;
  return <span className={`jbadge ${highlighted ? "hl" : ""}`} style={{ width: size, height: size, borderRadius: size * 0.3, fontSize, ...(highlighted ? null : tint) }} title={code}>{badgeText(code)}</span>;
};

export const ProgressCapsule = ({ value, style }: { value: number; style?: CSSProperties }) =>
  <div className="progress" style={style}><div style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} /></div>;

export function Spinner({ size = 20 }: { size?: number }) {
  return <span className="spinner" aria-hidden style={{ width: size, height: size }} />;
}

// MARK: - 浮层

/** 锚定在触发元素下方（或上方）的浮层；点外面或按 Esc 关闭。 */
export type PopoverCloseReason = "escape" | "outside";

export function Popover({ anchor, open, onClose, children, placement = "bottom", align = "start", minWidth, style, className, role = "dialog", ariaLabel, focusOnOpen }: {
  className?: string;
  /** beta.15：打开时把焦点移进弹层（选中项优先），Tab 在弹层里循环 */
  focusOnOpen?: boolean;
  anchor: React.RefObject<HTMLElement>; open: boolean; onClose: (reason?: PopoverCloseReason) => void; children: ReactNode; placement?: "bottom" | "top" | "right";
  align?: "start" | "end" | "center"; minWidth?: number; style?: CSSProperties; role?: "dialog" | "presentation"; ariaLabel?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; side: "top" | "bottom" } | null>(null);
  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const place = () => {
      const a = anchor.current!.getBoundingClientRect();
      const el = ref.current;
      const w = el?.offsetWidth ?? 220, h = el?.offsetHeight ?? 200;
      let left = align === "end" ? a.right - w : align === "center" ? a.left + a.width / 2 - w / 2 : a.left;
      let top = placement === "top" ? a.top - h - 6 : placement === "right" ? a.top : a.bottom + 6;
      if (placement === "right") left = a.right + 6;
      if (placement === "bottom" && top + h > window.innerHeight - 12) top = Math.max(12, a.top - h - 6);
      if (placement === "top" && top < 12) top = a.bottom + 6;
      left = Math.max(12, Math.min(left, window.innerWidth - w - 12));
      top = Math.max(12, Math.min(top, window.innerHeight - h - 12));
      setPos({ left, top, side: top + h <= a.top + 1 ? "top" : "bottom" });
    };
    place();
    const r = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    // rc.10（P1-3）：内容变高（例如菜单切到“关联依据”表单）或页面滚动时重新定位，弹层跟着触发它的控件走
    window.addEventListener("scroll", place, true);
    const ro = typeof ResizeObserver !== "undefined" && ref.current ? new ResizeObserver(place) : null;
    if (ro && ref.current) ro.observe(ref.current);
    return () => { cancelAnimationFrame(r); window.removeEventListener("resize", place); window.removeEventListener("scroll", place, true); ro?.disconnect(); };
  }, [open, anchor, placement, align]);
  useEffect(() => {
    if (!open) return;
    // 5.4：弹层可以嵌套（例如面板里的下拉）。下拉列表挂在 body 上，不在本面板的 DOM 里，
    // 所以点在“其他弹层”里不算外部点击；Esc 只关最上面的一层。
    // 5.4.1：离场中的残影（.ghost-out）不算；点在“比我后打开的”弹层（我派生的子下拉）里不关，点在父面板里要关
    const live = () => [...document.querySelectorAll(".popover:not(.ghost-out)")];
    const isTop = () => { const all = live(); return all[all.length - 1] === ref.current; };
    const down = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      const other = (t as Element).closest?.(".popover:not(.ghost-out)");
      if (other && other !== ref.current) {
        const all = live();
        if (all.indexOf(other) > all.indexOf(ref.current!)) return;
      }
      onClose("outside");
    };
    const key = (e: KeyboardEvent) => { if (e.key === "Escape" && isTop()) { e.preventDefault(); e.stopPropagation(); onClose("escape"); } };
    document.addEventListener("mousedown", down, true);
    document.addEventListener("keydown", key, true);
    return () => { document.removeEventListener("mousedown", down, true); document.removeEventListener("keydown", key, true); };
  }, [open, onClose, anchor]);
  useEffect(() => {
    if (!open || !focusOnOpen) return;
    const el = ref.current;
    const items = () => [...(el?.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])];
    const t = requestAnimationFrame(() => (el?.querySelector<HTMLElement>('[aria-selected="true"], [aria-pressed="true"], .on') ?? items()[0])?.focus({ preventScroll: true }));
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab") return;
      const f = items(); if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    el?.addEventListener("keydown", trap);
    return () => { cancelAnimationFrame(t); el?.removeEventListener("keydown", trap); };
  }, [open, focusOnOpen]);
  useExitGhost(ref, open);
  if (!open) return null;
  return createPortal(
    <div ref={ref} className={`popover ${className ?? ""}`} data-side={pos?.side} style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, minWidth, ...style }} role={role} aria-label={ariaLabel}>{children}</div>,
    document.body,
  );
}

export function PopoverRow({ title, icon, trailing, checked, destructive, disabled, onClick, role }: {
  title: string; icon?: string; trailing?: string; checked?: boolean; destructive?: boolean; disabled?: boolean; onClick: () => void; role?: "menuitem";
}) {
  return (
    <button className={`prow ${destructive ? "destructive" : ""}`} onClick={onClick} disabled={disabled} role={role}>
      {icon && <span className="ic"><Icon name={icon} size={14} /></span>}
      <span className="ellipsis grow">{title}</span>
      {trailing && <span className="t-meta muted">{trailing}</span>}
      {checked && <Icon name="checkmark" size={13} />}
    </button>
  );
}

export type MenuEntry =
  | { kind: "item"; title: string; icon?: string; shortcut?: string; destructive?: boolean; disabled?: boolean; action: () => void }
  | { kind: "divider" }
  | { kind: "header"; title: string };
export const item = (title: string, icon: string | undefined, action: () => void, opts: { shortcut?: string; destructive?: boolean; disabled?: boolean } = {}): MenuEntry =>
  ({ kind: "item", title, icon, action, ...opts });
export const divider: MenuEntry = { kind: "divider" };
export const header = (title: string): MenuEntry => ({ kind: "header", title });

export function MenuList({ entries, close, select, autoFocus = false, id, ariaLabel = "操作菜单", onTab }: {
  entries: MenuEntry[]; close: () => void; select?: (action: () => void) => void; autoFocus?: boolean; id?: string; ariaLabel?: string;
  onTab?: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not([disabled])') ?? [])]
    .filter((item) => item.offsetParent !== null);
  useEffect(() => {
    if (!autoFocus) return;
    const frame = requestAnimationFrame(() => items()[0]?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, [autoFocus]);
  const move = (current: HTMLElement, offset: number) => {
    const available = items();
    if (!available.length) return;
    const index = available.indexOf(current as HTMLButtonElement);
    available[(Math.max(0, index) + offset + available.length) % available.length].focus({ preventScroll: true });
  };
  const choose = (action: () => void) => {
    if (select) select(action);
    else {
      close();
      action();
    }
  };
  return (
    <div ref={ref} id={id} className="col u-gap-1px" role="menu" aria-label={ariaLabel} onKeyDown={(event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.target as HTMLElement, event.key === "ArrowDown" ? 1 : -1); }
      else if (event.key === "Home" || event.key === "End") { event.preventDefault(); const available = items(); available[event.key === "Home" ? 0 : available.length - 1]?.focus({ preventScroll: true }); }
      else if (event.key === "Tab" && onTab) onTab();
    }}>
      {entries.map((e, i) => e.kind === "divider" ? <div key={i} className="pdivider" role="presentation" />
        : e.kind === "header" ? <div key={i} className="pheader" role="presentation">{e.title}</div>
          : <div key={i} role="none"><PopoverRow role="menuitem" title={e.title} icon={e.icon} trailing={e.shortcut} destructive={e.destructive} disabled={e.disabled}
            onClick={() => choose(e.action)} /></div>)}
    </div>
  );
}

export function ActionMenu({ title, icon, kind = "secondary", size = "regular", entries, placement = "bottom", align = "start", showsChevron = true, ariaLabel }: {
  title?: string; icon?: string; kind?: BtnKind; size?: BtnSize; entries: MenuEntry[]; placement?: "bottom" | "top"; align?: "start" | "end"; showsChevron?: boolean; ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const menuLabel = ariaLabel ?? title ?? "更多操作";
  const close = (restoreFocus = false) => {
    setOpen(false);
    if (restoreFocus) requestAnimationFrame(() => ref.current?.focus({ preventScroll: true }));
  };
  const select = (action: () => void) => {
    // 先把入口设为当前焦点，让随后打开的弹窗把它记作返回位置。
    ref.current?.focus({ preventScroll: true });
    setOpen(false);
    action();
  };
  const leave = () => {
    // Tab 的默认动作会从当前焦点继续；先同步还到入口，让浏览器沿原生顺序前进或后退一次。
    ref.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  return (
    <>
      <button ref={ref} className={`btn ${kind} ${size === "regular" ? "" : size} ${title ? "" : "icon"}`} onClick={() => setOpen((o) => !o)}
        onKeyDown={(event) => { if (!open && (event.key === "ArrowDown" || event.key === "ArrowUp")) { event.preventDefault(); setOpen(true); } }}
        aria-label={menuLabel} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined} title={ariaLabel}>
        {icon && <Icon name={icon} size={size === "small" ? 13 : 15} />}
        {title}
        {title && showsChevron && <Icon className="u-opacity-0_6" name={placement === "top" ? "chevron.up" : "chevron.down"} size={10} />}
      </button>
      <Popover anchor={ref} open={open} onClose={(reason) => close(reason === "escape")} placement={placement} align={align} role="presentation">
        <MenuList id={menuId} ariaLabel={menuLabel} entries={entries} close={close} select={select} autoFocus onTab={leave} />
      </Popover>
    </>
  );
}

/** 右键菜单。 */
export function useContextMenu() {
  const [state, setState] = useState<{ x: number; y: number; entries: MenuEntry[] } | null>(null);
  const anchor = useRef<HTMLDivElement>(null);
  const open = (e: React.MouseEvent, entries: MenuEntry[]) => { e.preventDefault(); setState({ x: e.clientX, y: e.clientY, entries }); };
  const node = state ? (
    <>
      {createPortal(<div className="u-position-fixed u-width-1px u-height-1px" ref={anchor} style={{ left: state.x, top: state.y }} />, document.body)}
      <Popover anchor={anchor} open onClose={() => setState(null)} role="presentation"><MenuList ariaLabel="快捷菜单" entries={state.entries} close={() => setState(null)} /></Popover>
    </>
  ) : null;
  return { open, node };
}

// MARK: - 下拉选择

/** 选项的展示信息：分组标题、前置图标（头像、法域徽章）和副标题。 */
export interface OptionInfo { group?: string; lead?: ReactNode; sub?: string }

/** 5.3.3：下拉选择。选项多时带搜索；可按 describe 分组并显示头像或法域徽章；方向键选择、回车确认。 */
export function SelectField<V>({ options, optionsWhenOpen, value, onChange, placeholder = "请选择", minWidth = 180, maxWidth, disabled, keyOf, ariaLabel, describe, indicator = "chevron.up.chevron.down" }: {
  options: [V, string][]; optionsWhenOpen?: () => [V, string][]; value: V; onChange: (v: V) => void; placeholder?: string; minWidth?: number; maxWidth?: number; disabled?: boolean; ariaLabel?: string;
  keyOf?: (v: V) => string; describe?: (v: V) => OptionInfo | undefined; indicator?: "chevron.down" | "chevron.up.chevron.down";
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [hi, setHi] = useState(0);
  const ref = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const k = keyOf ?? ((v: V) => JSON.stringify(v ?? null));
  const menuOptions = useMemo(() => open && optionsWhenOpen ? optionsWhenOpen() : options, [open, optionsWhenOpen, options]);
  const cur = menuOptions.find(([v]) => k(v) === k(value));
  const current = cur?.[1];
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, "");
  const nq = norm(q.trim());
  const filtered = !open ? [] : nq ? menuOptions.filter(([v, l]) => norm(l).includes(nq) || norm(describe?.(v)?.sub ?? "").includes(nq)) : menuOptions;
  // 按分组保持出现顺序
  const groups: { title?: string; items: [V, string][] }[] = [];
  for (const o of filtered) { const g = describe?.(o[0])?.group; const hit = groups.find((x) => x.title === g); if (hit) hit.items.push(o); else groups.push({ title: g, items: [o] }); }
  const flat = groups.flatMap((g) => g.items);
  const close = () => { setOpen(false); setQ(""); };
  const pick = (v: V) => { onChange(v); close(); };
  useEffect(() => { if (open) setHi(Math.max(0, flat.findIndex(([v]) => k(v) === k(value)))); }, [open]);
  useEffect(() => { setHi(0); }, [q]);
  useEffect(() => { if (open && menuOptions.length <= 8) listRef.current?.focus(); }, [open, menuOptions.length]);
  useEffect(() => { listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: "nearest" }); }, [hi, open]);
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setHi((h) => Math.min(flat.length - 1, h + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
    else if (e.key === "Enter" && flat[hi]) { e.preventDefault(); pick(flat[hi][0]); }
  };
  const mark = (l: string) => {
    if (!nq) return l;
    const i = l.toLowerCase().indexOf(q.trim().toLowerCase());
    return i < 0 ? l : <>{l.slice(0, i)}<mark className="hl">{l.slice(i, i + q.trim().length)}</mark>{l.slice(i + q.trim().length)}</>;
  };
  let idx = -1;
  const curInfo = cur ? describe?.(cur[0]) : undefined;
  return (
    <>
      <button ref={ref} className={`select ${open ? "open" : ""}`} disabled={disabled} aria-label={ariaLabel ? `${ariaLabel}：${current ?? placeholder}` : undefined} aria-haspopup="listbox" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "ArrowUp")) { e.preventDefault(); setOpen(true); } }}
        style={{ minWidth, maxWidth, width: maxWidth ? "100%" : undefined }}>
        {curInfo?.lead && <span className="sel-lead">{curInfo.lead}</span>}
        <span className={`ellipsis grow ${current ? "" : "muted"}`}>{current ?? placeholder}</span>
        <Icon name={indicator} size={indicator === "chevron.down" ? 14 : 11} className="muted" />
      </button>
      <Popover anchor={ref} open={open} onClose={close} minWidth={Math.max(minWidth, 260)}>
        <div className="col gap6" onKeyDown={onKey}>
          {menuOptions.length > 8 && <label className="search sel-search"><Icon name="magnifyingglass" size={13} /><input className="field" autoFocus placeholder="搜索" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜索选项" /></label>}
          <div ref={listRef} className="col sel-list" role="listbox" tabIndex={menuOptions.length > 8 ? -1 : 0} autoFocus={menuOptions.length <= 8}>
            {groups.map((g, gi) => (
              <div key={gi} className="col" role={g.title ? "group" : undefined} aria-label={g.title}>
                {g.title && <span className="sel-group">{g.title}<span className="num"> {g.items.length}</span></span>}
                {g.items.map(([v, l]) => {
                  idx++; const i = idx; const info = describe?.(v); const on = k(v) === k(value);
                  return (
                    <button key={k(v)} data-i={i} role="option" aria-selected={on} className={`sel-opt ${i === hi ? "hi" : ""} ${on ? "on" : ""}`}
                      onMouseMove={() => setHi(i)} onClick={() => pick(v)}>
                      {info?.lead && <span className="sel-lead">{info.lead}</span>}
                      <span className="col grow u-min-width-0"><span className="ellipsis">{mark(l)}</span>{info?.sub && <span className="t-meta muted ellipsis">{info.sub}</span>}</span>
                      {on && <Icon name="checkmark" size={13} />}
                    </button>
                  );
                })}
              </div>
            ))}
            {!flat.length && <span className="t-meta muted u-padding-10px-12px">没有匹配“{q.trim()}”的选项</span>}
          </div>
        </div>
      </Popover>
    </>
  );
}

// MARK: - 日期

export function DateField({ value, onChange, placeholder = "选择日期", relativeTo, relativeLabel = "签发后", allowsClear = true, minWidth = 180, ariaLabel, inline = false, inputRef, onValidity }: {
  /** beta.14：输入框里的文字是否能被接受（空且允许清空，或是合法日期）。每次输入都会报告，提交按钮据此拦截。 */
  onValidity?: (ok: boolean) => void;
  value?: Day; onChange: (d?: Day) => void; placeholder?: string; relativeTo?: Day; relativeLabel?: string; allowsClear?: boolean; minWidth?: number; ariaLabel?: string; inline?: boolean;
  inputRef?: React.RefObject<HTMLInputElement>;
}) {
  const [text, setText] = useState(value ?? "");
  const [invalid, setInvalid] = useState(false);
  const [open, setOpen] = useState(false);
  const [focused, setFocused] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const errorId = useId();
  useEffect(() => { setText(value ?? ""); setInvalid(false); }, [value]);
  const textOK = (t: string) => t.trim() ? !!D.parseDay(t) : (allowsClear || !!value);
  useEffect(() => { onValidity?.(textOK(text)); }, [text]); // eslint-disable-line react-hooks/exhaustive-deps
  const accept = (day: Day | undefined) => {
    setText(day ?? "");
    setInvalid(false);
    if (day !== value) onChange(day);
  };
  const commit = () => {
    if (!text.trim()) {
      if (allowsClear || value) accept(allowsClear ? undefined : value);
      else setInvalid(true);
      return;
    }
    const day = D.parseDay(text);
    if (day) accept(day);
    else setInvalid(true);
  };
  const why = invalid ? (text.trim() ? D.dayError(text) : "请填写日期。") : "";
  // 5.4.1：外观与 .field 一致（高度、圆角、2px 边框、悬停、绿色聚焦环、错误红框）
  return (<span className="u-position-relative u-display-inline-flex u-flex-direction-column u-align-items-flex-start">
    <div ref={ref} className={`row gap6 date-field ${inline ? "inline-date" : ""} ${focused || open ? "focus" : ""} ${invalid ? "invalid" : ""}`} title={why || undefined} aria-invalid={invalid || undefined}
      style={{ minWidth }}>
      <button ref={trigger} onClick={() => setOpen((o) => !o)} title="打开日历" aria-label={ariaLabel ? `打开${ariaLabel}日历` : "打开日历"} aria-haspopup="dialog" aria-expanded={open} className="muted row u-width-22px u-height-22px u-justify-content-center"><Icon name="calendar" size={14} /></button>
      <input ref={inputRef} value={text} aria-label={ariaLabel} aria-invalid={invalid || undefined} aria-describedby={why ? errorId : undefined} placeholder={placeholder} onChange={(e) => setText(e.target.value)} onFocus={() => setFocused(true)}
        onBlur={() => { setFocused(false); commit(); }} onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === "Enter") commit();
          if (e.key === "Escape" && (invalid || text !== (value ?? ""))) {
            e.preventDefault(); e.stopPropagation();
            accept(value);
          }
        }}
        className="num date-field-input" />
      {!inline && allowsClear && value && <button title="清除日期" className="muted u-opacity-0_7" onClick={() => accept(undefined)}><Icon name="xmark.circle.fill" size={14} /></button>}
      <Popover anchor={ref} open={open} focusOnOpen ariaLabel={ariaLabel ? `${ariaLabel}日历` : "日历"} onClose={(why) => { setOpen(false); if (why === "escape") requestAnimationFrame(() => trigger.current?.focus()); }}>
        <CalendarPanel value={value} onPick={(d) => { accept(d); setOpen(false); requestAnimationFrame(() => trigger.current?.focus()); }} relativeTo={relativeTo} relativeLabel={relativeLabel} allowsClear={allowsClear} />
      </Popover>
    </div>
    {why && <span id={errorId} role="alert" className="t-meta red-text u-margin-top-4px u-white-space-nowrap">{why}</span>}
    </span>
  );
}

export function CalendarPanel({ value, onPick, relativeTo, relativeLabel = "签发后", allowsClear = true }: {
  value?: Day; onPick: (d?: Day) => void; relativeTo?: Day; relativeLabel?: string; allowsClear?: boolean;
}) {
  const base = value ?? D.today();
  const [shown, setShown] = useState(D.makeDay(D.year(base), D.month(base), 1));
  const [mode, setMode] = useState<"days" | "months" | "years">("days");
  const [yearPage, setYearPage] = useState(D.year(base) - (D.year(base) % 12));
  const today = D.today();
  const page = (step: number) => {
    if (mode === "days") setShown(D.addMonths(shown, step));
    else if (mode === "months") setShown(D.makeDay(D.year(shown) + step, D.month(shown), 1));
    else setYearPage(yearPage + step * 12);
  };
  const title = mode === "days" ? `${D.year(shown)}年${D.month(shown)}月` : mode === "months" ? `${D.year(shown)}年` : `${yearPage} – ${yearPage + 11}`;
  const first = D.makeDay(D.year(shown), D.month(shown), 1);
  const lead = (D.weekday(first) + 5) % 7;
  const start = D.addDays(first, -lead);
  const count = Math.ceil((lead + D.daysIn(D.year(shown), D.month(shown))) / 7) * 7;
  const cells = Array.from({ length: count }, (_, i) => D.addDays(start, i));
  const pick = (label: string, on: boolean, current: boolean, action: () => void, key: string | number) => (
    <button key={key} onClick={action} className={`cal-cell wide num ${on ? "on" : ""} ${current ? "today" : ""}`}>{label}</button>
  );
  const toggleMode = () => {
    if (mode === "days") { setMode("years"); setYearPage(D.year(shown) - (D.year(shown) % 12)); } else if (mode === "months") setMode("years"); else setMode("days");
  };
  const showFooter = !!relativeTo || (allowsClear && !!value);
  return (
    <div className="cal">
      <div className="cal-head">
        <button className="cal-title" onClick={toggleMode} aria-label={mode === "days" ? "选择年份和月份" : "返回日历"}>{title}<Icon name={mode === "days" ? "chevron.down" : "chevron.up"} size={11} /></button>
        <span className="spacer" />
        <button className="cal-today" onClick={() => onPick(D.today())}>今天</button>
        <button className="cal-nav" onClick={() => page(-1)} aria-label={mode === "years" ? "前 12 年" : mode === "months" ? "上一年" : "上个月"}><Icon name="chevron.left" size={13} /></button>
        <button className="cal-nav" onClick={() => page(1)} aria-label={mode === "years" ? "后 12 年" : mode === "months" ? "下一年" : "下个月"}><Icon name="chevron.right" size={13} /></button>
      </div>
      {mode === "days" && (
        <div className="cal-grid">
          {["一", "二", "三", "四", "五", "六", "日"].map((w) => <div key={w} className="cal-wd">{w}</div>)}
          {cells.map((d) => {
            const inMonth = D.month(d) === D.month(shown), selected = d === value, isToday = d === today;
            return <button key={d} onClick={() => onPick(d)} aria-label={D.long(d)} aria-pressed={selected} className={`cal-cell num ${selected ? "on" : ""} ${isToday ? "today" : ""} ${inMonth ? "" : "out"}`}>{D.dayOf(d)}</button>;
          })}
        </div>
      )}
      {mode === "months" && (
        <div className="cal-grid3">
          {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => pick(`${m}月`, !!value && D.year(value) === D.year(shown) && D.month(value) === m,
            D.year(today) === D.year(shown) && D.month(today) === m, () => { setShown(D.makeDay(D.year(shown), m, 1)); setMode("days"); }, m))}
        </div>
      )}
      {mode === "years" && (
        <div className="cal-grid3">
          {Array.from({ length: 12 }, (_, i) => yearPage + i).map((y) => pick(String(y), !!value && D.year(value) === y, D.year(today) === y,
            () => { setShown(D.makeDay(y, D.month(shown), 1)); setMode("months"); }, y))}
        </div>
      )}
      {showFooter && (
        <div className="cal-foot">
          {relativeTo && <>
            <span className="t-meta muted">{relativeLabel}</span>
            {([[3, "3 个月"], [6, "6 个月"], [12, "1 年"]] as const).map(([m, l]) =>
              <button key={m} className="cal-chip" onClick={() => onPick(D.addMonths(relativeTo, m))} title={`${relativeLabel} ${l}：${D.addMonths(relativeTo, m)}`}>{l}</button>)}
          </>}
          <span className="spacer" />
          {allowsClear && value && <button className="cal-today" onClick={() => onPick(undefined)}>清除</button>}
        </div>
      )}
    </div>
  );
}

// MARK: - 复选、单选、开关、分段

/** 复选（Checkbox）是方角，单选（RadioGroup）是圆形：外观和行为一致。 */
export const ChoiceMark = ({ on, square }: { on: boolean; square?: boolean }) => <span className={`mark ${square ? "sq" : ""} ${on ? "on" : ""}`}>{on && <Icon name="checkmark" size={10} strokeWidth={3.5} />}</span>;

export function Checkbox({ checked, onChange, children, disabled, title, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; children?: ReactNode; disabled?: boolean; title?: string; ariaLabel?: string }) {
  return (
    <button className="row gap8 u-text-align-left" onClick={(e) => { e.stopPropagation(); onChange(!checked); }} disabled={disabled} role="checkbox" aria-checked={checked} aria-label={ariaLabel} title={title}>
      <ChoiceMark on={checked} square />{children && <span>{children}</span>}
    </button>
  );
}

export function Switch({ checked, onChange, children, disabled, ariaLabel }: { checked: boolean; onChange: (v: boolean) => void; children?: ReactNode; disabled?: boolean; ariaLabel?: string }) {
  return (
    <button className="row gap10" onClick={() => onChange(!checked)} disabled={disabled} role="switch" aria-checked={checked} aria-label={ariaLabel}>
      {children && <span className="grow u-text-align-left">{children}</span>}
      <span className={`switch ${checked ? "on" : ""}`} />
    </button>
  );
}

export function RadioGroup<V>({ options, value, onChange, horizontal }: { options: [V, string][]; value: V; onChange: (v: V) => void; horizontal?: boolean }) {
  return (
    <div className={horizontal ? "row gap16 wrap" : "col gap10"} role="radiogroup">
      {options.map(([v, l], i) => (
        <button key={i} className="row gap8" onClick={() => onChange(v)} role="radio" aria-checked={v === value}>
          <ChoiceMark on={v === value} /><span>{l}</span>
        </button>
      ))}
    </div>
  );
}

/** beta.18 StickyHeader · List：列表页的筛选栏滚动后浮起成卡片（与公司页吸顶同一套样式）。
 *  beta.20：headFor 指向页面里的表格（CSS 选择器），吸顶时把它的表头按实际列宽并入卡片底部一起吸顶。 */
export function StickyBar({ children, label, headFor }: { children: ReactNode; label?: string; headFor?: string }) {
  const sentinel = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  const [head, setHead] = useState<{ left: number; cols: { w: number; text: string; align: string }[] } | null>(null);
  useEffect(() => {
    const el = sentinel.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting), { threshold: 0 });
    io.observe(el); return () => io.disconnect();
  }, []);
  // beta.25：吸顶期间锁住内容区的最小高度。切换筛选、结果变少时页面不会缩短，
  // 滚动位置不跳，吸顶条和表头留在原处；用户往上滚回原位后才解除。
  useEffect(() => {
    const host = bar.current?.parentElement; if (!host) return;
    if (stuck) host.style.minHeight = `${host.offsetHeight}px`; else host.style.minHeight = "";
  }, [stuck]);
  useEffect(() => {
    if (!stuck || !headFor) { setHead(null); return; }
    const measure = () => {
      const b = bar.current; const page = b?.closest(".page") ?? document;
      const table = page.querySelector(headFor); const ths = table ? [...table.querySelectorAll<HTMLTableCellElement>("thead th")] : [];
      if (!b || !ths.length) { setHead(null); return; }
      const br = b.getBoundingClientRect(); const first = ths[0].getBoundingClientRect();
      setHead({ left: first.left - br.left, cols: ths.map((th) => ({ w: th.getBoundingClientRect().width, text: th.innerText.trim(), align: getComputedStyle(th).textAlign })) });
    };
    measure();
    const ro = new ResizeObserver(measure); if (bar.current) ro.observe(bar.current);
    window.addEventListener("resize", measure);
    return () => { ro.disconnect(); window.removeEventListener("resize", measure); };
  }, [stuck, headFor]);
  return <><div ref={sentinel} className="stick-sentinel" aria-hidden="true" /><div ref={bar} className={`sticky-bar ${stuck ? "is-stuck" : ""}`} role="region" aria-label={label}>
    {children}
    {head && <div className="sticky-thead" aria-hidden="true" style={{ gridTemplateColumns: head.cols.map((c) => `${c.w}px`).join(" "), paddingLeft: Math.max(0, head.left - 2) }}>
      {head.cols.map((c, i) => <span key={i} style={{ textAlign: c.align as CSSProperties["textAlign"] }}>{c.text}</span>)}</div>}
  </div></>;
}

/** beta.18 BigToggle：会改变整个窗口行为的模式切换（Figma“BigToggle”）。选中实心绿 + 厚底边；方向键切换。 */
export function BigToggle<V extends string>({ options, value, onChange, ariaLabel }: { options: [V, string][]; value: V; onChange: (v: V) => void; ariaLabel: string }) {
  return <div className="big-toggle" role="radiogroup" aria-label={ariaLabel} onKeyDown={(e) => {
    const i = options.findIndex(([v]) => v === value);
    const n = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null; if (n === null) return;
    e.preventDefault(); const k = (n + options.length) % options.length; onChange(options[k][0]);
    const b = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>("button"); requestAnimationFrame(() => b[k]?.focus());
  }}>{options.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={v === value} tabIndex={v === value ? 0 : -1} className={v === value ? "on" : ""} onClick={() => onChange(v)}>{l}</button>)}</div>;
}

/** beta.16：分段控件当作标签页时，内容面板用这个拿到 role/id/aria-labelledby，和选中标签互相关联。 */
export const tabPanelProps = <V,>(panelID: string, options: [V, unknown][], value: V) =>
  ({ role: "tabpanel" as const, id: `${panelID}-panel`, "aria-labelledby": `${panelID}-tab-${Math.max(0, options.findIndex(([v]) => v === value))}`, tabIndex: 0 });

export function Segmented<V extends string | number | boolean>({ options, value, onChange, ariaLabel, className, radio, panelID }: { options: [V, ReactNode][]; value: V; onChange: (v: V) => void; ariaLabel?: string; className?: string; radio?: boolean; panelID?: string }) {
  return (
    <div className={`seg slide-host ${className ?? ""}`} role={radio ? "radiogroup" : "tablist"} aria-label={ariaLabel}
      onKeyDown={(e) => {
        // beta.15：方向键在选项间移动并切换（标签页 / 单选组的标准行为），Home/End 到两端
        const i = options.findIndex(([v]) => v === value);
        const n = e.key === "ArrowRight" || e.key === "ArrowDown" ? i + 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? options.length - 1 : null;
        if (n === null) return;
        e.preventDefault();
        const k = (n + options.length) % options.length;
        onChange(options[k][0]);
        const btns = (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>(":scope > button");
        requestAnimationFrame(() => btns[k]?.focus());
      }}>
      <SlideBg />
      {options.map(([v, l], i) => <button key={String(v)} type="button" className={v === value ? "on" : ""} onClick={() => onChange(v)} role={radio ? "radio" : "tab"}
        aria-selected={radio ? undefined : v === value} aria-checked={radio ? v === value : undefined} id={panelID ? `${panelID}-tab-${i}` : undefined} aria-controls={panelID && v === value ? `${panelID}-panel` : undefined} tabIndex={v === value ? 0 : -1}>{l}</button>)}
    </div>
  );
}

// MARK: - 表单

export function FormGroup({ title, canvas, children }: { title?: string; canvas?: boolean; children: ReactNode }) {
  const rows = (Array.isArray(children) ? children.flat(3) : [children]).filter((c) => c !== null && c !== undefined && c !== false);
  return (
    <div>
      {title && <div className="fgroup-title">{title}</div>}
      <div className={`fgroup ${canvas ? "canvas" : ""}`}>
        {rows.map((c, i) => <div key={i} className="frow">{c}</div>)}
      </div>
    </div>
  );
}

export function FieldRow({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <div className="row start gap12">
      <span className="flabel">{label}</span>
      <div className="col gap4 grow">
        {children}
        {error ? <span className="ferror"><Icon name="exclamationmark.circle.fill" size={13} />{error}</span>
          : hint ? <span className="t-meta muted">{hint}</span> : null}
      </div>
    </div>
  );
}

export function TextField({ value, onChange, placeholder, invalid, autoFocus, onEnter, style, className, multiline, rows, mono, width, ariaLabel }: {
  value: string; onChange: (s: string) => void; placeholder?: string; invalid?: boolean; autoFocus?: boolean; onEnter?: () => void; style?: CSSProperties; className?: string;
  multiline?: boolean; rows?: number; mono?: boolean; width?: number; ariaLabel?: string;
}) {
  if (multiline) return <textarea className={`field ${invalid ? "invalid" : ""} ${className ?? ""}`} value={value} placeholder={placeholder} rows={rows ?? 3} aria-label={ariaLabel} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)} style={{ width, ...style }} />;
  return <input className={`field ${invalid ? "invalid" : ""} ${mono ? "mono" : ""} ${className ?? ""}`} aria-label={ariaLabel} value={value} placeholder={placeholder} autoFocus={autoFocus} onChange={(e) => onChange(e.target.value)}
    onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} style={{ width, ...style }} />;
}

/** 逗号或换行分隔的列表输入。 */
export function ListField({ values, onChange, placeholder }: { values: string[]; onChange: (v: string[]) => void; placeholder?: string }) {
  const [text, setText] = useState(values.join("，"));
  useEffect(() => setText(values.join("，")), [values.join("\u0000")]);
  return <input className="field" value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)}
    onBlur={() => onChange(text.split(/[,，、\n]/).map((s) => s.trim()).filter(Boolean))} />;
}

// MARK: - 弹窗

/**
 * 离场淡出（#5 #6）：元素被卸载时，在 body 上留一个复制品 fixed 在原位淡出。
 * 经 router 关闭的弹窗已经由 html.closing-sheet 播过淡出，这里跳过。
 */
function useExitGhost(ref: React.RefObject<HTMLElement>, active: boolean) {
  // 只记住元素，不在每次渲染时读布局；离场时才量一次尺寸。
  const last = useRef<HTMLElement | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  useLayoutEffect(() => { if (active && ref.current) last.current = ref.current; });
  const ghost = (el: HTMLElement | null) => {
    if (!el || !el.isConnected || reducedMotion() || document.documentElement.classList.contains("closing-sheet")) return;
    const rect = el.getBoundingClientRect();
    // 大弹窗（设置等）整体克隆代价高：只克隆外壳和第一层面板，内容留空，淡出 120ms
    const big = el.getElementsByTagName("*").length > 400;
    const g = el.cloneNode(!big) as HTMLElement;
    if (big) { const sheet = el.firstElementChild?.cloneNode(false) as HTMLElement | undefined; if (sheet) { const r = (el.firstElementChild as HTMLElement).getBoundingClientRect(); sheet.style.width = `${r.width}px`; sheet.style.height = `${r.height}px`; g.appendChild(sheet); } }
    g.setAttribute("aria-hidden", "true");
    g.classList.add("ghost-out");
    Object.assign(g.style, { position: "fixed", left: `${rect.left}px`, top: `${rect.top}px`, width: `${rect.width}px`, height: `${rect.height}px`, pointerEvents: "none", margin: "0", animationDelay: "0s" });
    document.body.appendChild(g);
    setTimeout(() => g.remove(), 160);
  };
  useLayoutEffect(() => {
    if (active) return;
    const el = last.current; last.current = null; ghost(el);
  }, [active]);
  useLayoutEffect(() => () => { if (activeRef.current) ghost(last.current); }, []);
}

const SheetDepth = createContext(0);

/**
 * 弹窗和浮层的焦点：打开时把焦点移进去（没有 autoFocus 的元素就聚焦第一个可操作元素），
 * Tab 在里面循环；关闭后焦点回到打开它的按钮（DESIGN.md §7）。
 */
export function useFocusReturn(ref: React.RefObject<HTMLElement>) {
  // 在渲染时就记下入口：此时焦点还没被弹窗内容拿走
  const [opener] = useState(() => (typeof document !== "undefined" ? document.activeElement as HTMLElement | null : null));
  useEffect(() => {
    const el = ref.current;
    const focusables = () => [...(el?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select, textarea, [tabindex]:not([tabindex="-1"])') ?? [])]
      .filter((x) => x.offsetParent !== null);
    const t = requestAnimationFrame(() => { if (el && !el.contains(document.activeElement)) focusables()[0]?.focus({ preventScroll: true }); });
    // beta.30：焦点锁定改为在 window 捕获阶段判断，并且只由最上层弹窗处理；焦点已跑到弹窗外也能拉回
    const topmost = () => { const o = [...document.querySelectorAll(".overlay:not(.ghost-out)")]; return o[o.length - 1] === el; };
    const trap = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !el || !topmost()) return;
      // beta.15：子弹层（挂在 body 上）打开时，Tab 交给弹层
      if ([...document.querySelectorAll(".popover:not(.ghost-out)")].some((p) => !el.contains(p))) return;
      const f = focusables(); if (!f.length) return;
      const i = f.indexOf(document.activeElement as HTMLElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); }
      else if (!e.shiftKey && (i === -1 || i === f.length - 1)) { e.preventDefault(); f[0].focus(); }
    };
    const pull = (e: FocusEvent) => {
      if (!el || !topmost() || el.contains(e.target as Node)) return;
      if ((e.target as HTMLElement)?.closest?.(".popover, .toast, .tooltip")) return;
      focusables()[0]?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", trap, true);
    document.addEventListener("focusin", pull);
    return () => {
      cancelAnimationFrame(t);
      window.removeEventListener("keydown", trap, true);
      document.removeEventListener("focusin", pull);
      // 等离场完成、DOM 卸载后再还焦点；入口已不在页面上就不还
      setTimeout(() => {
        if (!opener || !opener.isConnected || opener === document.body) return;
        // beta.14：已经换成另一个弹窗了，焦点留在新弹窗里，不还给旧入口
        const live = [...document.querySelectorAll<HTMLElement>(".overlay:not(.ghost-out)")].filter((o) => o !== el);
        if (live.length && !live.some((o) => o.contains(opener))) return;
        const a = document.activeElement as HTMLElement | null;
        // 用户已经在别处打字就不抢焦点；其他情况（body、应用根、已卸载的弹窗元素）都还给入口
        const typing = a && a !== document.body && a.isConnected && !el?.contains(a) && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
        if (!typing) opener.focus({ preventScroll: true });
      }, 0);
    };
  }, []);
}

const ModalClose = createContext<(() => void) | null>(null);
export function Modal({ onClose, children, dismissOnEscape = true, dismissOnBackdrop = false, ariaLabelledBy, ariaLabel }: { onClose: () => void; children: ReactNode; dismissOnEscape?: boolean;
  /** rc.6（规范 2）：只看不填的窗口（搜索、关于、说明）点背景关闭；有输入内容的窗口保持点背景不关，避免误点丢失 */ dismissOnBackdrop?: boolean; ariaLabelledBy?: string; ariaLabel?: string }) {
  const downOnBackdrop = useRef(false);
  const depth = useContext(SheetDepth);
  const titleID = useId();
  const overlay = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = overlay.current;
    if (!el || ariaLabelledBy || ariaLabel) return;
    const heading = el.querySelector<HTMLElement>(".t-sheet, h1, h2");
    if (heading) {
      if (!heading.id) heading.id = titleID;
      el.setAttribute("aria-labelledby", heading.id);
    } else {
      el.removeAttribute("aria-labelledby");
    }
  }, [children, titleID, ariaLabelledBy, ariaLabel]);
  // beta.14：新弹窗打开时，上一个的离场残影立即移除，不和新弹窗叠在一起
  useLayoutEffect(() => { document.querySelectorAll("body > .overlay.ghost-out").forEach((g) => g.remove()); }, []);
  useExitGhost(overlay, true);
  useFocusReturn(overlay);
  useEffect(() => {
    if (!dismissOnEscape) return;
    // 5.4.1：有弹层或更上层的对话框时，Esc 先交给它们
    const k = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || document.querySelector(".popover:not(.ghost-out)")) return;
      const overlays = [...document.querySelectorAll(".overlay:not(.ghost-out)")];
      if (overlays.length && overlays[overlays.length - 1] !== overlay.current) return;
      e.stopPropagation(); onClose();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose, dismissOnEscape]);
  return createPortal(
    <SheetDepth.Provider value={depth + 1}><ModalClose.Provider value={onClose}>
      <div ref={overlay} className="overlay" role="dialog" aria-modal="true" aria-labelledby={ariaLabelledBy} aria-label={ariaLabel} style={{ zIndex: `calc(var(--z-overlay) + ${depth * 10})` }}
        // 弹窗经 portal 渲染，React 事件仍会沿组件树冒泡到触发它的行；在这里截住点击类事件。键盘事件不截，Esc 等快捷键挂在 window 上。
        onClick={(e) => { e.stopPropagation(); if (dismissOnBackdrop && downOnBackdrop.current && e.target === e.currentTarget) onClose(); downOnBackdrop.current = false; }} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}
        onMouseDown={(e) => { downOnBackdrop.current = e.target === e.currentTarget; }}>{children}</div>
    </ModalClose.Provider></SheetDepth.Provider>,
    document.body,
  );
}

// beta.30：窗口宽度三档（规范 15）——确认 480、录入 640、流程 1040；文件包 1120、导入 1240 等更宽的保持原样
export const sheetTier = (w: number) => (w <= 520 ? 480 : w <= 760 ? 640 : w <= 1040 ? 1040 : w);
export function SheetScaffold({ title, subtitle, width = 560, height, children, leading, trailing, onSubmit, onKeyDown, headerTrailing, headerCenter, context, fixedHeight, onCloseButton, className }: {
  title: string; subtitle?: ReactNode;
  /** beta.18 SheetHeader：标题旁的公司胶囊（徽章 + 名称）。 */ context?: ReactNode;
  /** beta.18 SheetHeader：标题条中间区（大号切换或步骤条）。 */ headerCenter?: ReactNode; width?: number; height?: number; children: ReactNode; leading?: ReactNode; trailing?: ReactNode; onSubmit?: () => void; className?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLDivElement>;
  /** 标题栏右侧（例如步骤条）。 */ headerTrailing?: ReactNode; /** 固定高度：分步流程切换时窗口不跳动。 */ fixedHeight?: boolean;
  /** 右上角 ✕ 关闭按钮。 */ onCloseButton?: () => void;
}) {
  // beta.10：给了高度的窗口一律固定高度——切换选项时窗口不跳，内容多就在里面滚动。
  // beta.22：height 只作为上限，内容少时窗口随内容收起；需要固定高度（多步向导）时显式传 fixedHeight。
  if (fixedHeight === undefined) fixedHeight = false;
  const h = `min(${height ?? 720}px, calc(100vh - 48px))`;
  // 窗口宽度三档见 sheetTier。
  width = sheetTier(width);
  // 5.6：所有弹窗右上角统一有 ✕（没有单独指定时用所在 Modal 的关闭）。
  const modalClose = useContext(ModalClose);
  onCloseButton = onCloseButton ?? modalClose ?? undefined;
  return (
    <div className={`sheet ${className ?? ""}`.trimEnd()} style={{ width: `min(${width}px, calc(100vw - 48px))`, maxHeight: h, height: fixedHeight ? h : undefined }}
      onKeyDown={(e) => {
        onKeyDown?.(e);
        if (!e.defaultPrevented && e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit) { e.preventDefault(); onSubmit(); }
      }}>
      <div className={`sheet-head ${headerCenter ? "has-center" : ""}`} style={headerTrailing || onCloseButton || headerCenter ? { display: "flex", flexDirection: "row", alignItems: "center", gap: 16, textAlign: "left" } : undefined}>
        <div className="sheet-head-title"><span className="row gap10 u-min-width-0 u-flex-wrap-wrap"><span className="t-sheet" title={title}>{title}</span>{context && <span className="sheet-context">{context}</span>}</span>
        {subtitle && <div className="muted">{subtitle}</div>}</div>
        {headerCenter && <div className="sheet-head-center">{headerCenter}</div>}
        {headerTrailing}
        {onCloseButton && <button className="icon-btn sunken" aria-label="关闭" data-tip="关闭（Esc）" onClick={onCloseButton}><Icon name="xmark" size={16} /></button>}
      </div>
      <div className="sheet-body" style={fixedHeight ? { flex: 1 } : undefined}>{children}</div>
      <div className="sheet-feedback" />
      <div className="sheet-foot">{leading}<span className="spacer" />{trailing}</div>
    </div>
  );
}

export function ConfirmSheet({ title, message, details = [], confirmTitle, cancelTitle = "取消", focusCancel = false, destructive, warn, onConfirm, onClose }: {
  title: string; message: string; details?: string[]; confirmTitle: string; cancelTitle?: string; focusCancel?: boolean; destructive?: boolean; warn?: boolean; onConfirm: () => void; onClose: () => void;
}) {
  return (
    <Modal onClose={onClose}>
      <div className="sheet u-width-460px u-padding-28px u-gap-16px">
        <div className="row start gap12">
          <span className="row u-width-38px u-height-38px u-border-radius-50pct u-justify-content-center u-flex-none" style={{ background: destructive ? "var(--red-soft)" : warn ? "var(--amber-soft)" : "var(--band)", color: destructive ? "var(--red-text)" : warn ? "var(--amber-text)" : "var(--ink)" }}>
            <Icon name={destructive || warn ? "exclamationmark.triangle.fill" : "questionmark.circle"} size={17} />
          </span>
          <div className="col gap6">
            <div className="t-sheet">{title}</div>
            <div className="muted">{message}</div>
          </div>
        </div>
        {details.length > 0 && (
          <div className="col gap6 u-padding-16px u-background-band u-border-radius-r-control">
            {details.map((d, i) => <div key={i} className="row baseline gap8"><span className="u-width-4px u-height-4px u-border-radius-2px u-background-muted u-flex-none u-transform-translateY-2px" /><span>{d}</span></div>)}
          </div>
        )}
        <div className="row gap10">
          <span className="spacer" />
          <Button autoFocus={focusCancel} onClick={onClose}>{cancelTitle}</Button>
          <Button kind={destructive ? "danger" : "primary"} autoFocus={!focusCancel} onClick={() => { onClose(); onConfirm(); }}>{confirmTitle}</Button>
        </div>
      </div>
    </Modal>
  );
}


export function CopyTextSheet({ title, subtitle, initial, onCopy, onClose }: { title: string; subtitle?: string; initial: string; onCopy?: () => void; onClose: () => void }) {
  const [text, setText] = useState(initial);
  const [copied, setCopied] = useState(false);
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title={title} subtitle={subtitle ?? "可先修改，再复制到微信、飞书或邮件中。"} width={520} height={460}
        leading={copied ? <span className="row gap6 lime-text"><Icon name="checkmark.circle.fill" size={15} />已复制</span> : null}
        trailing={<>
          <Button onClick={onClose}>取消</Button>
          <Button kind="primary" onClick={async () => { await platform().copyText(text); setCopied(true); onCopy?.(); setTimeout(onClose, 600); }}>复制文本</Button>
        </>}>
        <textarea className="field u-min-height-220px u-width-100pct" value={text} onChange={(e) => setText(e.target.value)} />
      </SheetScaffold>
    </Modal>
  );
}

// MARK: - 状态

export function EmptyStateView({ symbol, art, title, message, actionTitle, action, style }: { symbol: string; art?: EmptyArtName; title: string; message: string; actionTitle?: string; action?: () => void; style?: CSSProperties }) {
  return (
    <div className="col appear u-align-items-center u-gap-12px u-padding-40px u-width-100pct" style={{ ...style }}>
      {/* beta.22 多邻国式空状态：大号厚底边徽章 + 圆体标题 + 一句说明 + 一个主按钮 */}
      {art ? <EmptyArt name={art} /> : <span className="empty-ic"><Icon name={symbol} size={36} strokeWidth={2.5} /></span>}
      <div className="col gap6 u-align-items-center u-max-width-380px u-text-align-center">
        <div className="t-headline">{title}</div>
        <div className="muted empty-msg">{message}</div>
      </div>
      {actionTitle && action && <Button className="u-margin-top-4px" kind="primary" onClick={action}>{actionTitle}</Button>}
    </div>
  );
}

export function ErrorStateView({ title, message, retryTitle = "重试", retry }: { title: string; message: string; retryTitle?: string; retry?: () => void }) {
  return (
    <div className="col appear u-align-items-center u-gap-12px u-padding-40px u-width-100pct">
      <span className="empty-ic u-background-danger-soft u-color-danger"><Icon name="exclamationmark.triangle.fill" size={20} /></span>
      <div className="col gap4 u-align-items-center u-max-width-380px u-text-align-center">
        <div className="t-section">{title}</div>
        <div className="muted">{message}</div>
      </div>
      {retry && <Button size="small" icon="arrow.clockwise" onClick={retry}>{retryTitle}</Button>}
    </div>
  );
}

export const Skeleton = ({ width, height = 12 }: { width?: number | string; height?: number }) =>
  <div className="skeleton" style={{ width: width ?? "100%", height, borderRadius: Math.min(height / 2, 10) }} />;




/** 页头：面包屑 → 大标题 + 右侧操作 → 一行说明 → 数字卡（可选）。所有页面共用。 */
export type PageStat = { label: string; value: number; unit?: string; tone?: "bad" | "warn" | "accent" | "ok"; icon?: string; onClick?: () => void };

/** 5.6：从别处跳入时，页头的面包屑位置换成“‹ 返回 …”。由 Shell 提供。 */
export const BackContext = createContext<{ label: string; onBack: () => void } | null>(null);

export function PageHeader({ title, subtitle, children, stats, scope, crumb }: { title: ReactNode; subtitle?: ReactNode; children?: ReactNode; stats?: PageStat[]; scope?: string; crumb?: ReactNode }) {
  const back = useContext(BackContext);
  return (
    <div className="page-head">
      {back ? <div className="crumb"><button className="back-link" onClick={back.onBack} title={`返回${back.label}`}><Icon name="chevron.left" size={12} strokeWidth={2.75} /><span className="ellipsis">{back.label}</span></button></div>
        : crumb && <div className="crumb">{crumb}</div>}
      <div className="page-head-row">
        <h1 className="t-page ellipsis grow" tabIndex={-1}>{title}</h1>
        {children}
      </div>
      {(subtitle || scope) && <div className="sub">{subtitle ?? `范围：${scope}`}</div>}
      {!!stats?.length && <div className="u-margin-top-12px"><Metrics stats={stats} /></div>}
    </div>
  );
}

/** 数字卡：一排等宽小卡，值用大号圆体字；可点的卡去到对应页面。 */
export function Metrics({ stats }: { stats: PageStat[] }) {
  return (
    <div className="metrics">
      {stats.map((st) => {
        const tone = st.tone === "bad" && st.value ? "bad" : st.tone === "warn" && st.value ? "warn" : "";
        const icon = st.icon ?? (tone === "bad" ? "exclamationmark.circle.fill" : tone === "warn" ? "clock" : "checkmark.circle.fill");
        const body = <>
          <span className="v"><Icon name={icon} size={20} /><TweenNumber value={st.value} />{st.unit && <span className="big-unit u-align-self-flex-end u-padding-bottom-6px">{st.unit}</span>}</span>
          <span className="t-label">{st.label}</span>
        </>;
        return st.onClick
          ? <button key={st.label} className={`metric ${tone}`} onClick={st.onClick} title={`查看${st.label}`}>{body}<Icon name="chevron.right" className="metric-arrow" size={16} /></button>
          : <div key={st.label} className={`metric ${tone}`}>{body}</div>;
      })}
    </div>
  );
}

/** 页签：绿色下划线。 */
export function Tabs<V extends string | number>({ tabs, value, onChange }: { tabs: [V, string, number?][]; value: V; onChange: (v: V) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([v, label, count]) => (
        <button key={String(v)} role="tab" aria-selected={v === value} onClick={() => onChange(v)}>
          {label}{count !== undefined && <span className="count">{count}</span>}
        </button>
      ))}
      <span className="spacer drag-region" aria-hidden="true" />
    </div>
  );
}

/** 状态横幅：左边立体徽章，右边一句结论和说明。 */
export function Banner({ tone = "ok", icon, title, children, actions }: { tone?: "ok" | "warn" | "bad"; icon?: string; title: ReactNode; children?: ReactNode; actions?: ReactNode }) {
  const [wiggle, setWiggle] = useState(false);
  return (
    <div className={`banner ${tone === "ok" ? "" : tone}`}>
      <button className={`emblem ${tone === "ok" ? "" : tone} ${wiggle ? "wiggle" : ""}`} aria-hidden tabIndex={-1} onClick={() => { setWiggle(false); requestAnimationFrame(() => setWiggle(true)); }} onAnimationEnd={() => setWiggle(false)}>
        <Icon name={icon ?? (tone === "ok" ? "checkmark" : tone === "warn" ? "clock" : "exclamationmark")} size={30} strokeWidth={3} />
      </button>
      <div className="banner-body">
        <div className="t-headline">{title}</div>
        {children && <p>{children}</p>}
      </div>
      {actions}
    </div>
  );
}

/** 卡片：白底 2px 描边，圆角 20。 */
export function Card({ title, action, children, tone, flush, style, className }: { title?: ReactNode; action?: ReactNode; children?: ReactNode; tone?: "amber" | "red" | "blue" | "green-card"; flush?: boolean; style?: CSSProperties; className?: string }) {
  return (
    <section className={`card ${flush ? "flush" : ""} ${tone ?? ""} ${className ?? ""}`} style={style}>
      {(title || action) && <div className={`card-head ${flush ? "pad" : ""}`}>{typeof title === "string" ? <h2 className="t-card">{title}</h2> : title}{action}</div>}
      {children}
    </section>
  );
}

/** 完成度条：与 ProgressBar 同一套样式，满了为绿，未满为琥珀。 */
export function ProgressTrack({ value, width = 48 }: { value: number; width?: number }) {
  const v = Math.max(0, Math.min(1, value));
  return <span aria-hidden className="progress u-display-block" style={{ width }}><span className={`progress-fill ${v >= 1 ? "green" : "amber"}`} style={{ width: `${v * 100}%` }} /></span>;
}

// ---------- 5.5：设计系统补齐的组件 ----------

/** 进度条：6px 轨道、圆角 3，填充 ink（或品牌绿）。全应用统一用它。 */
export function ProgressBar({ value, tone = "ink", label }: { value: number; tone?: "ink" | "green" | "amber"; label?: string }) {
  const v = Math.max(0, Math.min(1, value || 0));
  return <div className="progress" role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v * 100)}>
    <span className={`progress-fill ${tone}`} style={{ width: `${v * 100}%` }} />
  </div>;
}

/** 提示条：一行图标 + 说明，可带一个操作。tone 对应设计系统的软底色。 */
export function Note({ tone = "neutral", icon, children, action }: { tone?: "neutral" | "info" | "warn" | "bad" | "ok"; icon?: string; children: ReactNode; action?: ReactNode }) {
  const def = tone === "warn" ? "exclamationmark.triangle.fill" : tone === "bad" ? "exclamationmark.circle.fill" : tone === "ok" ? "checkmark.circle.fill" : "info.circle";
  return <div className={`note ${tone}`} role="note"><span className="note-icon"><Icon name={icon ?? def} size={14} /></span><div className="note-body">{children}</div>{action}</div>;
}

/** 滑块：原生 range，外观按设计系统（6px 轨道、品牌绿已选段、22px 圆钮）。右侧配数值框，可直接输入。 */
export function Slider({ value, min, max, step = 1, onChange, label, format, parse, unitWidth = 84 }: {
  value: number; min: number; max: number; step?: number; onChange: (v: number) => void; label: string; format?: (v: number) => string; parse?: (s: string) => number; unitWidth?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  const pct = ((value - min) / (max - min)) * 100;
  const commit = () => { if (text === null) return; const n = parse ? parse(text) : parseFloat(text.replace(/[^\d.-]/g, "")); if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, Math.round(n / step) * step))); setText(null); };
  return <div className="slider-row">
    <input type="range" className="slider" min={min} max={max} step={step} value={value} aria-label={label} style={{ "--pct": `${pct}%` } as CSSProperties}
      onChange={(e) => onChange(Number(e.target.value))} />
    <input className="field num slider-value" style={{ width: unitWidth }} aria-label={`${label}（数值）`} value={text ?? (format ? format(value) : String(value))}
      onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") setText(null); }} />
  </div>;
}

/** 颜色色块：28px 圆，选中时白色内圈 + 品牌绿外圈。 */
export function ColorSwatch({ color, selected, onPick, label }: { color: string; selected: boolean; onPick: () => void; label: string }) {
  return <button className={`swatch ${selected ? "on" : ""}`} style={{ background: color }} aria-label={label} aria-pressed={selected} data-tip={label} onClick={onPick} />;
}

/** 容器宽度低于 px 时为 true（容器查询的 JS 版，给需要换结构的布局用）。 */
export function useNarrow(ref: React.RefObject<HTMLElement>, px: number) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    const ro = new ResizeObserver(([e]) => setNarrow(e.contentRect.width < px));
    ro.observe(el); return () => ro.disconnect();
  }, [ref, px]);
  return narrow;
}

// ---------- 5.5.1 ----------

export type Fate = "omit" | "asis" | "wm";
/** 清单每行的去向：不放入 / 原样 / 加水印。limited 时只有前两段（不能加水印或未开水印）。 */
export function FileFate({ value, onChange, limited, disabled, label }: { value: Fate; onChange: (v: Fate) => void; limited?: boolean; disabled?: boolean; label: string }) {
  // 5.6：只有“放不放”两种去向时用复选框，不再用分段控件。
  if (limited) return <Checkbox checked={value !== "omit"} disabled={disabled} ariaLabel={`放入 ${label}`} onChange={(on) => onChange(on ? "asis" : "omit")}>放入</Checkbox>;
  const opts: [Fate, string][] = [["omit", "不放入"], ["asis", "原样"], ["wm", "加水印"]];
  return <div className="fate" role="radiogroup" aria-label={`${label}的去向`}>
    {opts.map(([v, l]) => <button key={v} role="radio" aria-checked={value === v} disabled={disabled} className={`${value === v ? "on" : ""} ${v}`} onClick={() => value !== v && onChange(v)}>{l}</button>)}
  </div>;
}

/** 步骤条：已完成为绿勾，当前为绿底数字。 */
export function StepBar({ steps, current }: { steps: string[]; current: number }) {
  return <ol className="stepbar" aria-label="步骤">
    {steps.map((s, i) => <li key={s} className={i < current ? "done" : i === current ? "cur" : ""} aria-current={i === current ? "step" : undefined}>
      {i > 0 && <span className="stepbar-line" aria-hidden />}
      <span className="stepbar-dot" aria-hidden>{i < current ? <Icon name="checkmark" size={12} /> : i + 1}</span><span>{s}</span>
    </li>)}
  </ol>;
}

/** 文件包步骤条：可选的“水印”步骤淡入淡出，首尾步骤始终留在原位。 */
export function PacketStepBar({ watermarkEnabled, stage, done = false }: {
  watermarkEnabled: boolean; stage: "files" | "watermark" | "export"; done?: boolean;
}) {
  const labels = { files: "选文件", watermark: "水印", export: "导出" };
  const steps: (keyof typeof labels)[] = watermarkEnabled ? ["files", "watermark", "export"] : ["files", "export"];
  const current = done ? steps.length : steps.indexOf(stage);
  const state = (step: keyof typeof labels) => {
    const index = steps.indexOf(step);
    if (index < 0) return "";
    return index < current ? "done" : index === current ? "cur" : "";
  };
  const dot = (step: "files" | "watermark", number: number) => state(step) === "done" ? <Icon name="checkmark" size={12} /> : number;
  return <div className="packet-stepbar" data-watermark={watermarkEnabled ? "on" : "off"} data-stage={done ? "done" : stage} role="group" aria-label="步骤">
    <span className="sr-only" role="status">{done ? "全部步骤已完成" : `第 ${current + 1} 步，共 ${steps.length} 步：${labels[stage]}`}</span>
    <span className="packet-stepbar-line line-a" aria-hidden />
    <span className="packet-stepbar-line line-bridge" aria-hidden />
    <span className="packet-stepbar-line line-b" aria-hidden />
    <span className={`packet-stepbar-item files ${state("files")}`} aria-hidden>
      <span className="stepbar-dot">{dot("files", 1)}</span><span>选文件</span>
    </span>
    <span className={`packet-stepbar-item watermark ${state("watermark")}`} aria-hidden>
      <span className="stepbar-dot">{dot("watermark", 2)}</span><span>水印</span>
    </span>
    <span className={`packet-stepbar-item export ${state("export")}`} aria-hidden>
      <span className="stepbar-dot">{done ? <Icon name="checkmark" size={12} /> : <><span className="packet-step-number two">2</span><span className="packet-step-number three">3</span></>}</span><span>导出</span>
    </span>
  </div>;
}

/** 带图标和说明的选项卡（复选语义）。 */
export function OptionCard({ checked, onChange, icon, title, children, disabled }: { checked: boolean; onChange: (v: boolean) => void; icon: string; title: string; children: ReactNode; disabled?: boolean }) {
  return <button className={`option-card ${checked ? "on" : ""}`} role="checkbox" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}>
    <span className="option-card-head"><span className="option-card-icon"><Icon name={icon} size={16} /></span><span className="t-row grow">{title}</span><ChoiceMark on={checked} square /></span>
    <span className="t-meta muted">{children}</span>
  </button>;
}

/** 一行滑块：标签 ｜ 滑块 ｜ 数值框。 */
export function SliderRow(p: { label: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; format?: (v: number) => string }) {
  return <div className="slider-line"><span className="t-row slider-line-label">{p.label}</span><Slider {...p} /></div>;
}

/** 5.5.5：单选选项卡（圆形单选 + 标题 + 说明），选中时 green-soft 底、品牌绿描边。children 放在说明下方（如生效日）。 */
export function RadioCard({ selected, onSelect, title, detail, children }: { selected: boolean; onSelect: () => void; title: string; detail: ReactNode; children?: ReactNode }) {
  return <div className={`option-card radio ${selected ? "on" : ""} u-flex-direction-row u-gap-12px u-cursor-pointer`} role="radio" aria-checked={selected} tabIndex={0} onClick={onSelect}
    onKeyDown={(e) => { if (e.target === e.currentTarget && (e.key === " " || e.key === "Enter")) { e.preventDefault(); onSelect(); } }}>
    <span aria-hidden="true" className={`mark radio-dot${selected ? " on" : ""}`} />
    <span className="col grow u-gap-6px u-min-width-0">
      <span className="t-row">{title}</span><span className="t-meta muted">{detail}</span>
      {selected && children && <span onClick={(e) => e.stopPropagation()}>{children}</span>}
    </span>
  </div>;
}

/** 5.6.0（Figma 规范 23 惊喜时刻）：完成类空状态的文案按天轮换，同一天不变 */
export function delight(lines: string[], seed = new Date()): string {
  const day = Math.floor((seed.getTime() - seed.getTimezoneOffset() * 60_000) / 86_400_000);
  return lines[((day % lines.length) + lines.length) % lines.length];
}

/** 5.6.0 RC（性能）：长列表分批渲染。先画前 step 行，滚到底部附近再接着画；resetKey 变化（筛选、搜索）时回到第一批。 */
export function useProgressive(total: number, resetKey: string, step = 150, mustShow = 0): { limit: number; sentinel: ReactNode } {
  const [limit, setLimit] = useState(step);
  const key = useRef(resetKey);
  if (key.current !== resetKey) { key.current = resetKey; if (limit !== step) setLimit(step); }
  const eff = Math.max(limit, mustShow + 1);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current; if (!el || eff >= total) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setLimit((l) => Math.max(l, eff) + step); }, { rootMargin: "800px 0px" });
    io.observe(el); return () => io.disconnect();
  }, [eff, total, step]);
  return { limit: eff, sentinel: eff < total ? <div ref={ref} className="progressive-sentinel" aria-hidden="true" /> : null };
}
