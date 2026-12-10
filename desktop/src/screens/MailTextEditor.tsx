import React, { useEffect, useRef } from "react";
import { Icon } from "../ui/Icon";
import { ActionMenu, item } from "../ui/kit";

/**
 * 5.6 邮件模板编辑器：正文照常打字、回车换行；固定标签以“胶囊”嵌在文字里（不可拆开编辑），
 * 存储仍是 "{公司名}" 这样的模板字符串。
 */
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const chip = (tag: string) => `<span class="mte-chip" contenteditable="false" draggable="true" data-tag="${esc(tag)}">${esc(tag)}</span>`;
function toHTML(v: string) {
  return v.split("\n").map((line) => esc(line).replace(/\{([^{}]+)\}/g, (_m, k) => chip(k)) || "<br>").map((l) => `<div>${l}</div>`).join("");
}
function serialize(root: HTMLElement): string {
  const lines: string[] = [];
  let cur = "";
  const walk = (n: Node) => {
    if (n.nodeType === 3) { cur += n.textContent ?? ""; return; }
    const el = n as HTMLElement;
    if (el.dataset?.tag) { cur += `{${el.dataset.tag}}`; return; }
    if (el.tagName === "BR") { const p = el.parentElement; if (p && p !== root && p.lastChild === el) return; lines.push(cur); cur = ""; return; }
    const block = el.tagName === "DIV" || el.tagName === "P";
    if (block && cur) { lines.push(cur); cur = ""; }
    el.childNodes.forEach(walk);
    if (block) { lines.push(cur); cur = ""; }
  };
  root.childNodes.forEach(walk);
  if (cur) lines.push(cur);
  // 每个 <div> 末尾的 <br> 会多出一个空串
  return lines.join("\n").replace(/\u200b/g, "").replace(/\n{3,}/g, "\n\n").replace(/^\n+|\n+$/g, "");
}

export function MailTextEditor({ value, onChange, tags, singleLine, ariaLabel, placeholder }: {
  value: string; onChange: (v: string) => void; tags: readonly string[]; singleLine?: boolean; ariaLabel: string; placeholder?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const last = useRef<string | null>(null);
  useEffect(() => {
    const el = ref.current; if (!el) return;
    if (value !== last.current) { el.innerHTML = toHTML(value); last.current = value; }
  }, [value]);
  const emit = () => { const el = ref.current; if (!el) return; const v = serialize(el); last.current = v; onChange(singleLine ? v.replace(/\n/g, " ") : v); };
  const saved = useRef<Range | null>(null);
  const remember = () => { const sel = window.getSelection(); const el = ref.current; if (sel && sel.rangeCount && el && el.contains(sel.getRangeAt(0).startContainer)) saved.current = sel.getRangeAt(0).cloneRange(); };
  const insert = (tag: string) => {
    const el = ref.current; if (!el) return;
    el.focus();
    const sel = window.getSelection();
    let range = saved.current && el.contains(saved.current.startContainer) ? saved.current : sel && sel.rangeCount ? sel.getRangeAt(0) : null;
    if (!range || !el.contains(range.startContainer)) { range = document.createRange(); range.selectNodeContents(el.lastElementChild ?? el); range.collapse(false); }
    const tmp = document.createElement("span"); tmp.innerHTML = chip(tag);
    const node = tmp.firstChild!; const space = document.createTextNode("​");
    range.deleteContents(); range.insertNode(space); range.insertNode(node);
    range.setStartAfter(space); range.collapse(true); sel?.removeAllRanges(); sel?.addRange(range);
    emit();
  };
  // beta.17：标签可以用鼠标拖到正文里任意位置（同一编辑框内是移动）
  const dragging = useRef<HTMLElement | null>(null);
  const caretAt = (x: number, y: number): Range | null => {
    const d = document as any;
    if (d.caretRangeFromPoint) return d.caretRangeFromPoint(x, y);
    const pos = d.caretPositionFromPoint?.(x, y); if (!pos) return null;
    const r = document.createRange(); r.setStart(pos.offsetNode, pos.offset); r.collapse(true); return r;
  };
  const onDragStart = (e: React.DragEvent) => {
    const t = (e.target as HTMLElement).closest?.(".mte-chip") as HTMLElement | null;
    if (!t) return;
    dragging.current = t;
    e.dataTransfer.setData("text/x-charter-tag", t.dataset.tag ?? ""); e.dataTransfer.setData("text/plain", `{${t.dataset.tag}}`);
    e.dataTransfer.effectAllowed = "move";
    // 动效规范 · 拖动：拿起时浮起放大 + 阴影（拖动影像），原位置留 40% 透明占位
    const ghost = t.cloneNode(true) as HTMLElement; ghost.classList.add("mte-chip-ghost"); document.body.appendChild(ghost);
    e.dataTransfer.setDragImage(ghost, ghost.offsetWidth / 2, ghost.offsetHeight / 2);
    requestAnimationFrame(() => { ghost.remove(); t.classList.add("dragging"); });
  };
  // 拖动中：光标处显示 2px 绿色插入竖线
  const caretLine = useRef<HTMLSpanElement>(null);
  const showCaret = (x: number, y: number) => {
    const el = ref.current, line = caretLine.current; if (!el || !line) return;
    const r = caretAt(x, y); if (!r || !el.contains(r.startContainer)) { line.hidden = true; return; }
    const rect = r.getClientRects()[0] ?? (r.startContainer as Element).getBoundingClientRect?.(); const box = el.getBoundingClientRect();
    if (!rect) { line.hidden = true; return; }
    line.hidden = false; line.style.left = `${rect.left - box.left + el.scrollLeft}px`; line.style.top = `${rect.top - box.top + el.scrollTop}px`; line.style.height = `${Math.max(18, rect.height)}px`;
  };
  const onDrop = (e: React.DragEvent) => {
    const tag = e.dataTransfer.getData("text/x-charter-tag");
    const el = ref.current; if (!tag || !el) return;
    e.preventDefault();
    const range = caretAt(e.clientX, e.clientY);
    if (!range || !el.contains(range.startContainer) || (dragging.current && dragging.current.contains(range.startContainer))) { dragging.current?.classList.remove("dragging"); dragging.current = null; return; }
    const tmp = document.createElement("span"); tmp.innerHTML = chip(tag);
    const node = tmp.firstChild!;
    range.insertNode(node);
    // 落位：在插入点回弹（320ms），原占位收拢
    (node as HTMLElement).classList.add("landed"); setTimeout(() => (node as HTMLElement).classList?.remove("landed"), 400);
    if (caretLine.current) caretLine.current.hidden = true;
    if (dragging.current && el.contains(dragging.current)) dragging.current.remove();
    dragging.current = null;
    const sel = window.getSelection(); const after = document.createRange(); after.setStartAfter(node); after.collapse(true); sel?.removeAllRanges(); sel?.addRange(after);
    emit();
  };
  return (
    <div className="col gap8">
      <div className="mte-wrap">
      <span ref={caretLine} className="mte-caret" hidden aria-hidden="true" />
      <div ref={ref} onDragStart={onDragStart} onDragOver={(e) => { if (e.dataTransfer.types.includes("text/x-charter-tag")) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; showCaret(e.clientX, e.clientY); } }} onDrop={onDrop}
        onDragLeave={() => { if (caretLine.current) caretLine.current.hidden = true; }}
        onDragEnd={() => { dragging.current?.classList.remove("dragging"); dragging.current = null; if (caretLine.current) caretLine.current.hidden = true; }} className={`mte ${singleLine ? "single" : ""}`} contentEditable suppressContentEditableWarning role="textbox" aria-multiline={!singleLine} aria-label={ariaLabel}
        data-placeholder={placeholder} onInput={() => { emit(); remember(); }} onBlur={() => { remember(); emit(); }} onKeyUp={remember} onMouseUp={remember}
        onKeyDown={(e) => { if (singleLine && e.key === "Enter") e.preventDefault(); }}
        onPaste={(e) => { e.preventDefault(); document.execCommand("insertText", false, e.clipboardData.getData("text/plain")); }} />
      </div>
      {/* beta.13：字段收成一个“插入字段”菜单 */}
      <div className="row gap6"><ActionMenu title="插入字段" icon="plus" size="small" kind="quiet" entries={tags.map((t) => item(t, "plus", () => insert(t)))} /></div>
    </div>
  );
}
