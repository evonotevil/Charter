// 只生成交办及催办文字。调用方负责确认联系人，并将同一接收人的事项传入。
import * as D from "./day";
import type { Obligation } from "./engine";
import type { Party } from "./models";

export const obligationMessage = (o: Obligation) => `${o.company.name} 的「${o.rule.name}」${D.long(o.due)}截止，麻烦跟进，办妥后把回执发我。`;

function byDue(list: readonly Obligation[]) {
  if (!list.length) throw new Error("请至少选择一件申报事项。");
  return [...list].sort((a, b) => a.due < b.due ? -1 : a.due > b.due ? 1 : 0);
}

function numberedList(ordered: readonly Obligation[]) {
  return ordered.map((o, i) => `${i + 1}. ${o.company.name}：${o.rule.name}，${D.long(o.due)}截止`).join("\n");
}

export function handoffText(party: Pick<Party, "contactName">, list: readonly Obligation[], nudge = false): string {
  const ordered = byDue(list);
  const first = ordered[0];
  const greeting = party.contactName ? `${party.contactName}，您好：` : "您好：";
  const intro = nudge
    ? list.length === 1 ? "想跟进之前交给您的事项，请问目前进展如何？" : "想跟进之前交给您的以下事项，请问目前进展如何？"
    : list.length === 1 ? "麻烦协助办理以下事项：" : `麻烦协助办理以下 ${list.length} 件事项：`;
  const subject = list.length === 1
    ? `${first.company.name}：${first.rule.name}（${D.short(first.due)}截止）`
    : `${list.length} 件合规事项交办（最早 ${D.short(first.due)} 截止）`;
  return `主题：${nudge ? "跟进：" : ""}${subject}\n\n${greeting}\n\n${intro}\n${numberedList(ordered)}\n\n办妥后请把回执或新文件发给我，谢谢。`;
}

export function messageText(list: readonly Obligation[], nudge = false): string {
  const ordered = byDue(list);
  if (ordered.length === 1) {
    const o = ordered[0];
    return nudge ? `跟进：${o.company.name} 的「${o.rule.name}」${D.long(o.due)}截止，进展如何？办妥后把回执发我。` : obligationMessage(o);
  }
  const intro = nudge ? "想跟进以下事项的进展：" : `麻烦协助办理以下 ${list.length} 件事项，办妥后把回执发我：`;
  return intro + "\n" + numberedList(ordered);
}
