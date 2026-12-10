const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { _electron } = require("playwright");
const JSZip = require("jszip");

const [binary, sample, inputRoot, outFile] = process.argv.slice(2);
assert.ok(binary && sample && inputRoot && outFile,
  "usage: node qa-import-feedback.cjs <Charter binary> <sample> <input-root> <out.json>");

const seedElectron = path.join(__dirname, "../node_modules/electron/dist/Electron.app/Contents/MacOS/Electron");
const seedScript = "/private/tmp/charter559-a1-files/profile.cjs";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const list = (folder) => fs.readdirSync(path.join(inputRoot, folder)).sort().map((name) => path.join(inputRoot, folder, name));
const runID = path.basename(outFile, ".json");
const isDevElectron = path.basename(binary) === "Electron";
const launchArgs = (profile) => [
  ...(isDevElectron ? [path.resolve(__dirname, "..")] : []),
  `--user-data-dir=${profile}`,
];

async function makeUniqueDocx() {
  const template = list("docx")[0];
  const folder = path.join(inputRoot, "docx-unique");
  const files = [];
  fs.mkdirSync(folder, { recursive: true });
  for (let i = 1; i <= 6; i += 1) {
    const kind = ["body", "table", "empty"][(i - 1) % 3];
    const token = `QA_DOCX_${kind.toUpperCase()}_${i}`;
    const content = kind === "body"
      ? `<w:p><w:r><w:t>${token} Powerfantasy HK Limited 公司注册证明书 2026年11月20日</w:t></w:r></w:p>`
      : kind === "table"
        ? `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>${token}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Sparkhaven HK Limited 董事会决议 2026年11月20日</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`
        : `<w:p><w:r><w:t></w:t></w:r></w:p>`;
    const zip = await JSZip.loadAsync(fs.readFileSync(template));
    zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
      <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
      ${content}
      <w:sectPr/></w:body></w:document>`);
    const file = path.join(folder, `qa-neutral-${String(i).padStart(2, "0")}.docx`);
    fs.writeFileSync(file,
      await zip.generateAsync({ type: "nodebuffer" }));
    files.push(file);
  }
  return files;
}

function makeEdgeInputs(docx) {
  const first = path.join(inputRoot, "same-a", "qa-same-name.docx");
  const second = path.join(inputRoot, "same-b", "qa-same-name.docx");
  const unsupported = path.join(inputRoot, "qa-unsupported.txt");
  fs.mkdirSync(path.dirname(first), { recursive: true });
  fs.mkdirSync(path.dirname(second), { recursive: true });
  fs.copyFileSync(docx[0], first);
  fs.copyFileSync(docx[1], second);
  fs.writeFileSync(unsupported, "QA unsupported input must be reported instead of silently ignored.\n");
  return [first, second, unsupported];
}

function seed(profile, dataRoot) {
  const result = spawnSync(seedElectron, [seedScript, `--user-data-dir=${profile}`], {
    env: { ...process.env, CHARTER_QA_SAMPLE: dataRoot }, encoding: "utf8", timeout: 20_000,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
}

async function snapshot(page, start, label) {
  const state = await page.evaluate(() => ({
    pane: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim() ?? "",
    status: [...document.querySelectorAll('[role="status"]')].map((x) => x.textContent?.trim()).filter(Boolean),
    busy: [...document.querySelectorAll('.busy-chip')].map((x) => x.textContent?.trim()).filter(Boolean),
    importStatus: document.querySelector('[data-inbox-import-status="active"]')?.textContent?.trim() ?? "",
    rows: document.querySelectorAll('tbody tr').length,
    empty: document.body.innerText.includes("待整理是空的"),
  }));
  return { label, at: Math.round(performance.now() - start), ...state };
}

async function drop(page, paths) {
  const box = await page.locator('[data-drop]').first().boundingBox();
  assert.ok(box, "Files drop target is visible");
  const x = box.x + Math.min(80, box.width / 2), y = box.y + Math.min(80, box.height / 2);
  const cdp = await page.context().newCDPSession(page);
  const data = { items: [], files: paths, dragOperationsMask: 1 };
  await cdp.send("Input.dispatchDragEvent", { type: "dragEnter", x, y, data });
  await cdp.send("Input.dispatchDragEvent", { type: "dragOver", x, y, data });
  await cdp.send("Input.dispatchDragEvent", { type: "drop", x, y, data });
  await cdp.detach();
}

async function run(name, batches) {
  const profile = path.join(path.dirname(outFile), `profile-${runID}-${name}`);
  const dataRoot = path.join(path.dirname(outFile), `${runID}-${name}-sample`);
  assert.equal(fs.existsSync(dataRoot), false, `isolated data root already exists: ${dataRoot}`);
  fs.cpSync(sample, dataRoot, { recursive: true });
  seed(profile, dataRoot);
  const app = await _electron.launch({ executablePath: binary, args: launchArgs(profile), timeout: 45_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.locator('.side .nav-item').filter({ has: page.locator('.lbl', { hasText: '文件' }) }).click();
    await page.locator('.files-toolbar').waitFor();
    const start = performance.now();
    const events = [await snapshot(page, start, "before")];
    for (const batch of batches) {
      await drop(page, batch.paths);
      events.push(await snapshot(page, start, `${batch.name}+0`));
      for (const wait of [50, 200, 800, 2_000]) {
        await sleep(wait - (events.at(-1).at - events.find((x) => x.label === `${batch.name}+0`).at));
        events.push(await snapshot(page, start, `${batch.name}+${wait}`));
      }
      if (batch.waitForRows) {
        try { await page.waitForFunction((n) => document.querySelectorAll('tbody tr').length >= n, batch.waitForRows, { timeout: 15_000 }); }
        catch { /* captured below */ }
        events.push(await snapshot(page, start, `${batch.name}+settled`));
      }
    }
    const inboxFile = path.join(dataRoot, "data", "inbox.json");
    const inbox = fs.existsSync(inboxFile) ? JSON.parse(fs.readFileSync(inboxFile, "utf8")) : [];
    return { name, dataRoot, batches: batches.map((x) => ({ name: x.name, count: x.paths.length })), events, inbox, errors };
  } finally { await app.close(); }
}

async function runOverlap(pdf, docx) {
  const name = "overlap-route-switch";
  const profile = path.join(path.dirname(outFile), `profile-${runID}-${name}`);
  const dataRoot = path.join(path.dirname(outFile), `${runID}-${name}-sample`);
  assert.equal(fs.existsSync(dataRoot), false, `isolated data root already exists: ${dataRoot}`);
  fs.cpSync(sample, dataRoot, { recursive: true });
  seed(profile, dataRoot);
  const app = await _electron.launch({ executablePath: binary, args: launchArgs(profile), timeout: 45_000 });
  const page = await app.firstWindow();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    const filesTab = () => page.getByRole("tab", { name: /^文件/ }).first();
    await page.locator('.side .nav-item').filter({ has: page.locator('.lbl', { hasText: '文件' }) }).click();
    await page.locator('.files-toolbar').waitFor();
    const start = performance.now();
    const events = [await snapshot(page, start, "before")];
    await drop(page, pdf);
    events.push(await snapshot(page, start, "pdf+0"));
    await sleep(60);
    await drop(page, docx.slice(0, 3));
    events.push(await snapshot(page, start, "docx-inbox+60"));
    await sleep(60);
    await filesTab().click();
    await page.locator('.files-toolbar').waitFor();
    await drop(page, docx.slice(3, 6));
    events.push(await snapshot(page, start, "docx-files+120"));
    for (const wait of [250, 800, 2_000, 5_000]) {
      await sleep(wait - (events.at(-1).at - events.find((x) => x.label === "docx-files+120").at));
      events.push(await snapshot(page, start, `after-last+${wait}`));
    }
    try { await page.waitForFunction(() => document.querySelectorAll("tbody tr").length >= 9, null, { timeout: 20_000 }); }
    catch { /* preserve the failed result */ }
    events.push(await snapshot(page, start, "settled"));
    const inboxFile = path.join(dataRoot, "data", "inbox.json");
    const inbox = fs.existsSync(inboxFile) ? JSON.parse(fs.readFileSync(inboxFile, "utf8")) : [];
    return { name, dataRoot, expected: 9, events, inbox, errors };
  } finally { await app.close(); }
}

(async () => {
  const docx = await makeUniqueDocx(), pdf = list("pdf");
  const edge = makeEdgeInputs(docx);
  assert.equal(docx.length, 6); assert.equal(pdf.length, 3);
  const report = {
    input: { docx, pdf },
    note: "CDP Input.dispatchDragEvent with data.files drives Electron's real DOM drop listener and preload webUtils.getPathForFile path extraction.",
    runs: [
      await run("docx-repeat", [
        { name: "docx-1", paths: docx.slice(0, 3) },
        { name: "docx-2", paths: docx.slice(3, 6) },
      ]),
      await run("pdf-repeat", [
        { name: "pdf-1", paths: pdf, waitForRows: 3 },
        { name: "pdf-2", paths: pdf },
      ]),
      await runOverlap(pdf, docx),
      await run("same-name-unsupported", [
        { name: "edge", paths: edge, waitForRows: 2 },
      ]),
    ],
  };
  fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report.runs.map((r) => ({ name: r.name, events: r.events, errors: r.errors })), null, 2));
})().catch((error) => { console.error(error); process.exitCode = 1; });
