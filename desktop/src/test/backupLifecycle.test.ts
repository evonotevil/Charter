import { describe, expect, it } from "vitest";
import type { InboxItem } from "../domain/models";
import { normCompany, normDocument } from "../domain/normalize";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { exportBackup, readBackup, restoreBackup } from "../services/backup";
import { restoreTrash, trashDocuments, trashInbox } from "../state/lifecycle";
import { Store } from "../state/store";
import fixture from "./fixtures/charter-5.6.1-v1.json";

class Mac extends MemoryPlatform { override readonly os = "mac" as const; }
class Windows extends MemoryPlatform { override readonly os = "windows" as const; }

const templates = JSON.stringify(fixture["templates.json"]);
const backup = "/out/mac.zip";
const oldDoc = "files/示例 Pte. Ltd.  /ACRA\\回执?.pdf";
const newDoc = "files/示例 Pte. Ltd/ACRA-回执-.pdf";
const oldInbox = "inbox/KYC\\清单?.pdf";
const newInbox = "inbox/KYC-清单-.pdf";
const liveDoc = "files/示例 Pte. Ltd.  /章程?.pdf";
const liveInbox = "inbox/待整理?.pdf";

async function restored() {
  const mac = new Mac(templates);
  setPlatform(mac);
  const s = new Store("/Mac");
  await s.load();
  // 故意让普通文字和真实 ZIP 条目同值，排除全局替换字符串的实现。
  const company = normCompany({ ...fixture["data/companies.json"][0], name: "示例 Pte. Ltd.", notes: liveDoc });
  const doc = normDocument({ ...fixture["data/documents.json"][0], filePath: oldDoc, notes: liveDoc,
    sourcePath: oldDoc, title: liveInbox, originalFileName: "ACRA\\回执?.pdf" });
  const inbox: InboxItem = { id: "queue", path: oldInbox, sourcePath: liveInbox, fileName: liveDoc,
    sha256: "", size: 5, addedOn: s.today, confidence: 0, reasons: [oldInbox] };
  s.commit(d => {
    d.companies = [company];
    d.documents = [doc, { ...doc, id: "active", filePath: liveDoc, sourcePath: liveDoc }];
    d.inbox = [inbox, { ...inbox, id: "pending", path: liveInbox }];
  });
  await s.flushWrites();
  for (const [path, text] of [[oldDoc, "DOC"], [oldInbox, "QUEUE"], [liveDoc, "ACTIVE"], [liveInbox, "PENDING"]]) {
    await mac.writeText(s.folder.abs(path), text);
  }
  const [removed] = await trashDocuments(s, [doc]);
  const [queued] = await trashInbox(s, [inbox]);
  expect(removed.path).toBe(String.raw`trash/${removed.id}/ACRA\回执?.pdf`);
  expect(queued.path).toBe(String.raw`trash/${queued.id}/KYC\清单?.pdf`);
  await exportBackup(s, backup);

  const win = new Windows(templates);
  setPlatform(win);
  await win.writeBytes(backup, await mac.readBytes(backup));
  const opened = await readBackup(backup);
  // 移入废纸篓后，原位置只出现在记录中，不在 ZIP 文件条目中。
  for (const e of [removed, queued]) {
    expect(opened.zip.file(e.originalPath)).toBeNull();
    expect(opened.zip.file(e.path)).not.toBeNull();
  }
  const t = new Store("/Win");
  await t.load();
  await restoreBackup(t, opened);
  expect(t.errorMessage).toBeNull();
  expect(t.data.trash).toHaveLength(2);
  return { t, win, removed, queued };
}

describe("Mac 备份在 Windows 上恢复后继续使用废纸篓", () => {
  it("同步改名废纸篓副本及原位置，文档和待整理文件还原后重载仍可读取", async () => {
    const { t, win, removed, queued } = await restored();
    const doc = t.data.trash.find(e => e.id === removed.id)!;
    const inbox = t.data.trash.find(e => e.id === queued.id)!;
    expect(doc).toMatchObject({ originalPath: newDoc, document: { filePath: newDoc } });
    expect(inbox).toMatchObject({ originalPath: newInbox, inbox: { path: newInbox } });
    for (const [item, original, text] of [[doc, removed, "DOC"], [inbox, queued, "QUEUE"]] as const) {
      expect(item.path).toBe(original.path.replace(/[\\?]/g, "-"));
      expect(await win.readText(t.folder.abs(item.path))).toBe(text);
    }
    expect(await restoreTrash(t, [doc.id, inbox.id])).toBe(2);
    await t.load();
    expect(t.data.trash).toEqual([]);
    expect(t.data.documents.find(d => d.id === "receipt")?.filePath).toBe(newDoc);
    expect(t.data.inbox.find(i => i.id === "queue")?.path).toBe(newInbox);
    expect(await win.readText(t.folder.abs(newDoc))).toBe("DOC");
    expect(await win.readText(t.folder.abs(newInbox))).toBe("QUEUE");
    for (const e of [doc, inbox]) expect((await win.stat(t.folder.abs(e.path))).exists).toBe(false);
  });

  it("只改档案内的路径，不替换同值的备注、来源和展示名", async () => {
    const { t, win, removed, queued } = await restored();
    expect(t.data.companies[0]).toMatchObject({ name: "示例 Pte. Ltd.", notes: liveDoc });
    const active = t.data.documents.find(d => d.id === "active")!;
    expect(active).toMatchObject({ filePath: "files/示例 Pte. Ltd/章程-.pdf", sourcePath: liveDoc, notes: liveDoc });
    expect(await win.readText(t.fileURL(active))).toBe("ACTIVE");
    const pending = t.data.inbox.find(i => i.id === "pending")!;
    expect(pending).toMatchObject({ path: "inbox/待整理-.pdf", sourcePath: liveInbox, fileName: liveDoc });
    expect(await win.readText(t.folder.abs(pending.path))).toBe("PENDING");
    await restoreTrash(t, [removed.id, queued.id]);
    expect(t.data.documents.find(d => d.id === "receipt")).toMatchObject({
      notes: liveDoc, sourcePath: oldDoc, title: liveInbox, originalFileName: "ACRA\\回执?.pdf",
    });
    expect(t.data.inbox.find(i => i.id === "queue")).toMatchObject({
      sourcePath: liveInbox, fileName: liveDoc, reasons: [oldInbox],
    });
  });

  it("无扩展名文件还原时不会把父目录里的点当作扩展名", async () => {
    const { t, win, removed } = await restored();
    const path = "files/示例 Pte. Ltd/README";
    t.commit(d => { d.trash.find(x => x.id === removed.id)!.originalPath = path; });
    await t.flushWrites();
    await win.writeText(t.folder.abs(path), "占用");
    await restoreTrash(t, [removed.id]);
    expect(await win.readText(t.folder.abs(path))).toBe("占用");
    expect(await win.readText(t.folder.abs(path + " (2)"))).toBe("DOC");
  });

  it("恢复备份后原位置被占用，还原时保留已有文件并把新路径写回文档", async () => {
    const { t, win, removed } = await restored();
    await win.writeText(t.folder.abs(newDoc), "NEWER");
    expect(await restoreTrash(t, [removed.id])).toBe(1);
    const doc = t.data.documents.find(d => d.id === "receipt")!;
    expect(doc.filePath).toBe("files/示例 Pte. Ltd/ACRA-回执- (2).pdf");
    expect(await win.readText(t.fileURL(doc))).toBe("DOC");
    expect(await win.readText(t.folder.abs(newDoc))).toBe("NEWER");
  });
});
