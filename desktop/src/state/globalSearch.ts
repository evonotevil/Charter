// 全局搜索只投影允许检索的档案字段。返回对象标识，前端按显式动作导航。
import { freshnessLabel } from "../domain/engine";
import { long } from "../domain/day";
import { documentLabel, isActiveOn, partyKindLabel, refKey } from "../domain/models";
import { createWorkspaceIndex, type SearchEntry, type SearchHit, type SearchKind } from "../domain/workspaceSearch";
import { platform } from "../platform/platform";
import type { Store } from "./store";
import { scopedOpenFilings } from "./filingScope";
import { resolveWorkspaceScope, type WorkspaceRequest } from "./workspaceScope";

export interface WorkspaceSearchRequest extends WorkspaceRequest {
  query: string;
  kinds?: readonly SearchKind[];
  limit?: number;
}

export type SearchNavigation = "open" | "filings" | "missing" | "packet" | "structure";
export type SearchCopyField = "title" | "registrationNumber";
export type WorkspaceHit = SearchHit & {
  session: string;
  group: string | null;
  sameName: boolean;
  ownerKey?: string;
  actions: SearchNavigation[];
  copyFields: SearchCopyField[];
};

type Scope = Extract<ReturnType<typeof resolveWorkspaceScope>, { kind: "ready" }>;
type Entry = SearchEntry & { ownerKey?: string; registrationNumber?: string };
const key = (entry: Pick<SearchEntry, "kind" | "id">) => entry.kind + ":" + entry.id;
const nameKey = (entry: Pick<SearchEntry, "kind" | "title">) =>
  entry.kind + ":" + entry.title.normalize("NFKC").trim().toLowerCase();
const join = (...fields: (string | undefined)[]) => fields.filter(f => typeof f === "string" && f.trim()).join(" · ");

// 旧版有时用邮箱或电话补齐空白的联系人名，不把这种占位值当作姓名检索或展示。
function contactName(name?: string, email?: string, phone?: string) {
  if (typeof name !== "string") return "";
  const label = name.trim();
  if (label.includes("@") || label === email || label === phone || /^[+()\d .-]{6,}$/.test(label)) return "";
  return label;
}

// 先校验全库唯一性，再按品牌和版本过滤。不能因另一份同 ID 记录在范围外就误认目标。
function unique<T extends { id: string }>(items: T[]) {
  const map = new Map<string, T>(), duplicates = new Set<string>();
  for (const item of items) {
    if (typeof item.id !== "string" || !item.id.trim()) continue;
    if (map.has(item.id)) duplicates.add(item.id);
    map.set(item.id, item);
  }
  for (const id of duplicates) map.delete(id);
  return map;
}

function buildCatalog(s: Store, scope: Scope) {
  const { companyIDs } = scope;
  const companies = unique(s.data.companies), people = unique(s.data.people);
  if (companyIDs) for (const id of companies.keys()) if (!companyIDs.has(id)) companies.delete(id);
  const entries: Entry[] = [];
  const brands = new Map<string, string[]>(), officers = new Map<string, string[]>(), roles = new Map<string, Set<string>>();
  const parties = new Set<string>();
  for (const g of unique(s.data.groups).values()) {
    if (scope.group && scope.group !== g.id) continue;
    for (const id of s.companyIDsIn(g)) {
      if (!companies.has(id)) continue;
      if (!brands.has(id)) brands.set(id, []);
      brands.get(id)!.push(g.name);
    }
  }
  const associate = (personID: string, companyID: string) => {
    const company = companies.get(companyID);
    if (!company || !people.has(personID)) return;
    if (!roles.has(personID)) roles.set(personID, new Set());
    roles.get(personID)!.add(company.name);
  };
  for (const a of s.data.appointments) {
    if (!isActiveOn(a, s.today) || !companies.has(a.companyID)) continue;
    const person = people.get(a.personID);
    if (!person) continue;
    associate(a.personID, a.companyID);
    if (!officers.has(a.companyID)) officers.set(a.companyID, []);
    officers.get(a.companyID)!.push(person.name, ...person.aliases);
  }
  for (const h of s.data.holdings) {
    if (!isActiveOn(h, s.today)) continue;
    if (h.holder.kind === "person") associate(h.holder.id, h.companyID);
    if (h.isNominee && h.beneficialOwner?.kind === "person") associate(h.beneficialOwner.id, h.companyID);
  }
  for (const c of companies.values()) {
    if (c.defaultPartyID) parties.add(c.defaultPartyID);
    for (const id of Object.values(c.rulePartyIDs)) parties.add(id);
    const groups = brands.get(c.id) ?? [];
    entries.push({ kind: "company", id: c.id, title: c.name,
      subtitle: join(s.jurisdictionName(c.jurisdiction), c.registrationNumber, groups.join("、")),
      aliases: [...c.aliases, ...c.formerNames], identifiers: [c.registrationNumber], registrationNumber: c.registrationNumber,
      context: [c.jurisdiction, c.entityForm, ...groups, ...(officers.get(c.id) ?? [])] });
  }
  for (const person of people.values()) {
    const related = [...(roles.get(person.id) ?? [])];
    if (companyIDs && !related.length) continue;
    entries.push({ kind: "person", id: person.id, title: person.name,
      subtitle: join(person.aliases[0], related.slice(0, 2).join("、")), aliases: person.aliases, context: related });
  }
  for (const o of scopedOpenFilings(s, companyIDs)) {
    if (o.record?.partyID) parties.add(o.record.partyID);
    // 用完整事项键区分同日变更。改期只影响显示与排序，不会更换键。
    entries.push({ kind: "filing", id: o.key, title: o.rule.name, ownerKey: refKey({ kind: "company", id: o.company.id }),
      subtitle: join(o.company.name, long(o.due) + "截止"), filingDue: o.due,
      aliases: [o.rule.localName], context: [...o.company.aliases, ...o.company.formerNames] });
  }
  for (const p of unique(s.data.parties).values()) {
    if (companyIDs && !parties.has(p.id)) continue;
    const contacts = Array.isArray(p.contacts) && p.contacts.length
      ? p.contacts.map(c => contactName(c?.name, c?.email, c?.phone))
      : [contactName(p.contactName, p.email, p.phone)];
    if (typeof p.name !== "string" || !p.name.trim()) continue;
    entries.push({ kind: "party", id: p.id, title: p.name, subtitle: join(partyKindLabel[p.kind], contacts[0]), context: contacts });
  }
  for (const d of unique(s.data.documents).values()) {
    if (d.supersededBy || !d.owner) continue;
    // 品牌视图只展示该品牌直接拥有的公司档案，不因某人的任职关系带入其证件。
    const owner = d.owner.kind === "company" ? companies.get(d.owner.id) :
      d.owner.kind === "person" && !companyIDs ? people.get(d.owner.id) : undefined;
    if (!owner) continue;
    const type = s.docType(d.typeID);
    const originalFileName = (d.originalFileName ?? "").split(/[\\/]/).pop() ?? "";
    const title = typeof d.title === "string" ? d.title : undefined;
    entries.push({ kind: "document", id: d.id, title: documentLabel({ title, originalFileName }, type?.name),
      ownerKey: refKey(d.owner), subtitle: join(owner.name, type?.name, d.issueDate, freshnessLabel(s.freshness(d))),
      aliases: [originalFileName], context: [type?.category ?? "", ...(type?.localNames ?? []), ...owner.aliases] });
  }
  const names = new Map<string, number>();
  for (const entry of entries) names.set(nameKey(entry), (names.get(nameKey(entry)) ?? 0) + 1);
  return { index: createWorkspaceIndex(entries), byID: new Map(entries.map(e => [key(e), e])), names };
}

// 每个 Store 最多保留一个索引，键入时只查匹配词。档案、日期、品牌或缺源集合变化即重建。
const catalogs = new WeakMap<Store, { deps: unknown[]; catalog: ReturnType<typeof buildCatalog> }>();
function catalogFor(s: Store, scope: Scope) {
  const d = s.data;
  const deps = [scope.session, scope.group, s.today, s.missingFiles, d.companies, d.people, d.parties, d.documents,
    d.appointments, d.holdings, d.groups, d.library, d.records, d.changes];
  const last = catalogs.get(s);
  if (last && last.deps.every((value, index) => value === deps[index])) return last.catalog;
  const catalog = buildCatalog(s, scope);
  catalogs.set(s, { deps, catalog });
  return catalog;
}

export function searchWorkspace(s: Store, request: WorkspaceSearchRequest) {
  const scope = resolveWorkspaceScope(s, request);
  if (scope.kind !== "ready") return scope;
  const { session, group } = scope;
  const hits: WorkspaceHit[] = [];
  if (!request.query.trim()) return { kind: "ready" as const, session, group, total: 0, hits };
  const catalog = catalogFor(s, scope);
  const found = catalog.index.search(request.query, request);
  for (const hit of found.hits) {
    const entry = catalog.byID.get(key(hit))!;
    const actions: SearchNavigation[] = ["open"];
    if (hit.kind === "company") actions.push("filings", "missing", "packet", "structure");
    const copyFields: SearchCopyField[] = ["title"];
    if (entry.registrationNumber?.trim()) copyFields.push("registrationNumber");
    hits.push({ ...hit, session, group, sameName: catalog.names.get(nameKey(hit))! > 1,
      ownerKey: entry.ownerKey, actions, copyFields });
  }
  return { kind: "ready" as const, session, group, total: found.total, hits };
}

/** 档案就绪后可在空闲时调用，首个按键可直接复用索引。不会读文件或打开页面。 */
export function prepareWorkspaceSearch(s: Store, request: WorkspaceRequest) {
  const scope = resolveWorkspaceScope(s, request);
  if (scope.kind !== "ready") return scope;
  catalogFor(s, scope);
  return { kind: "ready" as const };
}

function currentEntry(s: Store, hit: WorkspaceHit) {
  const scope = resolveWorkspaceScope(s, hit);
  if (scope.kind !== "ready") return scope;
  const entry = catalogFor(s, scope).byID.get(key(hit));
  if (!entry) return { kind: "notFound" as const };
  if ((hit.kind === "filing" && hit.key !== entry.id) ||
    entry.title !== hit.title || entry.subtitle !== hit.subtitle || entry.ownerKey !== hit.ownerKey)
    return { kind: "changed" as const };
  return { kind: "ready" as const, entry };
}

/** 默认打开所选对象详情。公司动作只返回入口和目标，不能直接触发导出或写入。 */
export function resolveSearchTarget(s: Store, hit: WorkspaceHit, action: SearchNavigation = "open") {
  const current = currentEntry(s, hit);
  if (current.kind !== "ready") return current;
  const { id, kind } = current.entry;
  const { session, group } = hit;
  if (action !== "open") {
    if (kind !== "company" || !["filings", "missing", "packet", "structure"].includes(action))
      return { kind: "invalidAction" as const };
    return { kind: "ready" as const, session, group, target: { kind: action, companyID: id } };
  }
  if (kind === "filing") return { kind: "ready" as const, session, group, target: { kind: "filing" as const, key: id } };
  return { kind: "ready" as const, session, group, target: { kind, id } };
}

/** 只复制显式选择的可见字段，不读取原件或写入访问历史。 */
export async function copySearchValue(s: Store, hit: WorkspaceHit, field: SearchCopyField) {
  const current = currentEntry(s, hit);
  if (current.kind !== "ready") return current;
  const text = field === "title" ? current.entry.title : field === "registrationNumber" ? current.entry.registrationNumber : undefined;
  if (!text?.trim()) return { kind: "invalidAction" as const };
  try { await platform().copyText(text); }
  catch { return { kind: "copyFailed" as const }; }
  if (currentEntry(s, hit).kind !== "ready") return { kind: "copiedPrevious" as const };
  return { kind: "copied" as const };
}
