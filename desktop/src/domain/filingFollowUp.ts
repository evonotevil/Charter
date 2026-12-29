import * as D from "./day";
import type { Obligation } from "./engine";
import { isHandedOff, type ObligationRecord, type Party } from "./models";

/** 5.x 的 nudged 只说明复制过催办文字。只有手动确认的交办日期或 sent 日志可作为跟进起点。 */
export function lastConfirmedContact(record?: ObligationRecord): D.Day | undefined {
  if (!record || !isHandedOff(record.status)) return undefined;
  const day = record.handedOffOn;
  if (typeof day === "string" && D.parseDay(day) === day) return day;
  // 兼容只有历史日志的档案，退回前的联系不计入新一轮。
  const log = record.log ?? [];
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.action === "reverted") break;
    if (entry.action === "sent" && Number.isFinite(Date.parse(entry.at))) return D.dayOfStamp(entry.at);
  }
  return undefined;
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
