// beta.25：加密备份格式
import { describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { passwordStrength } from "../screens/BackupSheets";
const req = createRequire(import.meta.url);
const bc = req("../../electron/backupCrypto.cjs");

describe("加密备份", () => {
  const dir = mkdtempSync(join(tmpdir(), "bk-"));
  const src = join(dir, "a.zip"), enc = join(dir, "a.charter-backup"), out = join(dir, "b.zip");
  const data = Buffer.alloc(3 * 1024 * 1024 + 123); for (let i = 0; i < data.length; i++) data[i] = (i * 31) & 255;
  writeFileSync(src, data);
  it("加密后能用对的密码解开，内容一致；文件不再含明文", async () => {
    await bc.encryptFile(src, enc, "港湾公司2026年报");
    expect(await bc.isEncrypted(enc)).toBe(true);
    expect(await bc.isEncrypted(src)).toBe(false);
    expect(readFileSync(enc).includes(data.subarray(1000, 1064))).toBe(false);
    expect(await bc.decryptFile(enc, out, "港湾公司2026年报")).toBe("ok");
    expect(readFileSync(out).equals(data)).toBe(true);
  });
  it("密码不对和文件损坏分开报告，失败时不留下输出", async () => {
    const o2 = join(dir, "c.zip");
    expect(await bc.decryptFile(enc, o2, "wrong-password")).toBe("bad-password");
    const bad = readFileSync(enc); bad[bad.length - 5000] ^= 1; const encBad = join(dir, "bad.charter-backup"); writeFileSync(encBad, bad);
    expect(await bc.decryptFile(encBad, o2, "港湾公司2026年报")).toBe("damaged");
    expect(existsSync(o2) || existsSync(o2 + ".partial")).toBe(false);
    expect(await bc.decryptFile(src, o2, "x")).toBe("not-backup");
  });
  it("短密码拒绝；强度评估", async () => {
    await expect(bc.encryptFile(src, join(dir, "x"), "short")).rejects.toThrow();
    expect(passwordStrength("abc")).toBe(0);
    expect(passwordStrength("abcdefgh1")).toBe(1);
    expect(passwordStrength("港湾公司2026年报告书")).toBe(2);
  });
});
