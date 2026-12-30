import { beforeEach, describe, expect, it } from "vitest";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { cmdKey, enterLabel, guardComposition, multiKey, secretPlace, shortcutLabel } from "../ui/keys";

const as = (os: "mac" | "windows") => { const p = new MemoryPlatform("{}"); (p as unknown as { os: string }).os = os; setPlatform(p); };
const k = (m: Partial<Record<"metaKey" | "ctrlKey" | "altKey" | "shiftKey", boolean>>) => ({ metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...m });

describe("双端按键", () => {
  beforeEach(() => as("mac"));
  it("Mac 只认 ⌘，不抢 ⌃K、⌃F 这类系统文字编辑键", () => { expect(cmdKey(k({ metaKey: true }))).toBe(true); expect(cmdKey(k({ ctrlKey: true }))).toBe(false); expect(cmdKey(k({ ctrlKey: true, metaKey: true }))).toBe(false); });
  it("Windows 只认 Ctrl，不把 AltGr 和 Win 键当快捷键", () => { as("windows"); expect(cmdKey(k({ ctrlKey: true }))).toBe(true); expect(cmdKey(k({ ctrlKey: true, altKey: true }))).toBe(false); expect(cmdKey(k({ metaKey: true }))).toBe(false); });
  it("多选点击两端各按系统习惯", () => { expect(multiKey(k({ metaKey: true }))).toBe(true); expect(multiKey(k({ ctrlKey: true }))).toBe(false); expect(multiKey(k({ shiftKey: true }))).toBe(true); as("windows"); expect(multiKey(k({ ctrlKey: true }))).toBe(true); });
  it("提示文字按系统写", () => {
    expect([shortcutLabel("↩", true), enterLabel()]).toEqual(["⇧⌘↩", "↩"]); expect(secretPlace()).toContain("钥匙串");
    as("windows"); expect([shortcutLabel("↩", true), shortcutLabel("K"), enterLabel()]).toEqual(["Ctrl+Shift+Enter", "Ctrl+K", "Enter"]); expect(secretPlace()).not.toContain("钥匙串");
  });
  it("组字时按键不到页面，也不拦输入法的默认行为；组完恢复", () => {
    const t = new EventTarget(), got: string[] = []; const off = guardComposition(t as unknown as Window); t.addEventListener("keydown", (e) => got.push((e as unknown as { key: string }).key));
    const fire = (o: object) => { const e = Object.assign(new Event("keydown", { cancelable: true }), o); t.dispatchEvent(e); return e.defaultPrevented; };
    expect(fire({ key: "Enter", isComposing: true })).toBe(false); fire({ key: "Process", keyCode: 229 }); expect(got).toEqual([]);
    fire({ key: "Enter", isComposing: false }); off(); expect(got).toEqual(["Enter"]);
  });
});
