import { documentLabel, ref, sameRef, type Company, type Document, type PacketTemplate } from "../domain/models";
import { platform } from "../platform/platform";
import type { Store } from "../state/store";
import { safeEntryName } from "./backup";
import { packetExtraItem, packetItemID, packetItems, packetProblem, packetSkipped } from "./packets";

export interface PacketSelectionOptions {
  extraDocumentIDs?: readonly string[];
  excludeDocumentIDs?: readonly string[];
  /** 主动放入过期、需更新或不满足时效要求的文件时仍保留提醒。 */
  includeDocumentIDs?: readonly string[];
}

const invalid = (reason: string) => ({ kind: "invalid" as const, reason });
const validID = (id: string) => typeof id === "string" && !!id.trim();

/** 只改这次生成的清单行。模板决定的个人证件不可通过临时添加扩大范围。 */
export function selectPacketItems(s: Store, company: Company, template: PacketTemplate, options: PacketSelectionOptions = {}) {
  const { extraDocumentIDs = [], excludeDocumentIDs = [], includeDocumentIDs = [] } = options;
  if (!validID(company.id) || s.data.companies.filter(c => c.id === company.id).length !== 1) {
    return invalid("无法唯一确定公司，请重新选择。");
  }
  for (const ids of [extraDocumentIDs, excludeDocumentIDs, includeDocumentIDs, template.categories]) {
    if (ids.some(id => !validID(id)) || new Set(ids).size !== ids.length) return invalid("清单中有空白或重复的标识，请重新选择。");
  }
  const include = new Set(includeDocumentIDs), exclude = new Set(excludeDocumentIDs);
  if (includeDocumentIDs.some(id => exclude.has(id))) return invalid("同一份文件不能同时放入和排除。");

  // 只拦截本次涉及的重复 ID，避免其他公司的坏记录影响当前工作。
  const documents = new Map<string, Document | undefined>();
  for (const d of s.data.documents) documents.set(d.id, documents.has(d.id) ? undefined : d);
  const owner = ref("company", company.id);
  const items = packetItems(template, company, s);
  for (const id of extraDocumentIDs) {
    const doc = documents.get(id);
    if (!doc || doc.supersededBy || !sameRef(doc.owner, owner)) return invalid("临时文件必须是本公司的现行档案。");
    const type = s.docType(doc.typeID);
    const item = packetExtraItem(doc, company, s, documentLabel(doc, type?.name));
    item.problem = packetProblem(doc, template, s);
    item.included = !item.problem;
    if (type?.validity === "monthsAfterIssue") item.maxAgeMonths = template.maxAgeMonths;
    items.push(item);
  }

  const rows = new Set<string>(), selected = new Set<string>(), paths = new Set<string>();
  const os = platform().os;
  for (const item of items) {
    const row = packetItemID(item);
    if (rows.has(row)) return invalid("文件包清单项的标识重复，请核对模板和所选文件。");
    rows.add(row);
    if (item.isPersonal && (!item.ownerID?.trim() || s.data.people.filter(p => p.id === item.ownerID).length !== 1)) {
      return invalid("无法唯一确定证件所属的董事。");
    }
    const doc = item.document;
    if (!doc) continue;
    if (!validID(doc.id) || documents.get(doc.id) !== doc || selected.has(doc.id)) return invalid("文件记录重复或不可用。");
    selected.add(doc.id);
    const expected = item.isPersonal ? ref("person", item.ownerID!) : owner;
    const type = s.docType(doc.typeID);
    if (!type || s.data.library.documentTypes.filter(t => t.id === doc.typeID).length !== 1) return invalid("无法唯一确定文件类型。");
    if (!sameRef(doc.owner, expected) || type.owner !== expected.kind) return invalid("文件类型与归属不匹配。");
    if (typeof doc.filePath !== "string" || !doc.filePath.startsWith("files/") || !safeEntryName(doc.filePath, os)) {
      return invalid("文件路径无效，请核对归档位置。");
    }
    const path = os === "windows" || os === "mac" ? doc.filePath.toLowerCase() : doc.filePath;
    if (paths.has(path)) return invalid("多条记录指向同一份原件，请核对档案。");
    paths.add(path);
    if (include.has(doc.id)) {
      if (s.fileMissing(doc)) return invalid("所选文件的原件不可用，请先找回文件。");
      item.included = true;
    }
    if (exclude.has(doc.id)) item.included = false;
  }
  if ([...include, ...exclude].some(id => !selected.has(id))) return invalid("文件已不在本次清单中，请重新选择。");
  return { kind: "selected" as const, items, skipped: packetSkipped(template, company, s) };
}
