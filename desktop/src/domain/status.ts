// beta.30 · 状态字典（Figma Foundations 规范 13 / 规范 3）：相对天数和状态标签只在这里定义，各页面从这里取。
export type StatusKind = "bad" | "warn" | "neutral";

/** 相对天数：逾期 9 天 / 今天到期 / 明天到期 / 15 天后（数字和“天”之间有空格）。 */
export function relativeDue(daysLeft: number): string {
  if (daysLeft < 0) return `逾期 ${-daysLeft} 天`;
  if (daysLeft === 0) return "今天到期";
  if (daysLeft === 1) return "明天到期";
  return `${daysLeft} 天后`;
}

/** 到期类标签的语气：逾期红、今天和 30 天内琥珀、其余中性。 */
export function dueKind(daysLeft: number, soonDays = 30): StatusKind {
  return daysLeft < 0 ? "bad" : daysLeft <= soonDays ? "warn" : "neutral";
}

export const dueStatus = (daysLeft: number, soonDays = 30) => ({ text: relativeDue(daysLeft), kind: dueKind(daysLeft, soonDays) });
