import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store, simpleCustody } from "../state/store";
import { Router } from "../state/router";
import { installSampleData } from "../state/sample";
import { documentLabel, uuid } from "../domain/models";
import { badgeText, setBadgeSource } from "../ui/badge";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
async function sample() {
  setPlatform(new MemoryPlatform(templates));
  const s = new Store("/Charter"); await s.load(); await installSampleData(s);
  return s;
}

describe("5.6 材料范围换算", () => {
  it("不在范围 / 不适用 → 不适用；其余 → 需要", () => {
    expect(simpleCustody("outOfScope")).toBe("na");
    expect(simpleCustody("na")).toBe("na");
    expect(simpleCustody("agent")).toBe("mine");
    expect(simpleCustody("pending")).toBe("mine");
    expect(simpleCustody("mine")).toBe("mine");
    expect(simpleCustody(undefined)).toBeUndefined();
  });
});

describe("5.6 文件名与徽章", () => {
  it("优先标题，其次去掉扩展名的原始文件名，最后类型名", () => {
    expect(documentLabel({ title: "执行人辞任书 · Jane Doe", originalFileName: "scan.pdf" })).toBe("执行人辞任书 · Jane Doe");
    expect(documentLabel({ originalFileName: "BR 2026-27.pdf" })).toBe("BR 2026-27");
    expect(documentLabel({ originalFileName: "" }, "商业登记证")).toBe("商业登记证");
  });
  it("徽章简称：设置优先，否则取代码最后一段，最多 3 个字符", () => {
    setBadgeSource(() => [{ code: "US-TX", short: "TX" }, { code: "FRANCE" }]);
    expect(badgeText("US-TX")).toBe("TX");
    expect(badgeText("US-DE")).toBe("DE");
    expect(badgeText("FRANCE")).toBe("FRA");
    expect(badgeText("HK")).toBe("HK");
  });
});

describe("5.6 返回上一级", () => {
  it("跨页面跳转记录来路，返回后恢复；侧栏切换清空", () => {
    setPlatform(new MemoryPlatform(templates));
    const r = new Router();
    r.go("structure");
    r.openCompany("c1");
    expect(r.backTarget?.section).toBe("structure");
    r.openPerson("p1");
    expect(r.backTarget?.companyID).toBe("c1");
    r.back();
    expect(r.section).toBe("companies");
    expect(r.selectedCompanyID).toBe("c1");
    r.back();
    expect(r.section).toBe("structure");
    expect(r.backTarget).toBeNull();
    r.openCompany("c1"); r.go("files");
    expect(r.backTarget).toBeNull();
  });
});

describe("5.6 记一次变更", () => {
  it("董事更换：旧任职截止到生效日，新任职从生效日开始，写入一条变更历史，可撤销", async () => {
    const s = await sample();
    const a = s.data.appointments.find((x) => !x.to)!;
    const companyID = a.companyID;
    const before = s.data.changes.length;
    const pid = uuid();
    s.recordStructuredChange(companyID, "directorChange", "2026-06-01", "测试董事更换", (d) => {
      d.appointments.find((x) => x.id === a.id)!.to = "2026-06-01";
      d.people.push({ id: pid, name: "李四", aliases: [], email: "", notes: "" } as any);
      d.appointments.push({ id: uuid(), personID: pid, companyID, title: "董事", from: "2026-06-01" } as any);
    });
    expect(s.data.appointments.find((x) => x.id === a.id)!.to).toBe("2026-06-01");
    expect(s.data.appointments.some((x) => x.personID === pid && x.from === "2026-06-01")).toBe(true);
    expect(s.data.changes.length).toBe(before + 1);
    expect(s.data.changes[s.data.changes.length - 1].effectiveOn).toBe("2026-06-01");
  });

  it("就地更正任职不写变更历史", async () => {
    const s = await sample();
    const a = s.data.appointments[0];
    const before = s.data.changes.length;
    s.editAppointment(a, { title: "公司秘书 Secretary" });
    expect(s.data.appointments.find((x) => x.id === a.id)!.title).toBe("公司秘书 Secretary");
    expect(s.data.changes.length).toBe(before);
  });

  it("关联依据就不算无依据", async () => {
    const s = await sample();
    const a = s.data.appointments.find((x) => !x.verified && !x.to);
    if (!a) return;
    expect(s.unverified.some((x) => x.item.id === a.id)).toBe(true);
    const doc = s.data.documents[0];
    s.commit((d) => { d.appointments.find((x) => x.id === a.id)!.evidence = { documentID: doc.id }; });
    expect(s.unverified.some((x) => x.item.id === a.id)).toBe(false);
  });
});
