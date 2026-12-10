import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * beta.18 样式检查：界面样式只能用设计令牌（Figma「Charter Tokens」）。
 * 圆角、字号、字重必须写变量；直接写的颜色、阴影和 !important 不允许比基线更多。
 * 需要新值时，先在 Figma 和 :root 里加令牌，再使用。
 */
const root = join(__dirname, "..");
const files = [join(root, "ui/styles.css"), ...readdirSync(join(root, "screens")).filter((f) => f.endsWith(".css")).map((f) => join(root, "screens", f)),
  ...readdirSync(join(root, "ui")).filter((f) => f.endsWith(".css") && f !== "styles.css").map((f) => join(root, "ui", f))];
const body = (f: string) => { const s = readFileSync(f, "utf8"); return f.endsWith("styles.css") ? s.split("\n").slice(60).join("\n") : s; };
// 令牌定义（--名称: 值）、色相环和遮罩本身就是取值来源，不算“直接写的颜色”
const all = files.map(body).join("\n");
const usage = all.split("\n").map((l) => l.replace(/--[\w-]+\s*:[^;]+;?/g, "")).filter((l) => !/conic-gradient|mask-image/.test(l)).join("\n");
const count = (re: RegExp) => (usage.match(re) ?? []).length;

// 基线（beta.18 落地时的数量）：只能减少，不能增加
const BASELINE = { hex: 0, rgba: 0, important: 14 };

describe("设计令牌", () => {
  it("圆角只用令牌（0、1px、2px、50% 除外）", () => {
    const bad = (all.match(/border(?:-[a-z]+)*-radius\s*:[^;}]*/g) ?? []).filter((d) => /\b(?:[3-9]|\d{2,})(?:\.\d+)?px/.test(d));
    expect(bad).toEqual([]);
  });
  it("层级只用令牌（10 以内的局部叠放除外）", () => { expect(all.match(/z-index\s*:\s*\d{2,}/g) ?? []).toEqual([]); });
  it("字号只用令牌", () => { expect(all.match(/font-size\s*:\s*[0-9.]+px/g) ?? []).toEqual([]); });
  it("字重只用令牌", () => { expect(all.match(/font-weight\s*:\s*\d{3}\b/g) ?? []).toEqual([]); });
  it("不直接写颜色；!important 只留给减弱动态、禁用态和离场残影", () => {
    expect(count(/#[0-9A-Fa-f]{3,8}\b/g)).toBeLessThanOrEqual(BASELINE.hex);
    expect(count(/rgba?\(/g)).toBeLessThanOrEqual(BASELINE.rgba);
    expect(count(/!important/g)).toBeLessThanOrEqual(BASELINE.important);
  });
});

describe("行内样式", () => {
  // beta.19：写死的行内样式已收拢为 ui/utilities.css 的工具类；行内只留随数据变化的值
  const tsx = [...readdirSync(join(root, "screens")).filter((f) => f.endsWith(".tsx")).map((f) => join(root, "screens", f)),
    ...readdirSync(join(root, "ui")).filter((f) => f.endsWith(".tsx")).map((f) => join(root, "ui", f))];
  it("没有只含常量的 style={{…}}", () => {
    const bad = tsx.flatMap((f) => readFileSync(f, "utf8").match(/style=\{\{\s*(?:["']?[a-zA-Z]+["']?\s*:\s*(?:-?[0-9.]+|"[^"]*"|'[^']*')\s*,?\s*)+\}\}/g) ?? []);
    expect(bad).toEqual([]);
  });
  it("工具类同样只用令牌", () => {
    const util = readFileSync(join(root, "ui/utilities.css"), "utf8");
    expect(util.match(/font-size:\s*[0-9.]+px|font-weight:\s*\d{3}|#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
  });
});
