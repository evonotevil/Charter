// 注册地址预览和确认共享同一份输入。只保存现有 v1 的公司、变更记录和文件标记。
import { freeze } from "immer";
import { parseDay, type Day } from "../domain/day";
import { obligationKey, ref, uuid, type AddressUndo, type ChangeRecord, type Document } from "../domain/models";
import { normDocument } from "../domain/normalize";
import { sha256Bytes } from "../services/hash";
import type { Data, Store } from "./store";

export interface AddressChangeRequest {
  session: string;
  companyID: string;
  mode: "fill" | "correction" | "formal";
  address: string;
  effectiveOn?: Day;
  evidenceDocumentID?: string;
}

export type AddressPatch = Pick<Data, "changes"> & Partial<Pick<Data, "companies" | "documents">>;
export type AddressWriteResult = { kind: "saved" } | { kind: "sessionMismatch" | "unavailable" | "conflict" | "externalChange" | "saveFailed" | "recoveryRequired" };
export type AddressWrite = (session: string, prepare: () => Promise<AddressPatch | null>, evidenceID?: string) => Promise<AddressWriteResult>;

function documentInfo(d: Document) {
  return { id: d.id, typeID: d.typeID, name: d.title || d.originalFileName, issueDate: d.issueDate,
    addedOn: d.addedOn, sha256: d.sha256, needsUpdate: d.needsUpdate };
}

type InvalidReason = "companyMissing" | "empty" | "unchanged" | "mode" | "date" | "evidence";
const invalid = (reason: InvalidReason) => ({ kind: "invalid" as const, reason });

function plan(s: Store, request: AddressChangeRequest, id: string) {
  const { session, companyID, mode, evidenceDocumentID } = request;
  if (session !== s.filingSession) return { kind: "sessionMismatch" as const };
  if (s.isLoading || s.loadFailed || s.isImporting) return { kind: "unavailable" as const };
  const company = s.company(companyID);
  if (!company) return invalid("companyMissing");
  const address = request.address.trim();
  if (!address) return invalid("empty");
  const formal = mode === "formal";
  if (!formal && mode !== (company.registeredAddress.trim() ? "correction" : "fill")) return invalid("mode");
  const effectiveOn = formal ? request.effectiveOn : s.today;
  if (!effectiveOn || parseDay(effectiveOn) !== effectiveOn) return invalid("date");

  const pending = s.pendingChanges(companyID).filter(c => c.pending?.field === "registeredAddress")
    .map(c => ({ id: c.id, effectiveOn: c.effectiveOn, address: String(c.pending!.value) }))
    .sort((a, b) => a.effectiveOn.localeCompare(b.effectiveOn));
  const future = effectiveOn > s.today;
  // 多次预约的前值按生效顺序计算。同一天的多条记录按录入顺序处理。
  const prior = future ? pending.filter(c => c.effectiveOn <= effectiveOn).at(-1) : undefined;
  const previousAddress = prior?.address ?? company.registeredAddress;
  if (previousAddress.trim() === address) return invalid("unchanged");

  const evidence = evidenceDocumentID
    ? s.ownedDocuments(ref("company", companyID)).find(d => d.id === evidenceDocumentID)
    : undefined;
  if (evidenceDocumentID && (!evidence?.filePath || s.fileMissing(evidence))) return invalid("evidence");

  const change: ChangeRecord = {
    id, companyID, kind: "addressChange", effectiveOn, recordedOn: s.today,
    summary: mode === "fill" ? `注册地址填写为“${address}”` : future ? `注册地址改为“${address}”` :
      `注册地址由“${previousAddress}”改为“${address}”`,
    ...(!formal && { correction: true }),
    ...(future && { pending: { field: "registeredAddress" as const, value: address } }),
    ...(evidence && { evidenceDocumentID: evidence.id }),
  };
  const events = formal ? s.eventRules("addressChange", company, effectiveOn).map(([rule, due]) => ({
    ruleID: rule.id, name: rule.name, due, key: obligationKey(rule.id, companyID, due) + "|" + id,
  })) : [];
  const documents = formal ? s.affectedDocuments("addressChange", companyID).map(documentInfo)
    .sort((a, b) => a.id.localeCompare(b.id)) : [];
  return { kind: "ready" as const, preview: {
    mode, companyID, companyName: company.name, companyStatus: company.status, currentAddress: company.registeredAddress,
    previousAddress, address, change, pending, events, documents, evidence: evidence && documentInfo(evidence),
  } };
}

type Preview = Extract<ReturnType<typeof plan>, { kind: "ready" }>["preview"];

export interface UndoAddressChangeRequest { session: string; changeID: string }

/** 对变更和被标记后的文档记录做内容比对。按字段名和文件 ID 排序，允许 JSON 重排。
 * 不把文档正文、联系方式或整份文档记录复制到变更历史。 */
async function fingerprint(change: ChangeRecord, before: string, after: string, marked: Document[]) {
  const { addressUndo, appliedOn, ...original } = change;
  const documents = marked.map(normDocument).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const text = JSON.stringify({ original, before, after, documents }, (_, value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]));
  });
  return sha256Bytes(new TextEncoder().encode(text));
}

async function apply(s: Store, p: Preview): Promise<AddressPatch | null> {
  const { companies, documents, changes } = s.data;
  const ids = p.documents.filter(d => !d.needsUpdate).map(d => d.id);
  const mark = new Set(ids);
  // 重复的标识不能作为跨重启撤销的定位依据。
  if (companies.filter(c => c.id === p.companyID).length !== 1 || mark.size !== ids.length) return null;
  const marked = documents.filter(d => mark.has(d.id)).map(d => ({ ...d, needsUpdate: true }));
  if (marked.length !== ids.length) return null;
  const addressUndo: AddressUndo = {
    version: 1, before: p.currentAddress, after: p.address, markedDocumentIDs: ids,
    fingerprint: await fingerprint(p.change, p.currentAddress, p.address, marked),
  };
  const patch: AddressPatch = { changes: [...changes, { ...p.change, addressUndo }] };
  if (!p.change.pending) {
    patch.companies = companies.map(c => c.id === p.companyID ? { ...c, registeredAddress: p.address } : c);
  }
  if (mark.size) {
    const updated = new Map(marked.map(d => [d.id, d]));
    patch.documents = documents.map(d => updated.get(d.id) ?? d);
  }
  return patch;
}

/** 同一次跨日加载可批量生效多条预约，实际顺序按生效日、再按录入顺序。 */
function hasLaterAddress(change: ChangeRecord, other: ChangeRecord, enteredLater: boolean) {
  if (change.appliedOn && other.appliedOn) {
    if (change.appliedOn !== other.appliedOn) return other.appliedOn > change.appliedOn;
    if (change.effectiveOn !== other.effectiveOn) return other.effectiveOn > change.effectiveOn;
  }
  if (!change.pending && other.appliedOn && other.appliedOn > change.recordedOn) return true;
  return enteredLater;
}

/** 只撤销这笔记录、地址和本次新增的文件标记。无法证明前值时保留现有资料。 */
async function reverse(s: Store, id: string): Promise<AddressPatch | null> {
  const { changes, companies, documents, records } = s.data;
  const index = changes.findIndex(c => c.id === id);
  const change = changes[index], undo = change?.addressUndo;
  if (!id || !undo || undo.version !== 1 || change.kind !== "addressChange" || !change.companyID ||
    changes.some((c, i) => i !== index && c.id === id) || typeof undo.before !== "string" || typeof undo.after !== "string" ||
    !Array.isArray(undo.markedDocumentIDs) || undo.markedDocumentIDs.some(key => typeof key !== "string" || !key)) return null;
  const companyID = change.companyID;
  const owners = companies.filter(c => c.id === companyID);
  if (owners.length !== 1) return null;
  const scheduled = !!change.pending;
  if (scheduled && (change.pending?.field !== "registeredAddress" || change.pending.value !== undo.after)) return null;
  if (change.appliedOn !== undefined || undo.applied !== undefined) {
    if (!scheduled || !undo.applied || typeof undo.applied.before !== "string" ||
      typeof change.appliedOn !== "string" || change.appliedOn !== undo.applied.on ||
      parseDay(change.appliedOn) !== change.appliedOn || change.appliedOn < change.effectiveOn || change.appliedOn > s.today) return null;
  }
  const waiting = scheduled && !change.appliedOn;
  if (waiting ? change.effectiveOn <= s.today : owners[0].registeredAddress !== undo.after) return null;
  if (records.some(r => r.changeID === id || r.key.endsWith("|" + id))) return null;

  const mark = new Set(undo.markedDocumentIDs);
  const marked = documents.filter(d => mark.has(d.id));
  if (mark.size !== undo.markedDocumentIDs.length || marked.length !== mark.size ||
    marked.some(d => !d.needsUpdate || d.owner.kind !== "company" || d.owner.id !== companyID)) return null;
  const laterKinds = new Set<ChangeRecord["kind"]>();
  for (const [i, c] of changes.entries()) {
    if (i === index || c.companyID !== companyID) continue;
    if (c.kind === "addressChange" && hasLaterAddress(change, c, i > index)) return null;
    // 另一笔变更也可能要求同一文件更新，不能随本次撤销清掉该标记。
    if (mark.size && i > index && !c.correction && !c.backfill) laterKinds.add(c.kind);
  }
  for (const kind of laterKinds) if (s.affectedDocuments(kind, companyID).some(d => mark.has(d.id))) return null;
  if (await fingerprint(change, undo.before, undo.after, marked) !== undo.fingerprint) return null;

  const patch: AddressPatch = { changes: changes.filter(c => c.id !== id) };
  if (!waiting) {
    const previous = undo.applied?.before ?? undo.before;
    patch.companies = companies.map(c => c.id === companyID ? { ...c, registeredAddress: previous } : c);
  }
  if (mark.size) patch.documents = documents.map(d => mark.has(d.id) ? { ...d, needsUpdate: false } : d);
  return patch;
}

export async function undoAddressChange(s: Store, { session, changeID }: UndoAddressChangeRequest, write: AddressWrite) {
  const result = await write(session, () => reverse(s, changeID));
  return result.kind === "saved" ? { kind: "undone" as const } : result;
}

export function previewAddressChange(s: Store, input: AddressChangeRequest, write: AddressWrite) {
  const request = { ...input };
  const result = plan(s, request, uuid());
  if (result.kind !== "ready") return result;
  const p = freeze(result.preview, true);
  let consumed = false;
  const confirm = async () => {
    const outcome = await write(request.session, async () => {
      if (consumed || s.data.changes.some(c => c.id === p.change.id)) return null;
      const now = plan(s, request, p.change.id);
      // 两边都由 plan 以固定字段顺序生成，只核对这次操作的依据和影响。
      if (now.kind !== "ready" || JSON.stringify(now.preview) !== JSON.stringify(p)) return null;
      return apply(s, p);
    }, request.evidenceDocumentID);
    if (outcome.kind !== "saved") return outcome;
    consumed = true;
    const undo = () => undoAddressChange(s, { session: request.session, changeID: p.change.id }, write);
    return { kind: "saved" as const, changeID: p.change.id, undo };
  };
  return { kind: "ready" as const, preview: p, confirm };
}
