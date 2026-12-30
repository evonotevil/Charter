import type { PacketMaterial, SendRecord } from "./models";

type PacketManifest = Pick<SendRecord, "companyID" | "packetID" | "recipient" | "materials" | "files" | "watermarked" | "flattened">;

export type PacketComparison =
  | { kind: "unavailable"; reason: "differentCompany" | "differentTemplate" | "missingMaterials" | "invalidRecord" }
  | { kind: "compared"; added: string[]; removed: string[]; sourceChanged: string[]; processingChanged: string[]; recipientChanged: boolean };

const exceptions = new Set<PacketMaterial["exception"]>(["skipped", "unsupported", "encrypted", "signed", "failed"]);
const validID = (id: string) => typeof id === "string" && !!id.trim();

function indexMaterials(record: PacketManifest) {
  const rows = record.materials;
  if (!Array.isArray(rows) || !rows.length || rows.length !== record.files) return;
  const byID = new Map<string, PacketMaterial>();
  for (const row of rows) {
    if (!row || !validID(row.documentID) || byID.has(row.documentID) ||
      typeof row.sourceSHA256 !== "string" || !/^[a-f0-9]{64}$/i.test(row.sourceSHA256) ||
      [row.watermarked, row.cleaned, row.flattened, row.converted].some(flag => typeof flag !== "boolean") ||
      (row.exception !== undefined && !exceptions.has(row.exception))) return;
    byID.set(row.documentID, row);
  }
  if (record.watermarked !== rows.filter(row => row.watermarked).length ||
    record.flattened !== rows.some(row => row.flattened)) return;
  return byID;
}

/** 比较实际入包的源文件及处理标记。不同 ID 即使内容相同也分别列出，不推断成品 ZIP 是否相同。 */
export function comparePacketHistory(previous: PacketManifest, current: PacketManifest): PacketComparison {
  if ([previous, current].some(r => !r || !validID(r.companyID) || !validID(r.packetID) || typeof r.recipient !== "string"))
    return { kind: "unavailable", reason: "invalidRecord" };
  if (previous.companyID !== current.companyID) return { kind: "unavailable", reason: "differentCompany" };
  if (previous.packetID !== current.packetID) return { kind: "unavailable", reason: "differentTemplate" };
  if (previous.materials == null || current.materials == null) return { kind: "unavailable", reason: "missingMaterials" };
  const before = indexMaterials(previous), after = indexMaterials(current);
  if (!before || !after) return { kind: "unavailable", reason: "invalidRecord" };

  const added: string[] = [], sourceChanged: string[] = [], processingChanged: string[] = [];
  const removed = [...before.keys()].filter(id => !after.has(id));
  for (const [id, row] of after) {
    const old = before.get(id);
    if (!old) { added.push(id); continue; }
    if (row.sourceSHA256.toLowerCase() !== old.sourceSHA256.toLowerCase()) sourceChanged.push(id);
    if (row.watermarked !== old.watermarked || row.cleaned !== old.cleaned || row.flattened !== old.flattened ||
      row.converted !== old.converted || row.exception !== old.exception) processingChanged.push(id);
  }
  return { kind: "compared", added, removed, sourceChanged, processingChanged, recipientChanged: previous.recipient.trim() !== current.recipient.trim() };
}
