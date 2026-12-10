import type { MailTemplate, SharedSettings } from "./models";

/** 可插入的固定标签（和水印的固定标签一样，点一下插进光标处）。 */
export const mailTokens = ["联系人", "公司名", "申报事项", "截止日", "剩余天数", "中介名称", "缺件清单", "法域", "我的署名"] as const;
export type MailToken = (typeof mailTokens)[number];

export const builtInTemplates: MailTemplate[] = [
  { id: "builtin.annual", name: "年审提醒", subject: "{公司名} {申报事项}", body: "{联系人}\n\n{公司名} 的{申报事项}将于 {截止日} 截止。麻烦确认所需材料和时间安排，谢谢。\n\n{我的署名}" },
  { id: "builtin.missing", name: "缺件催办", subject: "{公司名}：还缺 {缺件清单}", body: "{联系人}\n\n{公司名} 的{申报事项}将于 {截止日} 截止（还有 {剩余天数} 天）。目前还缺：{缺件清单}。方便的话请尽快提供，谢谢。\n\n{我的署名}" },
];

export function templatesOf(s: SharedSettings): MailTemplate[] { return s.mailTemplates?.length ? s.mailTemplates : builtInTemplates; }
export function defaultTemplate(s: SharedSettings): MailTemplate { const all = templatesOf(s); return all.find((t) => t.id === s.defaultMailTemplateID) ?? all[0]; }

export function renderMail(t: MailTemplate, v: Partial<Record<MailToken, string>>): string {
  const fill = (x: string) => x.replace(/\{([^{}]+)\}/g, (m, k) => (k in v ? (v as any)[k] ?? "" : m)).replace(/\n{3,}/g, "\n\n").trim();
  return `主题：${fill(t.subject)}\n\n${fill(t.body)}`;
}

export type MailPart = { kind: "tag"; tag: string } | { kind: "text"; text: string };
/** 模板字符串 ↔ 标签片段。换行记为 tag "br"。 */
export function toParts(t: string): MailPart[] {
  const out: MailPart[] = [];
  const re = /\{([^{}]+)\}|\n/g; let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const txt = t.slice(last, m.index); if (txt.trim()) out.push({ kind: "text", text: txt.trim() });
    out.push(m[0] === "\n" ? { kind: "tag", tag: "br" } : { kind: "tag", tag: m[1] });
    last = m.index + m[0].length;
  }
  const tail = t.slice(last); if (tail.trim()) out.push({ kind: "text", text: tail.trim() });
  return out;
}
export function fromParts(p: MailPart[]): string {
  // 相邻两个标签之间补一个空格（例如主题「{公司名} {申报事项}」）。
  return p.map((x, i) => {
    const s = x.kind === "text" ? x.text : x.tag === "br" ? "\n" : `{${x.tag}}`;
    const prev = p[i - 1];
    return prev && prev.kind === "tag" && prev.tag !== "br" && x.kind === "tag" && x.tag !== "br" ? " " + s : s;
  }).join("");
}
