const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const JSZip = require("jszip");
const { PDFDocument, StandardFonts } = require("pdf-lib");
const { _electron, expect } = require("playwright/test");

const desktop = path.resolve(__dirname, "..");
const root = fs.mkdtempSync(path.join(os.tmpdir(), "charter-office-qa-"));
const profile = path.join(root, "profile");
const data = path.join(root, "data");
const sources = path.join(root, "sources");
const screenshots = path.join(root, "screenshots");
fs.mkdirSync(sources, { recursive: true });
fs.mkdirSync(screenshots, { recursive: true });

const names = ["Board-Consent-A.pdf", "Board-Consent-B.docx", "Register-C.xlsx"];
const source = Object.fromEntries(names.map((name) => [name, path.join(sources, name)]));
const unsupportedName = "Legacy-Register-D.txt";
const unsupportedSource = path.join(sources, unsupportedName);

async function makeOfficeFixtures() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  page.drawText("QA Archive Company - Board Consent", { x: 48, y: 790, size: 16, font: await pdf.embedFont(StandardFonts.Helvetica) });
  fs.writeFileSync(source[names[0]], await pdf.save());

  const docx = new JSZip();
  docx.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  docx.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  docx.file("word/document.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>QA Archive Company 公司注册证明书</w:t></w:r></w:p><w:sectPr/></w:body></w:document>');
  fs.writeFileSync(source[names[1]], await docx.generateAsync({ type: "nodebuffer" }));

  const xlsx = new JSZip();
  xlsx.file("[Content_Types].xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  xlsx.file("_rels/.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>');
  xlsx.file("xl/workbook.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Register" sheetId="1" r:id="rId1"/></sheets></workbook>');
  xlsx.file("xl/_rels/workbook.xml.rels", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>');
  xlsx.file("xl/worksheets/sheet1.xml", '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>QA Archive Company 董事名册</t></is></c></row></sheetData></worksheet>');
  fs.writeFileSync(source[names[2]], await xlsx.generateAsync({ type: "nodebuffer" }));
  fs.writeFileSync(unsupportedSource, "QA unsupported text fixture remains in its original location.\n");
}

function seedProfile() {
  const seedScript = path.join(root, "seed-profile.cjs");
  fs.writeFileSync(seedScript, `
    const { app, BrowserWindow, protocol } = require("electron");
    protocol.registerSchemesAsPrivileged([{ scheme: "app", privileges: { standard: true, secure: true } }]);
    app.whenReady().then(async () => {
      protocol.handle("app", () => new Response("<!doctype html><title>seed</title>0"));
      const win = new BrowserWindow({ show: false });
      await win.loadURL("app://charter/seed");
      await win.webContents.executeJavaScript(${JSON.stringify(`
        localStorage.setItem("charter.dataRoot", ${JSON.stringify(data)});
        localStorage.setItem("charter.tourSeen", "1");
        localStorage.setItem("charter.update.auto", "0");
        localStorage.setItem("charter.calendarAutoSync", "0");
        localStorage.setItem("charter.remindersEnabled", "0");
      `)});
      await app.quit();
    });
  `);
  const seedElectron = path.join(desktop, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
  const seeded = spawnSync(seedElectron, [seedScript, `--user-data-dir=${profile}`], { encoding: "utf8", timeout: 20_000 });
  assert.equal(seeded.status, 0, seeded.stderr || seeded.stdout);
}

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
const sourceHashes = () => Object.fromEntries(names.map((name) => [name, sha256(source[name])]));

async function setSelected(row, selected) {
  const box = row.getByRole("checkbox");
  if ((await box.getAttribute("aria-checked")) !== String(selected)) await box.click();
}

(async () => {
  await makeOfficeFixtures();
  seedProfile();
  const appOverride = process.env.CHARTER_TEST_APP;
  const executablePath = appOverride || path.join(desktop, "node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
  const args = appOverride ? [`--user-data-dir=${profile}`] : [desktop, `--user-data-dir=${profile}`];
  const app = await _electron.launch({ executablePath, args });
  const proof = { root, app: appOverride || "development build", sourceHashes: sourceHashes() };
  try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(15_000);
    await page.goto("app://charter/index.html?film");
    await page.locator(".side").waitFor();
    await page.evaluate(() => {
      window.__qaInboxProgress = [];
      let previous = "";
      const capture = () => {
        const card = document.querySelector("[data-inbox-progress]");
        if (!card) return;
        const value = {
          phase: card.getAttribute("data-inbox-progress"),
          currentIndex: Number(card.getAttribute("data-current-index")),
          total: Number(card.getAttribute("data-total")),
          completed: Number(card.getAttribute("data-completed")),
          currentFile: card.querySelector("[data-current-file]")?.textContent?.trim() ?? "",
          queuedFiles: [...card.querySelectorAll("[data-queued-file]")].map((node) => node.textContent?.trim() ?? ""),
          text: card.textContent?.replace(/\s+/g, " ").trim() ?? "",
        };
        const serialized = JSON.stringify(value);
        if (serialized !== previous) { previous = serialized; window.__qaInboxProgress.push(value); }
      };
      new MutationObserver(capture).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
      capture();
    });
    await page.evaluate(async ({ paths, unsupported }) => {
      const { store, router } = window.__charter;
      store.createCompany("QA Archive Company", "HK");
      await store.flushWrites();
      router.startImport(paths, null);
      router.startImport([unsupported], null);
    }, { paths: names.map((name) => source[name]), unsupported: unsupportedSource });
    await expect.poll(() => page.evaluate(() => ({
      count: window.__charter.store.data.inbox.length,
      busy: window.__charter.router.inboxImporting,
      queued: window.__charter.router.inboxPaths.length,
    })), { timeout: 30_000 }).toEqual({ count: 3, busy: false, queued: 0 });

    const progress = await page.evaluate(() => window.__qaInboxProgress);
    const recognizing = progress.filter((event) => event.phase === "recognizing");
    assert.ok(recognizing.length >= names.length, `expected recognizing events, got ${JSON.stringify(progress)}`);
    assert.deepEqual([...new Set(recognizing.map((event) => event.currentFile))], names);
    assert.equal(recognizing[0].currentIndex, 1);
    assert.equal(recognizing[0].total, names.length);
    assert.equal(recognizing[0].completed, 0);
    assert.ok(recognizing.some((event) => event.completed === 1 && event.currentIndex === 2));
    assert.ok(recognizing.some((event) => event.completed === 2 && event.currentIndex === 3));
    assert.ok(progress.some((event) => event.text.includes("下一批还有 1 项")), "queued follow-up batch was visible");
    const importResult = page.getByRole("region", { name: "导入结果" });
    await expect(importResult.getByText(unsupportedName, { exact: true })).toBeVisible();
    await expect(importResult.getByText("格式不支持", { exact: true })).toBeVisible();
    proof.intake = { progress, unsupported: unsupportedName };

    // The behavioral assertions above use real PDF/DOCX/XLSX imports. This controlled
    // presentation fixture holds the already-proven 1/3 state long enough to capture
    // light/dark/narrow layout evidence without slowing production recognition code.
    await page.evaluate((files) => {
      const { router } = window.__charter;
      router.inboxImportProgress = { phase: "recognizing", files, total: files.length, completed: 0, currentIndex: 0 };
      router.emit();
    }, names);
    const progressCard = page.locator('[data-inbox-progress="recognizing"]');
    await expect(progressCard).toBeVisible();
    await expect(progressCard.locator("[data-current-file]")).toHaveText(names[0]);
    await expect(progressCard.locator("[data-queued-file]")).toHaveCount(2);
    await page.screenshot({ path: path.join(screenshots, "intake-progress-light.png") });
    await page.setViewportSize({ width: 700, height: 720 });
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    const narrowProgress = await progressCard.boundingBox();
    assert.ok(narrowProgress && narrowProgress.x >= 0 && narrowProgress.x + narrowProgress.width <= 700,
      `dark narrow progress overflowed: ${JSON.stringify(narrowProgress)}`);
    await page.screenshot({ path: path.join(screenshots, "intake-progress-dark-narrow.png") });
    proof.darkNarrow = { progress: narrowProgress };
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => {
      document.documentElement.dataset.theme = "light";
      const { router } = window.__charter;
      router.inboxImportProgress = null;
      router.emit();
    });

    const state = () => page.evaluate(() => {
      const { store } = window.__charter;
      return {
        inbox: store.data.inbox.map((item) => ({ id: item.id, name: item.fileName, path: item.path, source: item.sourcePath, sha256: item.sha256 })),
        documents: store.data.documents.map((doc) => ({ id: doc.id, name: doc.originalFileName, path: doc.filePath, source: doc.sourcePath, sha256: doc.sha256 })),
      };
    });
    const initial = await state();
    assert.deepEqual(initial.inbox.map((item) => item.name).sort(), [...names].sort());
    for (const item of initial.inbox) {
      assert.equal(item.source, source[item.name]);
      assert.equal(item.sha256, proof.sourceHashes[item.name]);
    }

    const rows = Object.fromEntries(names.map((name) => [name, page.locator("tbody tr").filter({ hasText: name })]));
    for (const name of names) await setSelected(rows[name], true);
    const open = page.getByRole("button", { name: /用导入向导打开所选/ });
    await expect(open).toHaveText(/（3）/);
    await open.click();
    const firstDialog = page.getByRole("dialog");
    await firstDialog.waitFor();
    await expect.poll(() => firstDialog.getByText(/识别完成|都确认好了/).count(), { timeout: 30_000 }).toBeGreaterThan(0);
    for (const name of names) await expect(firstDialog.getByText(name, { exact: true })).toBeVisible();
    proof.mixed = { label: await open.textContent(), visible: names };
    await page.keyboard.press("Escape");
    await expect(firstDialog).toHaveCount(0);
    assert.deepEqual((await state()).inbox.map((item) => item.name).sort(), [...names].sort());

    assert.equal(await page.evaluate(() => window.__charter.store.pendingImport?.rows.length), 3);
    await page.evaluate(() => window.__charter.router.open({ kind: "resumeImport" }));
    const resumedDialog = page.getByRole("dialog");
    await resumedDialog.waitFor();
    for (const name of names) await expect(resumedDialog.getByText(name, { exact: true })).toBeVisible();
    for (const name of names) await expect(resumedDialog.getByText(`来自待整理 · 原位置：${source[name]}`, { exact: true })).toBeVisible();
    proof.resumed = { visible: names, sourceLabels: names.map((name) => source[name]) };
    await page.keyboard.press("Escape");
    await expect(resumedDialog).toHaveCount(0);

    await page.evaluate(() => window.__charter.store.savePendingImport(null));
    for (const name of names) await setSelected(rows[name], name === names[1]);
    await page.getByRole("button", { name: /用导入向导打开所选/ }).click();
    const dialog = page.getByRole("dialog");
    await dialog.waitFor();
    await expect.poll(() => dialog.getByText(/识别完成|都确认好了/).count(), { timeout: 30_000 }).toBeGreaterThan(0);
    const importRow = dialog.getByRole("table", { name: "导入文件核对" }).getByRole("row").filter({ hasText: names[1] });
    await expect(importRow).toBeVisible();
    const selects = importRow.locator("button.select");
    await selects.nth(0).click();
    await page.getByRole("option", { name: /公司注册证明/ }).first().click();
    await selects.nth(1).click();
    await page.getByRole("option", { name: "QA Archive Company", exact: true }).click();
    const confirm = importRow.getByRole("button", { name: "确认无误", exact: true });
    if (await confirm.count()) await confirm.click();
    await dialog.getByRole("button", { name: "归档全部", exact: true }).click();
    await expect.poll(() => dialog.getByText(/已归档到|归档完成/).count(), { timeout: 20_000 }).toBeGreaterThan(0);
    const resultView = dialog.locator("[data-import-done]");
    await expect(resultView).toBeVisible();
    const mark = resultView.locator("[data-archive-success-mark]");
    await expect(mark).toBeVisible();
    const motion = await mark.evaluate((node) => node.getAnimations({ subtree: true }).map((animation) => {
      const timing = animation.effect?.getComputedTiming();
      return { playState: animation.playState, endTime: Number(timing?.endTime ?? 0) };
    }));
    assert.ok(motion.length >= 7, `expected archive motion layers, got ${JSON.stringify(motion)}`);
    assert.ok(motion.every((animation) => Math.abs(animation.endTime - 1320) < 2), JSON.stringify(motion));
    await page.screenshot({ path: path.join(screenshots, "archive-result-motion.png") });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect.poll(() => mark.evaluate((node) => node.getAnimations({ subtree: true }).length)).toBe(0);
    const restingParts = await mark.evaluate((node) => Object.fromEntries([...node.querySelectorAll("[data-part]")].map((part) => [
      part.getAttribute("data-part"), { opacity: getComputedStyle(part).opacity, transform: getComputedStyle(part).transform },
    ])));
    assert.equal(restingParts.seal.opacity, "1");
    assert.equal(restingParts.check.opacity, "1");
    for (const part of ["paper", "tray", "spark-top", "spark-left", "spark-dot"]) assert.equal(restingParts[part].opacity, "0");
    await page.screenshot({ path: path.join(screenshots, "archive-result-reduced-motion.png") });
    await page.setViewportSize({ width: 700, height: 720 });
    await page.evaluate(() => { document.documentElement.dataset.theme = "dark"; });
    const narrowArchive = await resultView.boundingBox();
    assert.ok(narrowArchive && narrowArchive.x >= 0 && narrowArchive.x + narrowArchive.width <= 700,
      `dark narrow archive result overflowed: ${JSON.stringify(narrowArchive)}`);
    await page.screenshot({ path: path.join(screenshots, "archive-result-dark-narrow.png") });
    proof.darkNarrow.archive = narrowArchive;
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => { document.documentElement.dataset.theme = "light"; });

    const readiness = await resultView.locator("[data-readiness-company]").evaluateAll((companies) => companies.map((company) => ({
      company: company.textContent?.replace(/\s+/g, " ").trim(),
      purposes: [...company.querySelectorAll("[data-readiness-purpose]")].map((row) => ({
        id: row.getAttribute("data-readiness-purpose"),
        count: Number(row.querySelector("[data-readiness-missing-count]")?.getAttribute("data-readiness-missing-count")),
        list: Number(row.querySelector("[data-readiness-missing-count]")?.getAttribute("data-readiness-missing-count")) === 0
          ? []
          : row.querySelector("[data-readiness-missing-list]")?.textContent?.split("、").map((x) => x.trim()).filter(Boolean) ?? [],
      })),
    })));
    assert.equal(readiness.length, 1);
    assert.ok(readiness[0].company.includes("QA Archive Company"));
    assert.ok(readiness[0].purposes.length > 0);
    for (const purpose of readiness[0].purposes) assert.equal(purpose.count, purpose.list.length,
      `readiness count mismatch: ${JSON.stringify(purpose)}`);
    proof.resultUI = { motion, restingParts, readiness };
    const archived = await state();
    assert.deepEqual(archived.inbox.map((item) => item.name).sort(), [names[0], names[2]].sort());
    const document = archived.documents.find((doc) => doc.name === names[1]);
    assert(document);
    assert.equal(document.source, source[names[1]]);
    assert.equal(document.sha256, proof.sourceHashes[names[1]]);
    assert.equal(sha256(path.join(data, document.path)), proof.sourceHashes[names[1]]);
    assert.deepEqual(sourceHashes(), proof.sourceHashes);
    proof.archived = { inbox: archived.inbox.map((item) => item.name), document };

    await page.setViewportSize({ width: 700, height: 480 });
    const undo = dialog.getByRole("button", { name: "撤销本次归档", exact: true });
    const beforeScroll = await undo.boundingBox();
    const scrollEvidence = await resultView.locator(".archive-result-content").evaluate((scroll) => {
      const before = { top: scroll.scrollTop, height: scroll.clientHeight, content: scroll.scrollHeight };
      scroll.scrollTop = scroll.scrollHeight;
      return { before, after: scroll.scrollTop };
    });
    assert.ok(scrollEvidence.before.content > scrollEvidence.before.height && scrollEvidence.after > 0,
      `archive result did not exercise overflow scrolling: ${JSON.stringify(scrollEvidence)}`);
    const afterScroll = await undo.boundingBox();
    assert.ok(beforeScroll && afterScroll && Math.abs(beforeScroll.y - afterScroll.y) < 3,
      `undo action moved with content: ${JSON.stringify({ beforeScroll, afterScroll })}`);
    await undo.click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => window.__charter.store.data.inbox.length)).toBe(3);
    const restored = await state();
    assert.deepEqual(restored.inbox.map((item) => item.name).sort(), [...names].sort());
    assert.equal(restored.documents.some((doc) => doc.name === names[1]), false);
    for (const item of restored.inbox) {
      assert.equal(item.source, source[item.name]);
      assert.equal(item.sha256, proof.sourceHashes[item.name]);
      assert.equal(sha256(path.join(data, item.path)), proof.sourceHashes[item.name]);
    }
    assert.deepEqual(sourceHashes(), proof.sourceHashes);
    proof.restored = { inbox: restored.inbox.map((item) => item.name), documents: restored.documents.map((doc) => doc.name) };
    proof.screenshots = fs.readdirSync(screenshots).sort();
    fs.writeFileSync(path.join(root, "proof.json"), JSON.stringify(proof, null, 2));
    console.log(`PASS ${path.join(root, "proof.json")}`);
  } finally {
    await app.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
