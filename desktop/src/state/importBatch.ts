// 只读预检已保存的本机导入草稿。提交必须显式指定行，不能按位置或文件名猜测。
import { reviewImportRows, type ImportIssue } from "../domain/importReview";
import { inboxImportExtensions } from "../domain/importFormats";
import { emptyArchive, ref, type Company, type InboxItem } from "../domain/models";
import { extname, platform } from "../platform/platform";
import { sha256File } from "../services/hash";
import { comparablePath, inboxLinksForImport } from "./lifecycle";
import { ImportCommitError, type ArchiveRequest, type ImportItem, type PendingImport, type Store } from "./store";

type Issue = ImportIssue | "missing" | "unreadable" | "empty" | "unsupported" | "duplicatePath"
  | "alreadyArchived" | "ambiguousInbox" | "sourceChanged";
interface ReviewRow {
  id: string;
  state: "ready" | "review" | "excluded";
  issues: Issue[];
}
interface Source { row: ImportItem; sha256: string; inbox?: InboxItem }

function afterImport(draft: PendingImport, selected: Set<string>, created: Map<string, Company>): PendingImport | null {
  const rows = draft.rows.filter(row => !selected.has(row.id)).map(row => {
    const company = row.newCompanyKey && created.get(row.newCompanyKey);
    return company ? { ...row, newCompanyKey: undefined, owner: ref("company", company.id) } : row;
  });
  return rows.length ? { ...draft, savedAt: Date.now(), rows, drafts: draft.drafts.filter(d => !created.has(d.key)) } : null;
}

function toRequests(s: Store, draft: PendingImport, chosen: Source[]) {
  const created = new Map<string, Company>();
  const drafts = new Map(draft.drafts.map(d => [d.key, d]));
  const requests: ArchiveRequest[] = chosen.map(({ row, inbox, sha256 }) => {
    let owner = row.owner!;
    if (row.newCompanyKey) {
      const d = drafts.get(row.newCompanyKey)!;
      if (!created.has(d.key)) {
        const c = s.newCompanyDraft(d.name.trim(), d.jurisdiction);
        created.set(d.key, { ...c, registrationNumber: d.registrationNumber ?? "",
          incorporationDate: d.incorporationDate, archive: emptyArchive() });
      }
      owner = ref("company", created.get(d.key)!.id);
    }
    const typeID = row.typeID!;
    return {
      path: row.path, owner, typeID, issued: row.issueDate, expiry: row.expiryDate, keepBoth: row.keepBoth,
      source: inbox?.sourcePath, originalFileName: inbox?.fileName, sha256,
      links: inboxLinksForImport(s, inbox, typeID, owner),
    };
  });
  return { requests, created };
}

export async function prepareImportBatch(s: Store, { session }: { session: string }) {
  if (session !== s.filingSession) return { kind: "sessionMismatch" as const };
  if (s.isImporting || s.isLoading || s.loadFailed) return { kind: "unavailable" as const };
  const live = s.pendingImport;
  if (!live) return { kind: "empty" as const };
  const folder = s.folder, data = s.data, today = s.today;
  const draft = structuredClone(live), original = JSON.stringify(draft);
  const current = (deep = true) => s.folder === folder && s.data === data && s.today === today && s.filingSession === session &&
    s.pendingImport === live && (!deep || JSON.stringify(live) === original);
  const gate = () => {
    if (session !== s.filingSession) return { kind: "sessionMismatch" as const };
    if (s.isImporting || s.isLoading || s.loadFailed || s.unsaved.size) return { kind: "unavailable" as const };
    if (!current()) return { kind: "conflict" as const };
  };
  const context = draft.context;
  if (context) {
    if ((context.kind !== "group" && context.kind !== "company") || !context.id) return { kind: "invalidScope" as const };
    const entries = context.kind === "group" ? data.groups : data.companies;
    if (entries.filter(e => e.id === context.id).length !== 1) return { kind: "invalidScope" as const };
  }

  await s.flushWrites();
  const unavailable = gate();
  if (unavailable) return unavailable;
  const sources = new Map<string, Source>(), rows: ReviewRow[] = [];
  const byPath = new Map<string, InboxItem | null>(), inboxIDs = new Set<string>();
  const duplicateInboxIDs = new Set<string>();
  for (const item of data.inbox) {
    const key = comparablePath(folder.abs(item.path));
    byPath.set(key, byPath.has(key) ? null : item);
    if (inboxIDs.has(item.id)) duplicateInboxIDs.add(item.id);
    inboxIDs.add(item.id);
  }
  const archived = new Set(data.documents.map(d => d.id));
  for (const entry of data.trash) if (entry.document) archived.add(entry.document.id);
  const paths = new Map<string, number>(), ids = new Map<string, number>();
  for (const row of draft.rows) {
    if (row.include && typeof row.path === "string") {
      const key = comparablePath(row.path);
      paths.set(key, (paths.get(key) ?? 0) + 1);
    }
    if (row.archiveID) ids.set(row.archiveID, (ids.get(row.archiveID) ?? 0) + 1);
  }
  const checks = reviewImportRows(data, draft);
  for (const [i, row] of draft.rows.entries()) {
    const { id, include, path, archiveID } = row;
    const issues: Issue[] = checks[i].issues;
    if (include && !issues.length) {
      if (typeof archiveID !== "string" || !archiveID.trim() || archived.has(archiveID) || ids.get(archiveID) !== 1) issues.push("alreadyArchived");
      if (typeof path !== "string" || !path.trim() || path.includes("\0")) issues.push("missing");
      else if (!inboxImportExtensions.includes(extname(path).toLowerCase())) issues.push("unsupported");
      else if (paths.get(comparablePath(path)) !== 1) issues.push("duplicatePath");
    }
    if (!issues.length) {
      const inbox = byPath.get(comparablePath(path));
      if (inbox === null || (inbox && duplicateInboxIDs.has(inbox.id))) issues.push("ambiguousInbox");
      else try {
        const stat = await platform().stat(path);
        if (stat.error || stat.isDir) issues.push("unreadable");
        else if (!stat.exists) issues.push("missing");
        else if (!stat.size) issues.push("empty");
        else {
          const sha256 = await sha256File(path);
          if (inbox?.sha256 && inbox.sha256 !== sha256) issues.push("sourceChanged");
          else sources.set(id, { row, sha256, inbox });
        }
      } catch { issues.push("unreadable"); }
      if (s.filingSession !== session) return { kind: "sessionMismatch" as const };
      if (!current(false)) return { kind: "conflict" as const };
    }
    rows.push({ id, state: !include ? "excluded" : issues.length ? "review" : "ready", issues });
  }
  const stale = gate();
  if (stale) return stale;
  const confirm = async (rowIDs: readonly string[]) => {
    const blocked = gate();
    if (blocked) return blocked;
    const selected = new Set(rowIDs);
    if (!selected.size || selected.size !== rowIDs.length || rowIDs.some(id => !sources.has(id))) {
      return { kind: "invalidSelection" as const };
    }
    // 依原始行顺序建立版本关系，不能因点击选择的顺序改变哪一份是现行文件。
    const chosen = [...sources.values()].filter(x => selected.has(x.row.id));
    const { requests, created } = toRequests(s, draft, chosen);
    const remaining = afterImport(draft, selected, created);
    try {
      const result = await s.archiveBatch(requests, [...created.values()], {
        removeInboxIDs: chosen.flatMap(x => x.inbox ? [x.inbox.id] : []),
        review: { current, remaining, documentIDs: chosen.map(x => x.row.archiveID!), groupID: context?.kind === "group" ? context.id : undefined },
      });
      return { kind: "saved" as const, archived: result.map((doc, i) => ({ rowID: chosen[i].row.id, documentID: doc.id })),
        createdCompanyIDs: [...created.values()].map(c => c.id), remaining: remaining?.rows.length ?? 0 };
    } catch (e) {
      if (session !== s.filingSession) return { kind: "sessionMismatch" as const };
      if (s.loadFailed) return { kind: "recoveryRequired" as const };
      return { kind: e instanceof ImportCommitError ? e.code : "saveFailed" as const };
    }
  };
  return { kind: "ready" as const, batchID: draft.batchID!, rows, confirm };
}
