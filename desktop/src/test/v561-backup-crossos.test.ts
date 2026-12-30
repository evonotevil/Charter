import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import { installSampleData } from "../state/sample";
import { exportBackup, planRestoreNames, portableEntryName, readBackup, restoreBackup } from "../services/backup";

const templates = readFileSync(new URL("../assets/charter-templates.json", import.meta.url), "utf8");
class WinPlatform extends MemoryPlatform { override readonly os = "windows" as const; }
class MacPlatform extends MemoryPlatform { override readonly os = "mac" as const; }

describe("5.6.1 Mac 备份在 Windows 上恢复", () => {
  it("Mac 合法、Windows 不能用的名字改名而不是拒绝", () => {
    expect(portableEntryName("files/公司/ACRA\\I220682655.pdf", "windows")).toBe("files/公司/ACRA-I220682655.pdf");
    expect(portableEntryName("files/公司/a:b?.pdf", "windows")).toBe("files/公司/a-b-.pdf");
    expect(portableEntryName("files/Farlight Pte. Ltd./x.pdf", "windows")).toBe("files/Farlight Pte. Ltd/x.pdf");
    expect(portableEntryName("files/CON.pdf", "windows")).toBe("files/_CON.pdf");
    expect(portableEntryName("files/公司/ACRA\\I220682655.pdf", "mac")).toBe("files/公司/ACRA\\I220682655.pdf");
  });
  it("越界路径仍然拒绝", () => {
    expect(portableEntryName("files/..\\..\\outside.txt", "windows")).toBeNull();
    expect(portableEntryName("files/../../x", "windows")).toBeNull();
    expect(portableEntryName("C:/x", "windows")).toBeNull();
    expect(portableEntryName("/etc/passwd", "mac")).toBeNull();
    expect(portableEntryName("other/x", "windows")).toBeNull();
  });
  it("改名后撞名加序号", () => {
    const { map } = planRestoreNames(["files/a/x-y.pdf", "files/a/x\\y.pdf", "files/a/x:y.pdf"], "windows");
    expect(map.get("files/a/x-y.pdf")).toBe("files/a/x-y.pdf");
    expect(map.get("files/a/x\\y.pdf")).toBe("files/a/x-y (2).pdf");
    expect(map.get("files/a/x:y.pdf")).toBe("files/a/x-y (3).pdf");
  });
  it("Mac 导出的备份在 Windows 上恢复，文件和记录路径一起改名", async () => {
    const mac = new MacPlatform(templates); setPlatform(mac);
    const s = new Store("/Charter"); await s.load(); await installSampleData(s); await s.flushWrites();
    const d = s.data.documents.find((x) => !x.supersededBy && x.filePath)!;
    const old = d.filePath, odd = old.replace(/\/([^/]+)$/, "/ACRA\\$1");
    await mac.moveFile(s.folder.abs(old), s.folder.abs(odd));
    const docsFile = mac.join(s.folder.dataDir, "documents.json");
    const docs = JSON.parse(await mac.readText(docsFile)) as { id: string; filePath: string }[];
    await mac.writeText(docsFile, JSON.stringify(docs.map((x) => (x.id === d.id ? { ...x, filePath: odd } : x))));
    await exportBackup(s, "/out/b.zip");
    const z = await (await import("jszip")).default.loadAsync(await mac.readBytes("/out/b.zip"));
    expect(Object.keys(z.files).filter((k) => k.includes("ACRA\\"))).toEqual([odd]);
    const all = await Promise.all(z.file(/^data\//).map(async (e) => [e.name, (await e.async("string")).includes("ACRA\\\\")]));
    expect(all.filter((x) => x[1]).map((x) => x[0])).toEqual(["data/documents.json"]);

    const win = new WinPlatform(templates); setPlatform(win);
    await win.writeBytes("/out/b.zip", await mac.readBytes("/out/b.zip"));
    const t = new Store("/Other"); await t.load();
    await restoreBackup(t, await readBackup("/out/b.zip"));
    expect(t.errorMessage).toBeNull();
    const got = t.data.documents.find((x) => x.id === d.id)!;
    expect(got.filePath).toBe(odd.replace("Ltd./", "Ltd/").replace("ACRA\\", "ACRA-"));
    expect((await win.stat(t.folder.abs(got.filePath))).exists).toBe(true);
    const owner = t.company(got.owner.id)!;
    expect(owner.name).toBe("Yuanlan Group Ltd.");
    await win.writeText("/out/extra.pdf", "新增");
    const added = await t.folder.archive("/out/extra.pdf", owner.name, got.owner, "附件");
    expect(added.split("/").slice(0, -1)).toEqual(got.filePath.split("/").slice(0, -1));
    expect(await win.readText(t.folder.abs(added))).toBe("新增");
  });
});
