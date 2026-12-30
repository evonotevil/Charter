import * as D from "./day";
import type { Obligation } from "./engine";
import { isHandedOff, type ObligationRecord, type Party } from "./models";

/** 5.x 的 nudged 只说明复制过催办文字。只有手动确认的交办日期或 sent 日志可作为跟进起点。 */
export function lastConfirmedContact(record?: ObligationRecord): D.Day | undefined {
  if (!record || !isHandedOff(record.status)) return undefined;
  const day = record.handedOffOn;
  if (typeof day === "string" && D.parseDay(day) === day) return day;
  // 仅有日志时，补录顺序不等于实际联系顺序。旧 sent 才从确认时刻推算联系日。
  const log = record.log ?? [];
  let latest: D.Day | undefined;
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.action === "reverted") break;
    if (entry.action !== "sent") continue;
    const actual = entry.contactedOn === undefined && Number.isFinite(Date.parse(entry.at))
      ? D.dayOfStamp(entry.at) : entry.contactedOn;
    if (typeof actual === "string" && D.parseDay(actual) === actual && (!latest || actual > latest)) latest = actual;
  }
  return latest;
}

/** 申报跟进沿用 14 天兜底，与文件补件请求的默认间隔独立。 */
export function filingFollowUp(o: Obligation, party: Party | undefined, today: D.Day) {
  const since = lastConfirmedContact(o.record);
  if (!since) return undefined;
  const interval = party?.followUpDays ?? 14;
  let days = Number.isSafeInteger(interval) && interval > 0 ? interval : 14;
  let due = D.parseDay(D.addDays(since, days));
  if (!due) {
    days = 14;
    due = D.parseDay(D.addDays(since, days));
    if (!due) return undefined;
  }
  return { since, days, due, needsFollowUp: due <= today };
}
