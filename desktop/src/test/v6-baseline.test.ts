// 固定的精简 v1 输入。不要用当前导出器生成旧版本测试数据，否则读写同时变更时会漏报。
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { describe, expect, it } from "vitest";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { readBackup, restoreBackup } from "../services/backup";
import { Store } from "../state/store";

const bundled = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
const fixture = JSON.parse(readFileSync(new URL("./fixtures/charter-5.6.1-v1.json", import.meta.url), "utf8"));
const currentKey = "hk.annual-return|c1|2026-02-12";
const backup = "/incoming/v1.zip";

async function restored() {
  const p = new MemoryPlatform(bundled);
  setPlatform(p);
  const zip = new JSZip();
  for (const [path, data] of Object.entries(fixture)) zip.file(path, JSON.stringify(data));
  zip.file("files/示例/receipt.txt", "2025 年示例回执");
  await p.writeBytes(backup, await zip.generateAsync({ type: "uint8array" }));
  const s = new Store("/restored");
  s.today = "2026-02-01";
  await s.load();
  await restoreBackup(s, await readBackup(backup));
  expect(s.errorMessage).toBeNull();
  expect(s.loadFailed).toBe(false);
  return { p, s };
}

describe("6.0 兼容基线 · 5.6.1 格式 1 的虚构备份", () => {
  it("保留上期回执的文件关联和内容，旧导出记录不推断已发送", async () => {
    const { p, s } = await restored();
    const previous = s.allObligations.find(o => o.key === "hk.annual-return|c1|2025-02-12")!;
    expect(previous.record?.status).toBe("done");
    const receipt = s.receipt(previous)!;
    expect(receipt.id).toBe("receipt");
    expect(await p.readText(s.fileURL(receipt))).toBe("2025 年示例回执");
    expect(s.data.sends).toEqual(fixture["data/sends.json"]);
    expect(s.data.library.packets.find(t => t.id === "local-template")?.categories).toEqual(["回执"]);
  });

  it("人工改期不改变事项身份，重新打开仍保留本期经办人和联系记录", async () => {
    const { s } = await restored();
    const current = s.openObligations.find(o => o.key === currentKey)!;
    expect(current.due).toBe("2026-02-10");
    s.reschedule(current, "2026-02-11");
    expect(await s.ensureSaved("验证改期")).toBe(true);
    await s.load();
    expect(s.loadFailed).toBe(false);
    const same = s.openObligations.find(o => o.key === currentKey)!;
    expect(same.originalDue).toBe("2026-02-12");
    expect(same.due).toBe("2026-02-11");
    expect(s.responsibleParty(same)?.id).toBe("special");
    expect(same.record?.log).toEqual(fixture["data/obligations.json"][1].log);
    expect(s.waitingTooLong(same)).toBe(true);
  });

  it("完成后下期使用规则指定的中介，撤销只恢复原事项", async () => {
    const { s } = await restored();
    const current = s.openObligations.find(o => o.key === currentKey)!;
    const result = s.complete(current, undefined, { toast: false });
    const next = s.openObligations.find(o => o.rule.id === "hk.annual-return")!;
    expect(next.key).toBe("hk.annual-return|c1|2027-02-12");
    expect(next.record).toBeUndefined();
    expect(s.responsibleParty(next)?.id).toBe("annual");
    result.undo();
    expect(s.openObligations.find(o => o.key === currentKey)?.record).toEqual(current.record);
    expect(s.openObligations.some(o => o.key === next.key)).toBe(false);
    await s.flushWrites();
  });

  it("同日同类变更仍各自独立，录入更正不新增申报", async () => {
    const { s } = await restored();
    const events = s.openObligations.filter(o => o.rule.id === "hk.address-change");
    expect(events.map(o => o.key).sort()).toEqual(["hk.address-change|c1|2026-02-09|a", "hk.address-change|c1|2026-02-09|b"]);
    expect(s.responsibleParty(events[0])?.id).toBe("default");
    s.complete(events[0], undefined, { toast: false });
    expect(s.openObligations.filter(o => o.rule.id === "hk.address-change").map(o => o.key)).toEqual([events[1].key]);
    await s.flushWrites();
  });
});
