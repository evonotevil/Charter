import type { Store } from "../state/store";
import * as D from "./day";
import type { Obligation } from "./engine";
import { handoffText, messageText } from "./filingText";
import { defaultTemplate, renderMail } from "./mailTemplate";
import { archiveItemName, hasFile } from "./models";

// 仅用于已确认联系后的单件邮件，不改变用户设置中的默认交办模板。
const followUpMail = {
  id: "builtin.filing-follow-up", name: "申报跟进",
  subject: "跟进：{公司名} {申报事项}",
  body: "{联系人}\n\n想跟进一下{公司名}的{申报事项}（截止日为{截止日}）。请问目前进展如何？如需我补充材料，请告诉我。\n\n办妥后请把回执发给我，谢谢。\n\n{我的署名}",
};

/** 单件首次交办沿用默认模板，跟进使用专用文案。合并邮件逐项列出后统一署名。 */
export function filingDraftText(
  s: Store,
  recipient: { contactName: string; partyName: string },
  obligations: readonly Obligation[],
  followUp: boolean,
  channel: "email" | "message",
): string {
  if (channel === "message") return messageText(obligations, followUp);
  const { settings } = s.data;
  const signature = settings.mailSignature?.trim() ?? "";
  if (obligations.length !== 1) {
    const text = handoffText(recipient, obligations, followUp);
    return signature ? `${text}\n\n${signature}` : text;
  }

  const [o] = obligations;
  const name = recipient.contactName?.trim();
  const hello = !name ? "您好：" : /[A-Za-z]/.test(name) ? `Hi ${name.split(" ")[0]},` : `${name}，您好：`;
  const fields = {
    联系人: hello, 公司名: o.company.name, 申报事项: o.rule.name, 截止日: D.long(o.due), 我的署名: signature,
  };
  if (followUp) return renderMail(followUpMail, fields);
  const missing = s.archive(o.company)
    .filter(i => i.custody !== "na" && !hasFile(i.state))
    .map(archiveItemName).join("、");
  return renderMail(defaultTemplate(settings), {
    ...fields,
    剩余天数: String(Math.max(0, D.daysBetween(s.today, o.due))),
    中介名称: recipient.partyName,
    缺件清单: missing || "无",
    法域: s.jurisdictionName(o.company.jurisdiction),
  });
}
