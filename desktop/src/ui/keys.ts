// 双端按键约定。所有快捷键只在这里判断修饰键，页面不再自己写 metaKey || ctrlKey。
import { platform } from "../platform/platform";

/** 浏览器预览没有系统标识，按所在电脑判断。 */
const isMac = () => { const os = platform().os; return os === "mac" || (os === "web" && typeof navigator !== "undefined" && /Mac/.test(navigator.platform)); };

type Mods = { metaKey: boolean; ctrlKey: boolean; altKey: boolean };
/** Mac 只认 ⌘：⌃K、⌃F、⌃E 是系统自带的文字编辑键。Windows 只认 Ctrl，并排除 AltGr（系统会报成 Ctrl+Alt）。 */
export const cmdKey = (e: Mods) => (isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.altKey);
/** 多选点击用的修饰键，与系统文件列表一致。 */
export const multiKey = (e: Mods & { shiftKey: boolean }) => cmdKey(e) || e.shiftKey;

/** 快捷键的显示：Mac 用 ⌘ / ⇧，Windows 用 Ctrl+ / Ctrl+Shift+。 */
export function shortcutLabel(key: string, shift = false) {
  const mac = isMac();
  return mac ? `${shift ? "⇧" : ""}⌘${key}` : `${shift ? "Ctrl+Shift+" : "Ctrl+"}${key === "↩" ? "Enter" : key}`;
}
export const enterLabel = () => (isMac() ? "↩" : "Enter");

/** 输入法组字时，回车、Esc、方向键和 Tab 都归输入法。在最外层拦一次，弹窗、下拉和列表就不会抢；不阻止默认行为，选词照常。 */
export function guardComposition(target: Window) {
  const h = (e: KeyboardEvent) => { if (e.isComposing || e.keyCode === 229) e.stopImmediatePropagation(); };
  target.addEventListener("keydown", h, true);
  return () => target.removeEventListener("keydown", h, true);
}

/** 自动备份密码放在哪里，按系统说。 */
export const secretPlace = () => (platform().os === "windows" ? "由 Windows 加密保存在这台电脑上" : "保存在这台电脑的系统钥匙串里");
