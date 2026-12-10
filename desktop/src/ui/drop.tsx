// 拖入文件：Tauri 的原生拖放事件给出文件路径，main.tsx 把它转发到鼠标下方带 data-drop 的区域。

import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from "react";

let current: HTMLElement | null = null;

/** main.tsx 调用：拖动经过时标记目标区域。 */
export function dragOver(x: number, y: number) {
  const el = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-drop]") ?? null;
  if (el === current) return;
  current?.dispatchEvent(new CustomEvent("charter-dragleave"));
  current = el;
  current?.dispatchEvent(new CustomEvent("charter-dragenter"));
}
export function dragEnd() { current?.dispatchEvent(new CustomEvent("charter-dragleave")); current = null; }

export function useDropTarget(onDrop?: (paths: string[]) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const [targeted, setTargeted] = useState(false);
  const cb = useRef(onDrop);
  cb.current = onDrop;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const drop = (e: Event) => { setTargeted(false); cb.current?.((e as CustomEvent<string[]>).detail); };
    const enter = () => setTargeted(true);
    const leave = () => setTargeted(false);
    el.addEventListener("charter-drop", drop);
    el.addEventListener("charter-dragenter", enter);
    el.addEventListener("charter-dragleave", leave);
    return () => { el.removeEventListener("charter-drop", drop); el.removeEventListener("charter-dragenter", enter); el.removeEventListener("charter-dragleave", leave); };
  }, []);
  return { ref, targeted };
}

/** 包住一块区域：拖入时描 2px 黑框、内容轻微内缩，顶部出一行提示（#20）。 */
export function DropTarget({ message, onDrop, children, style, className }: { className?: string; message?: string; onDrop?: (paths: string[]) => void; children: ReactNode; radius?: number; style?: CSSProperties }) {
  const { ref, targeted } = useDropTarget(onDrop);
  const showTarget = !!onDrop && targeted;
  return (
    <div ref={ref} data-drop={onDrop ? true : undefined} className={`drop-host u-position-relative ${className ?? ""}`} data-targeted={showTarget || undefined} style={style}>
      {children}
      {showTarget && <div className="drop-tip" role="status">{message}</div>}
    </div>
  );
}

function Paper({ rotate, x }: { rotate: number; x: number }) {
  return (
    <div className="col u-position-absolute u-top-3px u-width-84px u-height-104px u-background-paper u-border-radius-r-input u-padding-16px-12px-0 u-gap-4px u-box-shadow-paper-shadow" style={{ left: x, transform: `rotate(${rotate}deg)` }}>
      <span className="u-height-6px u-border-radius-radius-xs u-background-emphasis-80" />
      {[0, 1, 2].map((i) => <span className="u-height-6px u-border-radius-radius-xs u-background-line" key={i} style={{ marginTop: i === 0 ? 2 : 0 }} />)}
    </div>
  );
}

export function DropZone({ title, subtitle, action, onDrop }: { title: string; subtitle: string; action: () => void; onDrop: (paths: string[]) => void }) {
  const { ref, targeted } = useDropTarget(onDrop);
  return (
    <div ref={ref} data-drop role="button" tabIndex={0} className="dropzone u-position-relative u-display-flex u-align-items-center u-gap-24px u-padding-40px u-border-radius-r-emblem u-background-lime u-color-on-lime u-cursor-pointer" onClick={action}
      onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); action(); } }}
      title="拖入文件或文件夹，或点按选择文件" aria-label={`${title}。拖入文件或文件夹，或按回车选择文件`}
      data-targeted={targeted || undefined}>
      <div className="col grow u-gap-6px">
        <span className="u-font-size-fs-headline u-font-weight-fw-title u-letter-spacing-m0_5">{title}</span>
        <span className="t-body u-opacity-0_75">{subtitle}</span>
      </div>
      <div className="u-position-relative u-width-150px u-height-110px u-flex-none" aria-hidden>
        <Paper rotate={-8} x={0} /><Paper rotate={2} x={32} /><Paper rotate={10} x={64} />
      </div>
      {targeted && <div className="u-position-absolute u-inset-10px u-border-radius-r-tile u-border-2px-dashed-on-lime-50 u-pointer-events-none" aria-hidden />}
    </div>
  );
}
