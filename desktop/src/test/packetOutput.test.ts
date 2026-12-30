import { describe, expect, it, vi } from "vitest";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { PacketCleanupError, writeNewPacketZip } from "../services/packetOutput";

const dir = "/exports";
const zip = new Uint8Array([80, 75, 1]);
const ok = () => {};
const publish = (check = ok) => writeNewPacketZip(dir, "材料", zip, check);

async function setup() {
  const p = new MemoryPlatform("");
  setPlatform(p);
  await p.writeText("/tmp/other", "保留");
  return p;
}

async function checkTemp(p: MemoryPlatform) {
  expect((await p.listDir("/tmp")).map(f => f.name)).toEqual(["other"]);
  expect(await p.readText("/tmp/other")).toBe("保留");
}

describe("新建外发文件包", () => {
  it("文件名限制在选定目录中，兼容 Windows 保留名", async () => {
    const p = await setup();
    const out = await writeNewPacketZip(dir, "../路径\\A:1\0", zip, ok);
    expect(out).toBe("/exports/-路径-A-1-.zip");
    expect(await p.readBytes(out)).toEqual(zip);
    expect(await writeNewPacketZip(dir, "CON", zip, ok)).toBe("/exports/_CON.zip");
    await checkTemp(p);
  });

  it("同时生成多个同名包，跳过已有文件和目录，每份内容独立", async () => {
    const p = await setup();
    await p.writeText("/exports/材料.zip", "旧包");
    await p.mkdirs("/exports/材料 (2).zip");
    const paths = await Promise.all([3, 4, 5].map(i => writeNewPacketZip(dir, "材料", new Uint8Array([i]), ok)));
    expect([...paths].sort()).toEqual([3, 4, 5].map(i => `/exports/材料 (${i}).zip`));
    for (const [i, path] of paths.entries()) expect(await p.readBytes(path)).toEqual(new Uint8Array([i + 3]));
    expect(await p.readText("/exports/材料.zip")).toBe("旧包");
    expect((await p.stat("/exports/材料 (2).zip")).isDir).toBe(true);
    await checkTemp(p);
  });

  it("预查之后目标被占用，排他创建失败则换名，不删除竞争者", async () => {
    const p = await setup();
    const copy = p.copyFile.bind(p);
    vi.spyOn(p, "copyFile").mockImplementationOnce(async (from, to) => {
      await p.writeText(to, "其他程序的文件");
      await copy(from, to);
    });
    expect(await publish()).toBe("/exports/材料 (2).zip");
    expect(await p.readText("/exports/材料.zip")).toBe("其他程序的文件");
    await checkTemp(p);
  });

  it("写暂存文件失败也会清理，复制失败不吞掉原错误", async () => {
    const p = await setup();
    const write = p.writeBytes.bind(p);
    vi.spyOn(p, "writeBytes").mockImplementationOnce(async (path, data) => {
      await write(path, data);
      throw new Error("写暂存失败");
    });
    await expect(publish()).rejects.toThrow("写暂存失败");
    const failure = new Error("空间不足");
    vi.spyOn(p, "copyFile").mockRejectedValueOnce(failure);
    await expect(publish()).rejects.toBe(failure);
    expect(await p.listDir(dir)).toHaveLength(0);
    await checkTemp(p);
  });

  it("写完暂存文件后会话变化，不再复制", async () => {
    const p = await setup();
    const copy = vi.spyOn(p, "copyFile");
    const write = vi.spyOn(p, "writeBytes");
    const result = publish(() => { if (write.mock.calls.length) throw new Error("会话变化"); });
    await expect(result).rejects.toThrow("会话变化");
    expect(copy).not.toHaveBeenCalled();
    await checkTemp(p);
  });

  it("复制后取消只删除本次新建的包", async () => {
    const p = await setup();
    await p.writeText("/exports/材料.zip", "旧包");
    const target = "/exports/材料 (2).zip";
    const cancel = new Error("已取消");
    await expect(publish(() => { if (p.files.has(target)) throw cancel; })).rejects.toBe(cancel);
    expect(p.files.has(target)).toBe(false);
    expect(await p.readText("/exports/材料.zip")).toBe("旧包");
    await checkTemp(p);
  });

  it("复制后清理失败，返回可能残留的确切路径", async () => {
    const p = await setup();
    const target = "/exports/材料.zip";
    vi.spyOn(p, "removeFile").mockRejectedValueOnce(new Error("文件被占用"));
    const result = publish(() => { if (p.files.has(target)) throw new Error("已取消"); });
    await expect(result).rejects.toBeInstanceOf(PacketCleanupError);
    await expect(result).rejects.toMatchObject({ path: target });
    expect(await p.readBytes(target)).toEqual(zip);
    await checkTemp(p);
  });

  it("清理时发现已发布文件被替换，保留替换后的版本", async () => {
    const p = await setup();
    const target = "/exports/材料.zip";
    const copy = p.copyFile.bind(p);
    vi.spyOn(p, "copyFile").mockImplementationOnce(async (from, to) => {
      await copy(from, to);
      await p.writeText(to, "其他版本");
    });
    await expect(publish(() => { if (p.files.has(target)) throw new Error("已取消"); })).rejects.toMatchObject({ path: target });
    expect(await p.readText(target)).toBe("其他版本");
    await checkTemp(p);
  });

  it("无法清理本次暂存目录时明确报错，撤回已复制的输出", async () => {
    const p = await setup();
    vi.spyOn(p, "removeDir").mockRejectedValueOnce(new Error("拒绝删除"));
    await expect(publish()).rejects.toMatchObject({ name: "PacketCleanupError", path: expect.stringMatching(/^\/tmp\/charter-packet-/) });
    expect(await p.listDir(dir)).toHaveLength(0);
    expect([...p.files.keys()]).toEqual(["/tmp/other"]);
  });
});
