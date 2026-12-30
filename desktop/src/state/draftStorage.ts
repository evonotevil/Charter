// 邮件正文只经系统安全存储落盘。路径与档案创建标记一起使用，避免同一档案的副本共享草稿。
import { addDays, parseDay, type Day } from "../domain/day";
import type { FolderStore } from "../domain/folder";
import type { ObligationRecord } from "../domain/models";
import { platform } from "../platform/platform";
import { sha256Bytes } from "../services/hash";
import type { FilingDraft } from "./filingDrafts";

export type DraftStorageStatus = "saved" | "saving" | "memoryOnly" | "saveFailed" | "readFailed";
export type StoredDraft = Omit<FilingDraft, "session" | "revision">;

export async function draftStorageKey(folder: FolderStore) {
  try {
    const raw = await platform().readText(folder.markerFile);
    const marker = JSON.parse(raw);
    if (marker?.app !== "Charter" || typeof marker.createdAt !== "string" || !Number.isFinite(Date.parse(marker.createdAt)))
      return undefined;
    const identity = JSON.stringify([folder.root, marker.createdAt]);
    return "filing-drafts-" + await sha256Bytes(new TextEncoder().encode(identity));
  } catch { return undefined; }
}

/** 一封信涉及多件时，以最后一件办结的日期为准。记录不全或重新打开时不作自动清理。 */
export function expiredDrafts(records: readonly ObligationRecord[], today: Day) {
  const byKey = new Map<string, boolean>();
  for (const r of records) {
    const old = r.status === "done" && !!r.completedOn && parseDay(r.completedOn) === r.completedOn &&
      addDays(r.completedOn, 90) <= today;
    byKey.set(r.key, !byKey.has(r.key) && old);
  }
  return (draft: StoredDraft) => draft.keys.every(k => byKey.get(k));
}

function validDraft(d: StoredDraft) {
  const source = d?.source;
  return d?.edited === true && Number.isFinite(d.updatedAt) && typeof d.text === "string" &&
    (d.channel === "email" || d.channel === "message") && (d.purpose === "handoff" || d.purpose === "followUp") &&
    Array.isArray(d.keys) && d.keys.length > 0 && d.keys.every(k => typeof k === "string" && k) &&
    new Set(d.keys).size === d.keys.length && typeof source?.generatedText === "string" &&
    typeof source.recipient?.partyID === "string" && Array.isArray(source.items) && source.items.length === d.keys.length &&
    source.items.every(i => i && d.keys.includes(i.key) && typeof i.company === "string" && typeof i.rule === "string");
}

export async function readDrafts(key: string | undefined): Promise<{ status: DraftStorageStatus; drafts: StoredDraft[] }> {
  const p = platform();
  if (!key || !p.secretGet || !p.secretSet) return { status: "memoryOnly", drafts: [] };
  try {
    const raw = await p.secretGet(key);
    if (raw === null) return { status: "saved", drafts: [] };
    const parsed = JSON.parse(raw);
    if (parsed?.version === 1 && Array.isArray(parsed.drafts) && parsed.drafts.every(validDraft))
      return { status: "saved", drafts: parsed.drafts };
  } catch { /* 读取失败与没有草稿要区分，不能用空白列表覆盖旧密文。 */ }
  return { status: "readFailed", drafts: [] };
}
