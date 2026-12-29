// 注册地址预览和确认共享同一份输入。只保存现有 v1 的公司、变更记录和文件标记。
import { freeze } from "immer";
import { parseDay, type Day } from "../domain/day";
import { obligationKey, ref, uuid, type ChangeRecord, type Document } from "../domain/models";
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
export type AddressWrite = (session: string, prepare: () => AddressPatch | null, evidenceID?: string) => Promise<AddressWriteResult>;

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

function apply(s: Store, p: Preview): AddressPatch {
  const patch: AddressPatch = { changes: [...s.data.changes, p.change] };
  if (!p.change.pending) {
    patch.companies = s.data.companies.map(c => c.id === p.companyID ? { ...c, registeredAddress: p.address } : c);
  }
  const mark = new Set(p.documents.filter(d => !d.needsUpdate).map(d => d.id));
  if (mark.size) patch.documents = s.data.documents.map(d => mark.has(d.id) ? { ...d, needsUpdate: true } : d);
  return patch;
}

/** 仅撤销这笔记录、地址和本次新增的文件标记，保留其他公司及字段的后续编辑。 */
function reverse(s: Store, p: Preview, marked: Map<string, Document>): AddressPatch | null {
  const index = s.data.changes.indexOf(p.change);
  if (index < 0 || s.company(p.companyID)?.registeredAddress !== (p.change.pending ? p.currentAddress : p.address)) return null;
  // 后续变更可能也要求同一文件更新。已经操作过的申报不能变成孤立记录。
  const later = s.data.changes.slice(index + 1).filter(c => c.companyID === p.companyID);
  if (later.some(c => c.kind === "addressChange" || (marked.size && !c.correction && !c.backfill &&
    s.affectedDocuments(c.kind, p.companyID).some(d => marked.has(d.id))))) return null;
  if (s.data.records.some(r => r.changeID === p.change.id || r.key.endsWith("|" + p.change.id))) return null;
  const patch: AddressPatch = { changes: s.data.changes.filter(c => c !== p.change) };
  if (!p.change.pending) {
    patch.companies = s.data.companies.map(c => c.id === p.companyID ? { ...c, registeredAddress: p.currentAddress } : c);
  }
  if (marked.size) {
    const current = new Set(s.data.documents);
    if ([...marked.values()].some(d => !current.has(d))) return null;
    patch.documents = s.data.documents.map(d => marked.has(d.id) ? { ...d, needsUpdate: false } : d);
  }
  return patch;
}

export function previewAddressChange(s: Store, input: AddressChangeRequest, write: AddressWrite) {
  const request = { ...input };
  const result = plan(s, request, uuid());
  if (result.kind !== "ready") return result;
  const p = freeze(result.preview, true);
  let consumed = false;
  const confirm = async () => {
    const marked = new Map<string, Document>();
    const outcome = await write(request.session, () => {
      if (consumed || s.data.changes.some(c => c.id === p.change.id)) return null;
      const now = plan(s, request, p.change.id);
      // 两边都由 plan 以固定字段顺序生成，只核对这次操作的依据和影响。
      if (now.kind !== "ready" || JSON.stringify(now.preview) !== JSON.stringify(p)) return null;
      const patch = apply(s, p);
      patch.documents?.forEach((d, i) => { if (d !== s.data.documents[i]) marked.set(d.id, d); });
      return patch;
    }, request.evidenceDocumentID);
    if (outcome.kind !== "saved") return outcome;
    consumed = true;
    const undo = async () => {
      const result = await write(request.session, () => reverse(s, p, marked));
      return result.kind === "saved" ? { kind: "undone" as const } : result;
    };
    return { kind: "saved" as const, changeID: p.change.id, undo };
  };
  return { kind: "ready" as const, preview: p, confirm };
}
