// 从 desktop 运行 npm run build 后执行 node scripts/qa-focus-motion.mjs。所有业务数据来自内存样例。
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { preview } from "vite";
import { chromium, expect } from "playwright/test";

async function verifyMenu(page) {
  await page.locator(".side").getByRole("button", { name: /^申报日历/ }).click();
  const more = page.getByRole("button", { name: "更多", exact: true });
  await more.focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu");
  await expect(menu.getByRole("menuitem", { name: /导出清单 PDF/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitem", { name: /导出清单 CSV/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await expect(more).toHaveAttribute("aria-expanded", "false");
  for (const key of ["Tab", "Shift+Tab"]) {
    await more.focus();
    await page.keyboard.press(key);
    const neighbor = await page.evaluateHandle(() => document.activeElement);
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press(key);
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect.poll(() => neighbor.evaluate(el => el === document.activeElement)).toBe(true);
    await neighbor.dispose();
  }
}

async function verifySettings(page) {
  await page.getByRole("button", { name: "提醒设置" }).click();
  const edit = page.getByRole("button", { name: "编辑", exact: true });
  const input = page.getByRole("textbox", { name: "添加提醒天数" });
  for (const exit of ["Escape", "取消", "保存"]) {
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(input).toBeFocused();
    await input.fill("19");
    if (exit === "Escape") {
      await page.getByRole("button", { name: "取消", exact: true }).focus();
      await page.keyboard.press("Escape");
    } else {
      await page.getByRole("button", { name: exit, exact: true }).click();
    }
    await expect(edit).toBeFocused();
    await expect(page.getByText("19 天", { exact: true })).toHaveCount(exit === "保存" ? 1 : 0);
  }
  await page.getByRole("button", { name: "外观", exact: true }).click();
  for (const [groupName, first, last] of [["信息密度", "舒适", "紧凑"], ["深浅色", "跟随系统", "深色"]]) {
    const group = page.getByRole("radiogroup", { name: groupName });
    const firstOption = group.getByRole("radio", { name: first });
    const lastOption = group.getByRole("radio", { name: last });
    await firstOption.click();
    await page.keyboard.press("ArrowLeft");
    await expect(lastOption).toBeFocused();
    await expect(lastOption).toBeChecked();
    await expect(group.locator('[tabindex="0"]')).toHaveCount(1);
    await page.keyboard.press("ArrowRight");
    await expect(firstOption).toBeFocused();
    await expect(firstOption).toBeChecked();
  }
}

async function verifyChart(page) {
  await page.getByRole("button", { name: "股权结构", exact: true }).click();
  const canvas = page.locator(".chart-canvas");
  await expect(canvas).toBeVisible();
  const viewport = page.getByRole("application", { name: /股权结构图/ });
  const point = await viewport.evaluate(el => {
    const rect = el.getBoundingClientRect();
    for (let y = rect.bottom - 26; y > rect.top + 24; y -= 24) {
      for (let x = rect.right - 26; x > rect.left + 24; x -= 24) {
        const hit = document.elementFromPoint(x, y);
        if (el.contains(hit) && !hit.closest(".node, .chart-tools, .chart-legend")) return { x, y };
      }
    }
    throw new Error("股权图中找不到可拖动的空白");
  });
  const position = () => canvas.evaluate(el => {
    const r = el.getBoundingClientRect();
    const view = el.closest('[role="application"]').getBoundingClientRect();
    return { x: r.x - view.x, y: r.y - view.y, scale: r.width / el.offsetWidth };
  });
  async function expectMovement(from, dx, dy) {
    await expect.poll(async () => {
      const to = await position();
      return Math.max(Math.abs(to.x - from.x - dx), Math.abs(to.y - from.y - dy));
    }).toBeLessThan(1);
  }
  await page.mouse.move(point.x, point.y);
  await expect.poll(() => canvas.evaluate(el => getComputedStyle(el).willChange)).toBe("auto");
  const dragStart = await position();
  await page.mouse.down();
  await page.mouse.move(point.x - 24, point.y - 16);
  await expectMovement(dragStart, -24, -16);
  await page.mouse.up();
  await page.mouse.move(point.x, point.y);
  await expectMovement(dragStart, -24, -16);

  const cancelStart = await position();
  await page.mouse.down();
  await page.mouse.move(point.x - 12, point.y - 8);
  await expectMovement(cancelStart, -12, -8);
  await viewport.evaluate(el => {
    const owner = [el, ...el.querySelectorAll("*")].find(node => node.hasPointerCapture(1));
    if (!owner) throw new Error("画布未捕获拖动指针");
    owner.dispatchEvent(new PointerEvent("pointercancel", { pointerId: 1, bubbles: true }));
  });
  await page.mouse.move(point.x - 48, point.y - 32);
  await page.mouse.up();
  await expectMovement(cancelStart, -12, -8);
  await expect.poll(() => canvas.evaluate(el => getComputedStyle(el).willChange)).toBe("auto");

  for (const preference of ["no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion: preference });
    const start = await position();
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(64, 96);
    await expectMovement(start, -64, -96);
    await page.mouse.wheel(-44, -31);
    await expectMovement(start, -20, -65);
    await page.waitForTimeout(240);
    await expectMovement(start, -20, -65);
  }

  const beforeZoom = await position();
  await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, -48);
    await expect.poll(async () => (await position()).scale).toBeGreaterThan(beforeZoom.scale);
  } finally {
    await page.keyboard.up("Control");
  }
  const afterZoom = await position();
  const ratio = afterZoom.scale / beforeZoom.scale;
  const box = await viewport.boundingBox();
  assert.ok(box);
  assert.ok(Math.abs(beforeZoom.x * ratio + (point.x - box.x) * (1 - ratio) - afterZoom.x) < 2);
  assert.ok(Math.abs(beforeZoom.y * ratio + (point.y - box.y) * (1 - ratio) - afterZoom.y) < 2);
  await expect.poll(() => canvas.evaluate(el => getComputedStyle(el).willChange)).toBe("auto");

  await viewport.focus();
  await page.keyboard.press("ArrowUp");
  const root = viewport.locator('.node[aria-current="true"]');
  await expect(root).toHaveCount(1);
  await expect(page.getByRole("complementary", { name: "摘要" })).toBeVisible();
  await page.waitForTimeout(250);
  const atRoot = await position();
  const rootName = await root.getAttribute("aria-label");
  await page.keyboard.press("ArrowUp");
  await page.waitForTimeout(250);
  await expect(root).toHaveAttribute("aria-label", rootName);
  await expectMovement(atRoot, 0, 0);
}

async function verifyCompanySearchShortcut(page, modifier) {
  const registration = page.getByRole("textbox", { name: "注册名", exact: true });
  const search = page.getByRole("dialog", { name: "查找" });
  await page.keyboard.press(modifier + "+Shift+n");
  await registration.fill("验收草稿");
  await page.keyboard.press(modifier + "+f");
  await expect(registration).toBeFocused();
  await page.keyboard.press(modifier + "+k");
  const stay = page.getByRole("button", { name: "继续填写", exact: true });
  await expect(stay).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(registration).toBeFocused();
  await expect(registration).toHaveValue("验收草稿");
  await expect(search).toHaveCount(0);
  await page.keyboard.press(modifier + "+k");
  await stay.click();
  await expect(registration).toBeFocused();
  await expect(registration).toHaveValue("验收草稿");
  await page.keyboard.press(modifier + "+k");
  await page.getByRole("button", { name: "放弃草稿并搜索" }).click();
  await expect(search).toBeVisible();
  await expect(registration).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
  await page.keyboard.press(modifier + "+Shift+n");
  await expect(registration).toHaveValue("");
  await page.keyboard.press(modifier + "+k");
  await expect(search).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(search).toHaveCount(0);
}

const server = await preview({
  root: fileURLToPath(new URL("../", import.meta.url)),
  build: process.env.CHARTER_QA_DIST ? { outDir: process.env.CHARTER_QA_DIST } : undefined,
  preview: { host: "127.0.0.1", port: 0 },
});
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(8000);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?sample`);
  await verifyMenu(page);
  await verifySettings(page);
  await verifyChart(page);
  for (const modifier of ["Meta", "Control"]) await verifyCompanySearchShortcut(page, modifier);
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?tour`);
  const tutorial = page.getByRole("dialog", { name: "入门教程" });
  await expect(tutorial).toBeVisible();
  await tutorial.getByRole("button", { name: "开始", exact: true }).click();
  await page.keyboard.press("Meta+f");
  await page.keyboard.press("Meta+k");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("dialog", { name: "查找" })).toHaveCount(0);
  assert.ok(await tutorial.evaluate(el => el.contains(document.activeElement)));
  console.log("日历菜单、提醒天数、外观选择、股权图平移、公司草稿和教程快捷键通过");
} finally {
  await browser?.close();
  server.httpServer.close();
}
