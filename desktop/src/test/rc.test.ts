import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";
import { crc32, diffBackup, exportBackup, readBackup, restoreBackup } from "../services/backup";
import { isDue, readAutoPrefs, runAutoBackup, writeAutoPrefs } from "../services/autoBackup";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
async function fresh() { const p = new MemoryPlatform(templates); setPlatform(p); const s = new Store("/Charter"); await s.load(); await installSampleData(s); return { p, s }; }

describe("5.6 RC backup", () => {
  it("crc32 matches the reference value", () => { expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926); });

  it("diff lists companies only in the backup / only now", async () => {
    const { s } = await fresh();
    await exportBackup(s, "/out/b.zip");
    const gone = s.data.companies[0].name;
    s.commit((d) => { d.companies.shift(); d.companies[0].name = "新名字"; });
    const diff = await diffBackup(s, await readBackup("/out/b.zip"));
    expect(diff.backupOnly).toEqual([gone]);
    expect(diff.currentOnly).toEqual([]);
    expect(diff.changed).toBeGreaterThan(0);
  });

  it("a damaged archive file is listed and skipped; damaged records refuse", async () => {
    const { p, s } = await fresh();
    await exportBackup(s, "/out/b.zip");
    const zip = await JSZip.loadAsync(await p.readBytes("/out/b.zip"));
    const target = zip.file(/^files\//)[0].name;
    const raw = await zip.generateAsync({ type: "uint8array", compression: "STORE" });
    // 找到这个文件内容在归档里的位置，改一个字节（不改 CRC）
    const content = await zip.file(target)!.async("uint8array");
    const at = (() => { outer: for (let i = 0; i < raw.length - content.length; i++) { for (let j = 0; j < 16; j++) if (raw[i + j] !== content[j]) continue outer; return i; } return -1; })();
    expect(at).toBeGreaterThan(0);
    raw[at + 8] ^= 0xff;
    await p.writeBytes("/out/bad.zip", raw);
    const opened = await readBackup("/out/bad.zip");
    expect(opened.damaged).toEqual([target]);
    await restoreBackup(s, opened);
    expect(s.data.companies.length).toBeGreaterThan(0);
  });

  it("auto backup runs when due and keeps the newest N", async () => {
    const { p, s } = await fresh();
    expect(isDue(readAutoPrefs())).toBe(false);
    writeAutoPrefs({ freq: "daily", dir: "/auto", keep: 2, encrypted: false });
    expect(isDue(readAutoPrefs())).toBe(true);
    for (const n of ["Charter 自动备份 20200101-0000.zip", "Charter 自动备份 20200102-0000.zip"]) await p.writeText(`/auto/${n}`, "x");
    expect(await runAutoBackup(s)).toMatch(/^\/auto\/Charter 自动备份 /);
    const left = (await p.listDir("/auto")).map((e) => e.name).sort();
    expect(left.length).toBe(2);
    expect(left).not.toContain("Charter 自动备份 20200101-0000.zip");
    expect(isDue(readAutoPrefs())).toBe(false);
    expect(await runAutoBackup(s)).toBeNull();
  });
});

import { packetItems, packetSkipped, packetExtraItem, packetItemID } from "../services/packets";
describe("rc.6 packet template as a starting point", () => {
  it("skips categories the company's jurisdiction doesn't have, and extras get their own ids", async () => {
    const { s } = await fresh();
    const c = s.data.companies.find((x) => x.jurisdiction === "HK")!;
    const t = { id: "t", name: "测试", categories: ["注册证书", "年度申报回执"], includeDirectorsPassports: false };
    expect(packetSkipped(t, c, s)).toEqual([{ category: "年度申报回执", reason: `${s.jurisdictionName("HK")}公司不需要` }]);
    expect(packetItems(t, c, s).map((i) => i.category)).toEqual(["注册证书"]);
    const doc = s.ownedDocuments({ kind: "company", id: c.id } as never)[0];
    if (doc) { const x = packetExtraItem(doc, c, s, "附加"); expect(packetItemID(x)).toBe(`extra:${doc.id}`); expect(x.included).toBe(true); }
  });
});

import { indirectPortfolio } from "../domain/engine";
describe("rc.8 P1-4 间接持有不重复计算直接持股", () => {
  const P = { kind: "person", id: "p" } as never, A = { kind: "company", id: "A" } as never;
  const cos = [{ id: "A", name: "A" }, { id: "B", name: "B" }] as never;
  const h = (id: string, holder: unknown, companyID: string, percent: number) => ({ id, holder, companyID, percent, shares: "", shareClass: "", isNominee: false, verified: false }) as never;
  it("单层直接持股：没有间接持有", () => { expect(indirectPortfolio(P, cos, [h("1", P, "A", 100)], "2026-12-10")).toEqual([]); });
  it("两层：个人 60% A，A 50% B → B 间接 30%，A 不出现", () => {
    const r = indirectPortfolio(P, cos, [h("1", P, "A", 60), h("2", A, "B", 50)], "2026-12-10");
    expect(r.map((x) => [x.company.id, Math.round(x.indirect * 100) / 100])).toEqual([["B", 30]]);
  });
});

describe("rc.8 P1-1 成立日与关系起始日分开", () => {
  it("未提供起始日 = 未知；“自成立起”= 成立日；历史分“成立”和“在 Charter 中建立”", async () => {
    const { s } = await fresh();
    const base = { jurisdiction: "HK", percent: 100, holder: { kind: "newPerson", name: "张三" } as never, extraHolders: [], directors: ["张三"], roles: {}, incorporationDate: "2026-10-01" };
    const a = s.createCompanyFull({ ...base, name: "Unknown Ltd" });
    expect(s.data.appointments.filter((x) => x.companyID === a.id).map((x) => x.from)).toEqual([undefined]);
    expect(s.data.holdings.filter((x) => x.companyID === a.id).map((x) => x.from)).toEqual([undefined]);
    const hist = s.data.changes.filter((x) => x.companyID === a.id).map((x) => [x.summary, x.effectiveOn]);
    expect(hist).toContainEqual(["在 Charter 中建立", s.today]); expect(hist).toContainEqual(["公司成立", "2026-10-01"]);
    const b = s.createCompanyFull({ ...base, name: "Since Inc Ltd", directors: ["李四"], holder: { kind: "newPerson", name: "李四" } as never, directorsFrom: "2026-10-01", holdersFrom: "2026-11-15" });
    expect(s.data.appointments.find((x) => x.companyID === b.id)?.from).toBe("2026-10-01");
    expect(s.data.holdings.find((x) => x.companyID === b.id)?.from).toBe("2026-11-15");
  });
});

describe("rc.10 P1-6 恢复预览按真实主键比对", () => {
  it("备份后新增一家公司 + 改一家共有公司名称 → 仅在当前 1 家、内容不同 1 条", async () => {
    const { s } = await fresh();
    await exportBackup(s, "/out/q.zip");
    s.createCompanyFull({ name: "Only Now Ltd", jurisdiction: "HK", percent: 100, holder: null, extraHolders: [], directors: [], roles: {} });
    s.commit((d) => { d.companies[0].name = d.companies[0].name + "（改名）"; });
    const diff = await diffBackup(s, await readBackup("/out/q.zip"));
    expect(diff.currentOnly).toEqual(["Only Now Ltd"]);
    expect(diff.backupOnly).toEqual([]);
    expect(diff.changed).toBe(1);
  });
});

import { imageToPDF } from "../services/watermark";
describe("rc.10 P1-5 图片转 PDF", () => {
  it("PNG → 一页 PDF，不写创建软件信息", async () => {
    const png = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
    const pdf = await imageToPDF(png, "png");
    const { PDFDocument } = await import("pdf-lib");
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    expect(doc.getPageCount()).toBe(1);
    expect(doc.getProducer() ?? "").toBe(""); expect(doc.getCreator() ?? "").toBe("");
  });
});

import { resolveTarget, typeForJurisdiction } from "../state/lifecycle";
describe("rc.10 P1-1 文件类型跟随公司法域", () => {
  it("BVI 注册证书归到香港公司 → 香港“公司注册证明书”；用户亲手选的类型不改", async () => {
    const { s } = await fresh();
    const hk = s.createCompanyFull({ name: "HK Co Ltd", jurisdiction: "HK", percent: 100, holder: null, extraHolders: [], directors: [], roles: {} });
    expect(typeForJurisdiction(s, "vg.coi", "HK")).toEqual({ typeID: "hk.coi", changed: true });
    expect(typeForJurisdiction(s, "hk.coi", "HK")).toEqual({ typeID: "hk.coi", changed: false });
    const item = { id: "i", path: "inbox/x.pdf", fileName: "x.pdf", sourcePath: "/x.pdf", size: 1, addedOn: s.today, confidence: 0.8, reasons: [], category: "company", typeID: "vg.coi", chosen: { owner: { kind: "company", id: hk.id } } } as never;
    expect(resolveTarget(s, item).req?.typeID).toBe("hk.coi");
    const manual = { ...(item as object), chosen: { owner: { kind: "company", id: hk.id }, typeID: "vg.coi" } } as never;
    expect(resolveTarget(s, manual).req?.typeID).toBe("vg.coi");
  });
});

describe("rc.10 P1-2 文件包与公司页读同一份“需要”设置", () => {
  it("公司页设为不适用的类别进“已跳过”，不再算缺；恢复后回到清单", async () => {
    const { s } = await fresh();
    const c = s.createCompanyFull({ name: "Need Co Ltd", jurisdiction: "HK", percent: 100, holder: null, extraHolders: [], directors: [], roles: {} });
    const t = { id: "t", name: "银行开户", categories: ["注册证书"], includeDirectorsPassports: false };
    expect(packetItems(t, c, s).map((i) => i.category)).toEqual(["注册证书"]);
    s.setCustody([{ kind: "company", id: c.id } as never], ["hk.coi"], "na");
    const c2 = s.company(c.id)!;
    expect(packetItems(t, c2, s)).toEqual([]);
    expect(packetSkipped(t, c2, s)).toEqual([{ category: "注册证书", reason: "已设为不适用或不归我保管" }]);
    s.setCustody([{ kind: "company", id: c.id } as never], ["hk.coi"], null);
    expect(packetItems(t, s.company(c.id)!, s).map((i) => i.category)).toEqual(["注册证书"]);
  });
});

import { jpegOrientation } from "../services/watermark";
describe("rc.11 照片方向", () => {
  it("读出 EXIF 方向（大端 / 小端）", () => {
    const tiffBE = [0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
    const tiffLE = [0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0];
    const jpg = (tiff: number[]) => { const body = [0x45, 0x78, 0x69, 0x66, 0, 0, ...tiff]; const len = body.length + 2; return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, len >> 8, len & 255, ...body, 0xff, 0xda]); };
    expect(jpegOrientation(jpg(tiffBE))).toBe(6);
    expect(jpegOrientation(jpg(tiffLE))).toBe(8);
    expect(jpegOrientation(Uint8Array.from([0xff, 0xd8, 0xff, 0xda]))).toBe(1);
  });
});

describe("rc.11 失效的依据不算有依据", () => {
  it("文件编号不存在 → 无依据；存在 → 有依据；旧核实标记不算", async () => {
    const { s } = await fresh();
    const doc = s.data.documents[0];
    expect(s.hasEvidence({ evidence: { documentID: doc.id } })).toBe(true);
    expect(s.hasEvidence({ evidence: { documentID: "missing-id" } })).toBe(false);
    expect(s.hasEvidence({} as never)).toBe(false);
    const h = s.data.holdings[0];
    s.commit((d) => { const x = d.holdings.find((y) => y.id === h.id)!; x.verified = true; x.evidence = { documentID: "missing-id" }; });
    expect(s.unverified.some((x) => x.item.id === h.id)).toBe(h.to ? false : true);
  });
});
