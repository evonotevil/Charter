import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";
import { normAppointment } from "../domain/normalize";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
const restart = async () => { const s = new Store("/Charter"); await s.load(); return s; };
// 与 ChangeWizard 保存“任免董事”时的写法一致（rc.7 起无依据也写明 verified:false）
const appoint = (s: Store, companyID: string, personID: string, date: string, name: string) =>
  s.recordStructuredChange(companyID, "directorChange", date, `任命 ${name} 为董事`, (d) => {
    d.appointments.push({ id: `a-${personID}`, personID, companyID, title: "董事", from: date, recordedOn: s.today, verified: false } as never);
  });

describe("rc.7 P0：董事就任日在重启、再次保存后保持", () => {
  it("任命 A → 重启 → 任命 B → 再重启：A 的 from 在内存和磁盘都保留", async () => {
    const p = new MemoryPlatform(templates); setPlatform(p);
    let s = new Store("/Charter"); await s.load(); await installSampleData(s);
    const c = s.data.companies[0];
    const [pa, pb] = s.data.people;
    appoint(s, c.id, pa.id, "2026-12-10", pa.name); await s.flushWrites();
    s = await restart();
    expect(s.data.appointments.find((a) => a.id === `a-${pa.id}`)?.from).toBe("2026-12-10");
    appoint(s, c.id, pb.id, "2026-12-11", pb.name); await s.flushWrites();
    s = await restart();
    const a = s.data.appointments.find((x) => x.id === `a-${pa.id}`)!;
    expect(a.from).toBe("2026-12-10"); expect(a.migrated).toBeUndefined();
    const disk = JSON.parse(await p.readText(s.folder.url("appointments"))) as { id: string; from?: string; migrated?: boolean }[];
    const onDisk = disk.find((x) => x.id === `a-${pa.id}`)!;
    expect(onDisk.from).toBe("2026-12-10"); expect(onDisk.migrated).toBeUndefined();
  });

  it("真正的旧记录（没有 recordedOn、没有 verified）照常迁移：日期当作资料截至日", () => {
    const r = normAppointment({ id: "x", personID: "p", companyID: "c", title: "董事", from: "2015-01-01" });
    expect(r.from).toBeUndefined(); expect(r.asOf).toBe("2015-01-01"); expect(r.migrated).toBe(true);
  });

  it("新版本漏写 verified 的记录不再被迁移", () => {
    const r = normAppointment({ id: "x", personID: "p", companyID: "c", title: "董事", from: "2026-12-10", recordedOn: "2026-12-10" });
    expect(r.from).toBe("2026-12-10"); expect(r.verified).toBe(false); expect(r.migrated).toBeUndefined();
  });

  it("rc.10：已受影响的档案只标“日期缺失”，不从历史推断（卸任、他人、另一段关系都不会被拿来补）；原本未知的保持未知", async () => {
    const p = new MemoryPlatform(templates); setPlatform(p);
    let s = new Store("/Charter"); await s.load(); await installSampleData(s);
    const c = s.data.companies[0]; const [pa, pb] = s.data.people;
    s.commit((d) => {
      d.appointments.push({ id: "lost", personID: pa.id, companyID: c.id, title: "董事", recordedOn: "2026-12-10", verified: false, migrated: true, asOf: "2026-12-01" } as never);
      d.appointments.push({ id: "unknown", personID: pb.id, companyID: c.id, title: "董事", recordedOn: "2026-12-10", verified: false, migrated: true } as never);
      d.holdings.push({ id: "lostH", holder: { kind: "person", id: pa.id }, companyID: c.id, percent: 10, shares: "", shareClass: "", isNominee: false, recordedOn: "2026-12-10", verified: false, migrated: true, asOf: "2026-11-01" } as never);
      // 反例历史：卸任、他人、同人另一段关系
      d.changes.push({ id: "c1", companyID: c.id, kind: "directorChange", effectiveOn: "2025-01-01", recordedOn: "2026-12-10", summary: `${pa.name} 卸任董事` } as never);
      d.changes.push({ id: "c2", companyID: c.id, kind: "directorChange", effectiveOn: "2026-12-01", recordedOn: "2026-12-10", summary: `任命 ${pa.name} 为董事` } as never);
      d.changes.push({ id: "c3", companyID: c.id, kind: "shareholderChange", effectiveOn: "2026-10-01", recordedOn: "2026-12-10", summary: `${pa.name} 退出持股` } as never);
    });
    await s.flushWrites(); s = await restart();
    const lost = s.data.appointments.find((x) => x.id === "lost")!, unk = s.data.appointments.find((x) => x.id === "unknown")!, lh = s.data.holdings.find((x) => x.id === "lostH")!;
    expect(lost.from).toBeUndefined(); expect(lost.fromNeedsReview).toBe(true);
    expect(unk.from).toBeUndefined(); expect(unk.fromNeedsReview).toBeUndefined();
    expect(lh.from).toBeUndefined(); expect(lh.fromNeedsReview).toBe(true);
    // 保存一条无关记录后再重启：日期仍为空，不会被写入任何推断值
    s.commit((d) => { d.companies[0].notes = "x"; }); await s.flushWrites(); s = await restart();
    expect(s.data.appointments.find((x) => x.id === "lost")!.from).toBeUndefined();
    expect(s.data.holdings.find((x) => x.id === "lostH")!.from).toBeUndefined();
  });
});
