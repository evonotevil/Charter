// beta.25：加密备份（.charter-backup）
// 格式：MAGIC(10) | salt(16) | checkIv(12) | checkTag(16) | bodyIv(12) | 密文 … | bodyTag(16)
// 密钥 = scrypt(密码, salt, 32)。checkTag 是用同一把密钥对空内容做 GCM 得到的标签，
// 用来区分“密码不对”和“文件损坏”：checkTag 对得上但 bodyTag 对不上 = 文件损坏。
// 加解密都是流式的，内存只占一个分块；解密先写到 .partial，校验通过才改名。
const crypto = require("node:crypto");
const fsp = require("node:fs/promises");

const MAGIC = Buffer.from("CHARTERBK\x01", "binary");
const HEAD = MAGIC.length + 16 + 12 + 16 + 12;
const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const CHUNK = 1 << 20;

function deriveKey(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(String(password).normalize("NFC"), salt, 32, SCRYPT, (e, k) => (e ? reject(e) : resolve(k))));
}
function checkTagFor(key, iv) {
  const c = crypto.createCipheriv("aes-256-gcm", key, iv); c.update(Buffer.alloc(0)); c.final(); return c.getAuthTag();
}

async function isEncrypted(file) {
  const fh = await fsp.open(file, "r");
  try { const b = Buffer.alloc(MAGIC.length); const { bytesRead } = await fh.read(b, 0, b.length, 0); return bytesRead === MAGIC.length && b.equals(MAGIC); }
  finally { await fh.close(); }
}

async function encryptFile(src, dst, password) {
  if (!password || String(password).length < 8) throw new Error("密码至少 8 位");
  const salt = crypto.randomBytes(16), checkIv = crypto.randomBytes(12), bodyIv = crypto.randomBytes(12);
  const key = await deriveKey(password, salt);
  const tmp = dst + ".partial";
  const out = await fsp.open(tmp, "w"), inp = await fsp.open(src, "r");
  try {
    await out.write(Buffer.concat([MAGIC, salt, checkIv, checkTagFor(key, checkIv), bodyIv]));
    const c = crypto.createCipheriv("aes-256-gcm", key, bodyIv);
    const buf = Buffer.alloc(CHUNK);
    for (;;) { const { bytesRead } = await inp.read(buf, 0, CHUNK, null); if (!bytesRead) break; await out.write(c.update(buf.subarray(0, bytesRead))); }
    const fin = c.final(); if (fin.length) await out.write(fin);
    await out.write(c.getAuthTag());
  } catch (e) { await out.close().catch(() => {}); await inp.close().catch(() => {}); await fsp.rm(tmp, { force: true }); throw e; }
  await out.close(); await inp.close();
  await fsp.rename(tmp, dst);
}

/** 返回 "ok" | "bad-password" | "damaged" | "not-backup" */
async function decryptFile(src, dst, password) {
  const st = await fsp.stat(src);
  if (st.size < HEAD + 16) return "not-backup";
  const inp = await fsp.open(src, "r");
  const tmp = dst + ".partial";
  let out;
  try {
    const head = Buffer.alloc(HEAD); await inp.read(head, 0, HEAD, 0);
    if (!head.subarray(0, MAGIC.length).equals(MAGIC)) return "not-backup";
    let o = MAGIC.length;
    const salt = head.subarray(o, o += 16), checkIv = head.subarray(o, o += 12), checkTag = head.subarray(o, o += 16), bodyIv = head.subarray(o, o += 12);
    const key = await deriveKey(password, salt);
    if (!crypto.timingSafeEqual(checkTagFor(key, checkIv), checkTag)) return "bad-password";
    const tag = Buffer.alloc(16); await inp.read(tag, 0, 16, st.size - 16);
    const d = crypto.createDecipheriv("aes-256-gcm", key, bodyIv); d.setAuthTag(tag);
    out = await fsp.open(tmp, "w");
    const end = st.size - 16; let pos = HEAD; const buf = Buffer.alloc(CHUNK);
    while (pos < end) { const n = Math.min(CHUNK, end - pos); const { bytesRead } = await inp.read(buf, 0, n, pos); if (!bytesRead) break; pos += bytesRead; await out.write(d.update(buf.subarray(0, bytesRead))); }
    try { const fin = d.final(); if (fin.length) await out.write(fin); } catch { await out.close(); out = null; await fsp.rm(tmp, { force: true }); return "damaged"; }
    await out.close(); out = null;
    await fsp.rename(tmp, dst);
    return "ok";
  } finally { if (out) { await out.close().catch(() => {}); await fsp.rm(tmp, { force: true }); } await inp.close(); }
}

module.exports = { encryptFile, decryptFile, isEncrypted, MAGIC };
