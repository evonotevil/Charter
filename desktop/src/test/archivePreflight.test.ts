import { describe, expect, it, vi } from "vitest";
import bundled from "../assets/charter-templates.json";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { preflightArchive } from "../services/archivePreflight";
import { installSampleData } from "../state/sample";
import { Store } from "../state/store";
import fixture from "./fixtures/charter-5.6.1-v1.json";

const root = "/v1", destination = "/new";
const receipt = fixture["data/documents.json"][0];
async function archive() {
  const p = new MemoryPlatform("");
  const { "charter-backup.json": { app, format }, ...files } = fixture;
  await p.writeText(p.join(root, "charter.json"), JSON.stringify({ app, format }));
  for (const [name, value] of Object.entries(files)) await p.writeText(p.join(root, name), JSON.stringify(value));
  await p.writeText(p.join(root, receipt.filePath), "私密回执内容");
  return p;
}

// 任何未列出的调用（包括生成临时目录、设置偏好和写入）都会使测试失败。
async function inspect(p: MemoryPlatform) {
  const calls = new Set<string>();
  const io = new Proxy(p, { get(target, key) {
    calls.add(String(key));
    const member = Reflect.get(target, key);
    return typeof member === "function" ? member.bind(target) : member;
  } });
  const before = structuredClone([p.files, p.dirs, p.prefs]);
  const report = await preflightArchive(root, { io, destination });
  expect([...calls].filter(k => !["join", "stat", "readText", "os", "syncStatus", "treeInfo", "freeSpace"].includes(k))).toEqual([]);
  expect([p.files, p.dirs, p.prefs]).toEqual(before);
  return report;
}

describe("格式 1 档案只读预检", () => {
  it("用内置模板生成完整示例档案后，预检只读且主要集合数量与 Store 一致", async () => {
    const p = new MemoryPlatform(JSON.stringify(bundled));
    setPlatform(p);
    const store = new Store(root);
    await store.load();
    await installSampleData(store, { quiet: true });
    await store.flushWrites();
    expect(store.errorMessage).toBeNull();
    const data = store.data;
    expect(data.documents.length).toBeGreaterThan(0);
    expect(await inspect(p)).toMatchObject({
      status: "checked", issues: [], templateVersion: bundled.version,
      counts: {
        companies: data.companies.length, people: data.people.length, parties: data.parties.length,
        holdings: data.holdings.length, appointments: data.appointments.length, documents: data.documents.length,
        groups: data.groups.length, changes: data.changes.length, obligations: data.records.length,
      },
    });
  });

  it("兼容稀疏集合，不读取回执正文，也不探测旧导出记录的外部 ZIP", async () => {
    const p = await archive();
    const text = vi.spyOn(p, "readText");
    const stat = vi.spyOn(p, "stat");
    const result = await inspect(p);
    expect(result).toMatchObject({ status: "checked", format: 1, templateVersion: 4, sync: "local",
      counts: { companies: 1, obligations: 2, documents: 1 }, issues: [] });
    expect(text.mock.calls.every(([path]) => path.endsWith(".json"))).toBe(true);
    expect(stat.mock.calls.every(([path]) => path.startsWith(root + "/"))).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/示例|私密|等待回执/);
  });

  it("不创建缺失的标记，也不继续读取未来格式", async () => {
    const p = new MemoryPlatform("");
    expect((await inspect(p)).issues).toMatchObject([{ code: "missing", source: "marker" }]);
    await p.writeText("/v1/charter.json", '{"app":"Charter","format":2}');
    const read = vi.spyOn(p, "readText");
    expect(await inspect(p)).toMatchObject({ status: "blocked", issues: [{ code: "unsupportedVersion", source: "marker" }] });
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("模板与数据版本各自检查，损坏的 JSON 不泄露正文", async () => {
    const p = await archive();
    await p.writeText("/v1/templates.json", '{"version":5}');
    expect((await inspect(p)).issues).toMatchObject([{ code: "unsupportedVersion", source: "templates" }]);
    await p.writeText("/v1/templates.json", '{"version":4,"rules":[42]}');
    await p.writeText("/v1/data/settings.json", "[]");
    await p.writeText("/v1/data/people.json", "私密错误片段");
    const result = await inspect(p);
    expect(result.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "templates", code: "invalidShape", field: "rules" }),
      expect.objectContaining({ source: "settings", code: "invalidShape" }),
      expect.objectContaining({ source: "people", code: "invalidJson" }),
    ]));
    expect(JSON.stringify(result)).not.toContain("私密");
  });

  it("定位重复身份、无效归属与失去文件关联的回执", async () => {
    const p = await archive();
    const doc = { ...receipt, id: "other", owner: { kind: "person", id: "unknown" } };
    await p.writeText("/v1/data/documents.json", JSON.stringify([doc, doc]));
    expect((await inspect(p)).issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: "duplicateKey", row: 1, field: "id" }),
      expect.objectContaining({ code: "brokenReference", source: "documents", row: 0, field: "owner" }),
      expect.objectContaining({ code: "brokenReference", source: "obligations", row: 0, field: "receiptDocumentID" }),
    ]));
  });

  it("拦截越界和错误子目录，并区分原件缺失和无权限", async () => {
    const p = await archive();
    const paths = ["files/../private", "/private", "trash/private", "files/missing", "files/unreadable"];
    await p.writeText("/v1/data/documents.json", JSON.stringify(paths.map((filePath, i) => ({ ...receipt, id: i ? String(i) : receipt.id, filePath }))));
    const realStat = p.stat.bind(p);
    const stat = vi.spyOn(p, "stat").mockImplementation(async path =>
      path.endsWith("unreadable") ? { exists: false, isDir: false, error: "私密", size: 0, mtime: null } : realStat(path));
    const result = await inspect(p);
    expect(result.issues.map(i => i.code)).toEqual(["invalidPath", "invalidPath", "invalidPath", "missing", "unreadable"]);
    expect(stat.mock.calls.some(([path]) => path.includes("private"))).toBe(false);
    expect(JSON.stringify(result)).not.toContain("私密");
  });

  it("同步状态不明、冲突、云端占位时停止检查", async () => {
    const p = await archive();
    const read = vi.spyOn(p, "readText");
    p.syncStatus = async () => ({ kind: "conflict", files: ["私密"] });
    expect(await inspect(p)).toMatchObject({ status: "blocked", sync: "conflict", issues: [{ code: "syncNotReady" }] });
    p.syncStatus = async () => { throw new Error("私密"); };
    expect((await inspect(p)).sync).toBe("unknown");
    expect(read).not.toHaveBeenCalled();
    p.syncStatus = async () => ({ kind: "synced", at: 1 });
    p.treeInfo = async () => ({ files: 1, bytes: 123, cloudOnly: 1 });
    expect((await inspect(p)).issues).toMatchObject([{ code: "cloudOnly" }]);
    p.treeInfo = async () => { throw new Error("私密"); };
    expect(await inspect(p)).toMatchObject({ status: "incomplete", issues: [{ code: "availabilityUnknown" }] });
    expect(read).not.toHaveBeenCalled();
  });

  it("只估算指定目标的副本容量，平台无法判断时不报告通过", async () => {
    const p = await archive();
    const free = vi.spyOn(p, "freeSpace").mockResolvedValue(1);
    expect(await inspect(p)).toMatchObject({ status: "blocked", availableBytes: 1, issues: [{ code: "insufficientSpace" }] });
    expect(free.mock.calls[0]).toEqual([destination]);
    free.mockRejectedValue(new Error("私密"));
    expect(await inspect(p)).toMatchObject({ status: "incomplete", availableBytes: null, issues: [{ code: "spaceUnknown" }] });
    expect((await preflightArchive(root, { io: p })).status).toBe("incomplete");
    expect(free).toHaveBeenCalledTimes(2);
  });
});
