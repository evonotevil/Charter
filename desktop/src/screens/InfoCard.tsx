import { Pill } from "../ui/kit";

import { relativeDue } from "../domain/status";
export const leftText = relativeDue;

export function FilingDeadlinePill({ days }: { days: number }) {
  const text = leftText(days);
  if (days < 0) return <Pill text={text} kind="bad" icon="calendar.badge.clock" />;
  if (days <= 30) return <Pill text={text} kind="warn" icon="clock" title={`即将到期 · ${text}`} />;
  return <Pill text={text} />;
}
