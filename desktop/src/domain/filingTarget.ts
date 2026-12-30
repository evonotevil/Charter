import { daysLeft, type Obligation } from "./engine";
import type { Day } from "./day";
import type { ObligationRecord } from "./models";

/** 与申报日历一致，空字符串表示不限，0 表示全部日期（含逾期）。 */
export interface FilingFilters {
  group: string;
  company: string;
  party: string;
  range: 90 | 365 | 0;
}

export interface FilingTargetRequest {
  session: string;
  key: string;
  filters: FilingFilters;
}

export interface FilingContext {
  /** 工作区切换或恢复后更换此令牌，即使数据目录相同。 */
  session: string;
  readonly unavailable?: boolean;
  today: Day;
  allObligations: readonly Obligation[];
  openObligations: readonly Obligation[];
  records: readonly ObligationRecord[];
  hasCompany?(id: string): boolean;
  companyIDsForFilter(group: string): ReadonlySet<string> | null;
  responsibleParty(o: Obligation): { id: string } | undefined;
}

export type FilingTargetResult =
  | { kind: "sessionMismatch" }
  | { kind: "unavailable" }
  | { kind: "notFound"; companyID?: string }
  | { kind: "completed"; record: ObligationRecord; obligation?: Obligation }
  | { kind: "notCurrent"; obligation: Obligation; current?: Obligation }
  | { kind: "open"; obligation: Obligation; filters: FilingFilters; originalFilters: FilingFilters; adjusted: (keyof FilingFilters)[] };

/** 先按完整键确认目标，再临时放宽挡住目标的筛选。返回时使用独立的原筛选快照。 */
export function resolveFilingTarget(context: FilingContext, request: FilingTargetRequest): FilingTargetResult {
  if (!context.session || request.session !== context.session) return { kind: "sessionMismatch" };
  if (context.unavailable) return { kind: "unavailable" };
  const { key } = request;
  const obligation = context.allObligations.find(o => o.key === key);
  // 已换证或规则停用后，历史回执可能只存在于落盘记录中。
  const matches = obligation?.record ? [obligation.record] : context.records.filter(r => r.key === key);
  const [record] = matches;
  if (record?.status === "done") return { kind: "completed", record, obligation };
  if (!obligation) {
    // 只用唯一的历史记录指回仍存在的公司，不从外部传入的键拆解公司 ID。
    const companyID = matches.length === 1 ? record.companyID : undefined;
    return companyID && context.hasCompany?.(companyID) ? { kind: "notFound", companyID } : { kind: "notFound" };
  }
  const open = context.openObligations;
  if (!open.some(o => o.key === key)) {
    // 变更事件各自独立。周期申报的当期项仅供另行打开，保留原请求对应的事项。
    const candidates = obligation.rule.schedule.kind === "event" ? [] : open.filter(o =>
      o.company.id === obligation.company.id && o.rule.id === obligation.rule.id && o.rule.schedule.kind !== "event");
    return candidates.length === 1
      ? { kind: "notCurrent", obligation, current: candidates[0] }
      : { kind: "notCurrent", obligation };
  }

  const originalFilters = { ...request.filters };
  const filters = { ...originalFilters };
  const id = obligation.company.id;
  if (filters.group && !context.companyIDsForFilter(filters.group)?.has(id)) filters.group = "";
  if (filters.company && filters.company !== id) filters.company = "";
  if (filters.party && context.responsibleParty(obligation)?.id !== filters.party) filters.party = "";
  const left = daysLeft(obligation, context.today);
  if (filters.range && left > filters.range) filters.range = left <= 365 ? 365 : 0;
  const fields: (keyof FilingFilters)[] = ["group", "company", "party", "range"];
  const adjusted = fields.filter(k => filters[k] !== originalFilters[k]);
  return { kind: "open", obligation, filters, originalFilters, adjusted };
}
