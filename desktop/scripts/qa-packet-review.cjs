// CHARTER_TEST_APP=/path/to/Charter.app/Contents/MacOS/Charter node scripts/qa-packet-review.cjs
// macOS acceptance: real packaged UI, synthetic files, new isolated profile and data directory.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { _electron, expect } = require("playwright/test");
const { PDFDocument } = require("pdf-lib");
const JSZip = require("jszip");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "charter-packet-review-"));
const profile = path.join(root, "profile");
const data = path.join(root, "data");
const files = path.join(data, "files", "QA Review Limited");
fs.mkdirSync(files, { recursive: true });
const original = path.join(files, "revision.pdf");
const locked = path.join(files, "locked.pdf");
const seed = path.join(root, "seed.cjs");
const electron = require("electron");
const executable = process.env.CHARTER_TEST_APP || electron;
const { CHARTER_TEST_URL: devURL } = process.env;
const origin = devURL ? new URL(devURL).origin : "app://charter";
const url = devURL || "app://charter/index.html?film";
const watermark = "Confidential File A19 Audit 1/2";
const proof = { root, executable, results: [] };

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", timeout: 30000, ...options });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout;
}
function swift(code, ...args) { return run("/usr/bin/swift", ["-", ...args], { input: code }); }

async function revision(name) {
  const pdf = await PDFDocument.create();
  for (let n = 1; n <= 2; n++) pdf.addPage([550, 720]).drawText(name + " / " + n, { x: 30, y: 560, size: 34 });
  fs.writeFileSync(original, await pdf.save());
}
function seedProfile() {
  const prefs = JSON.stringify({ "charter.dataRoot": data, "charter.tourSeen": "1", "charter.update.auto": "0", "charter.calendarAutoSync": "0", "charter.remindersEnabled": "0" });
  fs.writeFileSync(seed, `
    const {app,BrowserWindow,protocol,session}=require("electron");
    protocol.registerSchemesAsPrivileged([{scheme:"app",privileges:{standard:true,secure:true}}]);
    app.whenReady().then(async()=>{
      if (${JSON.stringify(origin)}==="app://charter") protocol.handle("app",()=>new Response("<html>QA</html>",{headers:{"content-type":"text/html"}}));
      const w=new BrowserWindow({show:false});await w.loadURL(${JSON.stringify(origin + "/")});
      await w.webContents.executeJavaScript(${JSON.stringify(`Object.entries(${prefs}).forEach(([k,v])=>localStorage.setItem(k,v));`)});session.defaultSession.flushStorageData();app.quit();
    }).catch(e=>{console.error(e);app.exit(1);});
  `);
  run(electron, [seed, "--user-data-dir=" + profile]);
}

(async () => {
  console.log(root);
  await revision("Revision A");
  swift(`import PDFKit
import Foundation
let source=PDFDocument(url:URL(fileURLWithPath:CommandLine.arguments[1]))!
if !source.write(to:URL(fileURLWithPath:CommandLine.arguments[2]),withOptions:[.userPasswordOption:"review-only",.ownerPasswordOption:"review-owner"]) {exit(1)}`, original, locked);
  seedProfile();
  const args = executable === electron ? [path.resolve(__dirname, "..")] : [];
  const app = await _electron.launch({ executablePath: executable, args: [...args, "--user-data-dir=" + profile] });
  try {
    const page = await app.firstWindow();
    await page.goto(url);
    await page.locator(".side").waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem("charter.dataRoot")), data);
    const { company } = await page.evaluate(async () => {
      const s = window.__charter.store;
      const c = s.createCompany("QA Review Limited", "HK");
      const type = s.data.library.documentTypes.find(t => t.name === "公司注册证明书" && t.owner === "company");
      const other = s.data.library.documentTypes.find(t => t.category !== type.category && t.owner === "company");
      s.saveLibrary(l => { l.packets.push({ id: "qa-review", name: "审阅版", categories: [type.category], includeDirectorsPassports: false }); });
      s.commit(d => {
        for (const [filename, t] of [["revision.pdf", type], ["locked.pdf", other]]) {
          d.documents.push({ id: crypto.randomUUID(), typeID: t.id, owner: { kind: "company", id: c.id }, form: "扫描件", issueDate: s.today,
            filePath: "files/QA Review Limited/" + filename, originalFileName: filename, needsUpdate: false, addedOn: s.today, notes: "" });
        }
      });
      await s.flushWrites();
      return { company: c.id };
    });
    const B = name => page.getByRole("button", { name, exact: true });
    const T = name => page.getByRole("tab", { name, exact: true });
    const openPacket = async () => {
      await page.evaluate(id => window.__charter.router.openCompany(id), company);
      await B("准备文件包").click();
      await T("审阅版").click();
      await T("加水印").click();
      await B("下一步：水印").click();
    };
    const pageDigest = async () => {
      await page.waitForFunction(() => {
        const canvas = document.querySelector("canvas.wm-page");
        if (!canvas || canvas.width <= 300) return false;
        const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
        let dark = 0;
        for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3] && pixels[i] < 80 && ++dark >= 30) return true;
        return false;
      });
      return crypto.createHash("sha256").update(await page.locator("canvas.wm-page").evaluate(c => c.toDataURL())).digest("hex");
    };
    const custom = page.getByPlaceholder("自定义文字，回车添加");
    const marker = async () => {
      await custom.fill(watermark); await custom.press("Enter");
      await T("页脚一行").click();
    };

    await openPacket();
    const remove = page.locator(".wm-token-remove");
    while (await remove.count()) await remove.first().click();
    await expect(B("下一步：导出")).toBeDisabled();
    await expect(page.getByText("请至少添加一项水印文字或标签。")).toBeVisible();
    assert.equal(await page.evaluate(() => window.__charter.store.data.sends.length), 0);
    await marker();
    const a = await pageDigest();
    await B("下一页").click(); await expect(page.getByText("2 / 2", { exact: true })).toBeVisible();
    await B("上一页").click(); assert.equal(await pageDigest(), a);
    proof.results.push("空标签拦截、添加后可继续、两页翻阅");

    await B("下一步：导出").click();
    await revision("Revision B");
    await B("生成材料包").click();
    await expect(B("下一步：水印")).toBeVisible();
    await expect(page.getByText(/的原件已更新或移走，请重新核对/)).toBeVisible();
    assert.equal(await page.evaluate(() => window.__charter.store.data.sends.length), 0);
    assert.equal(fs.readdirSync(path.join(data, "packets")).filter(f => f.endsWith(".zip")).length, 0);
    await B("下一步：水印").click();
    const b = await pageDigest(); assert.notEqual(a, b);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await revision("Revision C");
    await openPacket();
    const c = await pageDigest(); assert.notEqual(b, c);
    if (!(await page.locator(".wm-token-main").allTextContents()).includes(watermark)) await marker();
    await B("下一步：导出").click(); await B("生成材料包").click();
    await expect(page.getByText("已生成材料包", { exact: true })).toBeVisible();
    await expect(page.getByText("1 份已加水印", { exact: true }).last()).toBeVisible();
    const zipName = fs.readdirSync(path.join(data, "packets")).find(f => f.endsWith(".zip"));
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(data, "packets", zipName)), { checkCRC32: true });
    for (const entry of Object.values(zip.files).filter(x => x.name.endsWith(".pdf"))) {
      const dest = path.join(root, path.basename(entry.name)); fs.writeFileSync(dest, await entry.async("nodebuffer"));
      const fields = swift(`import PDFKit
import Foundation
let doc=PDFDocument(url:URL(fileURLWithPath:CommandLine.arguments[1]))!
print(doc.findString(CommandLine.arguments[2], withOptions:[]).count)
print(doc.string ?? "")`, dest, watermark);
      assert(Number(fields.split("\n")[0]) >= 1, fields);
      if (path.basename(dest).startsWith("01")) assert(fields.includes("Revision C"), fields);
      assert(!fields.includes("Condential"));
    }
    proof.results.push("同一路径跨会话重新读；审阅中改版不生成 ZIP，复核后导出 C；目录和正文 Mac PDFKit 可精确查原水印");
    await B("完成").click();
    await page.locator(".side .nav-item").filter({ has: page.locator(".lbl", { hasText: "文件" }) }).click();
    await page.getByRole("textbox", { name: "搜索文件" }).fill("locked.pdf");
    await page.locator("tbody tr").filter({ hasText: "locked.pdf" }).first().click();
    await expect(page.getByText("这份 PDF 需要密码", { exact: true })).toBeVisible();
    await app.evaluate(({ shell }) => { shell.openPath = async p => { globalThis.__qaOriginal = p; return ""; }; });
    await page.getByRole("dialog").getByRole("button", { name: "打开原件", exact: true }).click();
    await expect.poll(() => app.evaluate(() => globalThis.__qaOriginal)).toBe(locked);
    proof.results.push("加密 PDF 提供密码说明，打开原件向系统传递实际归档路径");
    console.log(JSON.stringify(proof, null, 2));
  } finally { await app.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
