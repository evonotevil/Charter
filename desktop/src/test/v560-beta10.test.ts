import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";
import * as D from "../domain/day";
import { ref } from "../domain/models";
import { addNewCompanyHolder } from "../screens/NewCompany";
import { evaluateShareRows, type ShareRow } from "../screens/ChangeWizard";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
async function sample() {
  const p = new MemoryPlatform(templates);
  setPlatform(p);
  const s = new Store("/Charter");
  await s.load();
  await installSampleData(s, { quiet: true });
  return s;
}

describe("beta.10 P1-1 新建公司追加法人股东", () => {
  it("已有股东时新建法人股东：原股东和比例保留，新公司占剩余比例", () => {
    const existing = ref("person", "p1");
    const out = addNewCompanyHolder({ holder: { kind: "existing", ref: existing }, percent: 60, extras: [] }, "新法人有限公司", () => "张三");
    expect(out.holder).toEqual({ kind: "newCompany", name: "新法人有限公司", jurisdiction: "" });
    expect(out.percent).toBe(40);
    expect(out.extras).toEqual([{ ref: existing, name: "张三", percent: 60 }]);
  });
  it("没有股东时新法人占 100%；已有一家新建法人时不再替换", () => {
    expect(addNewCompanyHolder({ holder: null, percent: 100, extras: [] }, "A", () => "").percent).toBe(100);
    const st = { holder: { kind: "newCompany" as const, name: "A", jurisdiction: "HK" }, percent: 100, extras: [] };
    expect(addNewCompanyHolder(st, "B", () => "")).toBe(st);
  });
});

describe("beta.10 P1-2 持股变更的合计与保存同一口径", () => {
  const nameOf = (r: ShareRow) => (r.holder ? "已有" : r.newName.trim());
  const base: ShareRow = { key: "a", holder: ref("person", "x"), newName: "", before: 100, after: 60, holdingID: "h1" };
  it("新股东行填了比例但没名字：不计入合计，并阻止保存", () => {
    const r = evaluateShareRows([base, { key: "b", holder: null, newName: "", before: 0, after: 40 }], nameOf);
    expect(r.total).toBe(60);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("没有名字");
  });
  it("零比例的新行忽略；补上名字后合计 100% 可以保存", () => {
    expect(evaluateShareRows([{ ...base, after: 100 }, { key: "z", holder: null, newName: "", before: 0, after: 0 }], nameOf).changed).toHaveLength(0);
    const r = evaluateShareRows([base, { key: "b", holder: null, newName: "李四", before: 0, after: 40 }], nameOf);
    expect(r.total).toBe(100);
    expect(r.ok).toBe(true);
    expect(r.changed.map((x) => x.key)).toEqual(["a", "b"]);
  });
  it("全部移除不允许", () => {
    const r = evaluateShareRows([{ ...base, after: 0 }], nameOf);
    expect(r.ok).toBe(false);
    expect(r.errors[0]).toContain("至少要有一位");
  });
});

describe("beta.10 P1-3 更正与正式变更分开；未来生效", () => {
  it("公司页补填注册地址算更正：不生成申报、不标记文件需要更新", async () => {
    const s = await sample();
    const c = s.data.companies.find((x) => !x.registeredAddress)!;
    const before = s.openObligations.length;
    s.editCompanyField(c, "registeredAddress", "香港中环 1 号", "注册地址");
    const ch = s.data.changes[s.data.changes.length - 1];
    expect(ch.correction).toBe(true);
    expect(s.openObligations.length).toBe(before);
    expect(s.company(c.id)!.registeredAddress).toBe("香港中环 1 号");
  });
  it("未来生效的地址变更到日期才写入公司", async () => {
    const s = await sample();
    const c = s.data.companies[0];
    const old = c.registeredAddress;
    const future = D.addDays(s.today, 10);
    s.recordStructuredChange(c.id, "addressChange", future, "注册地址改为 新地址", () => {}, undefined, { field: "registeredAddress", value: "新地址" });
    expect(s.company(c.id)!.registeredAddress).toBe(old);
    expect(s.pendingChanges(c.id)).toHaveLength(1);
    s.today = future;
    expect(s.applyDuePendingChanges()).toBe(1);
    expect(s.company(c.id)!.registeredAddress).toBe("新地址");
    expect(s.pendingChanges(c.id)).toHaveLength(0);
  });
});

describe("beta.10 P1-4 改历史日期只动这笔变更关联的记录", () => {
  it("改“其他”类变更的日期不会连带改同公司持股的起止日期", async () => {
    const s = await sample();
    const c = s.data.companies.find((x) => s.data.holdings.some((h) => h.companyID === x.id))!;
    s.editCompanyField(c, "registrationNumber", "NEW-1", "注册编号");
    const ch = s.data.changes[s.data.changes.length - 1];
    const snapshot = s.data.holdings.filter((h) => h.companyID === c.id).map((h) => `${h.from}|${h.to}`);
    s.setChangeDate(ch.id, D.addDays(s.today, -1));
    expect(s.data.holdings.filter((h) => h.companyID === c.id).map((h) => `${h.from}|${h.to}`)).toEqual(snapshot);
  });
  it("持股变更记下关联的持股，改日期只改它们", async () => {
    const s = await sample();
    const h0 = s.data.holdings[0];
    const day = s.today;
    s.recordStructuredChange(h0.companyID, "shareholderChange", day, "调整", (d) => { const h = d.holdings.find((x) => x.id === h0.id)!; h.to = day; });
    const ch = s.data.changes[s.data.changes.length - 1];
    expect(ch.links?.holdings).toEqual([h0.id]);
    const other = s.data.holdings.filter((h) => h.companyID === h0.companyID && h.id !== h0.id).map((h) => `${h.from}|${h.to}`);
    const nd = D.addDays(day, -2);
    s.setChangeDate(ch.id, nd);
    expect(s.data.holdings.find((h) => h.id === h0.id)!.to).toBe(nd);
    expect(s.data.holdings.filter((h) => h.companyID === h0.companyID && h.id !== h0.id).map((h) => `${h.from}|${h.to}`)).toEqual(other);
  });
});

describe("beta.10 P1-9 文件包：导出和发送分开", () => {
  it("标为已发送才写发送日期", async () => {
    const s = await sample();
    const c = s.data.companies[0];
    s.commit((d) => { d.sends.unshift({ id: "r1", companyID: c.id, at: "", day: s.today, packetID: "p", packetName: "银行开户", recipient: "", watermarkText: "", files: 1 } as any); });
    expect(s.data.sends[0].sentOn).toBeUndefined();
    s.markPacketSent("r1");
    expect(s.data.sends[0].sentOn).toBe(s.today);
  });
});
