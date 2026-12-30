import type { Store } from "../state/store";
import * as D from "./day";
import type { Obligation } from "./engine";
import { handoffText, messageText } from "./filingText";
import { defaultTemplate, renderMail } from "./mailTemplate";
import { archiveItemName, hasFile } from "./models";

/** 单件沿用到期详情的默认邮件模板。合并邮件没有唯一的公司和截止日，逐项列出后统一署名。 */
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
  const missing = s.archive(o.company)
    .filter(i => i.custody !== "na" && !hasFile(i.state))
    .map(archiveItemName).join("、");
  return renderMail(defaultTemplate(settings), {
    联系人: hello,
    公司名: o.company.name,
    申报事项: o.rule.name,
    截止日: D.long(o.due),
    剩余天数: String(Math.max(0, D.daysBetween(s.today, o.due))),
    中介名称: recipient.partyName,
    缺件清单: missing || "无",
    法域: s.jurisdictionName(o.company.jurisdiction),
    我的署名: signature,
  });
}
