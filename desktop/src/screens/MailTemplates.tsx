import React, { useRef, useState } from "react";
import { uuid, type MailTemplate } from "../domain/models";
import { fromParts, mailTokens, renderMail, templatesOf, toParts } from "../domain/mailTemplate";
import { MailTextEditor } from "./MailTextEditor";
import { useApp } from "../state/hooks";
import { ActionMenu, Button, Segmented, TextField, divider, item, tabPanelProps } from "../ui/kit";
import { PaneHeader } from "./Settings";

const tagOpts: [string, string][] = mailTokens.map((k) => [k, k]);
const tagLabel = (t: string) => t === "br" ? "换行" : t;
const tagIcon = (t: string) => t === "br" ? "arrow.turn.down.left" : t === "截止日" ? "calendar" : t === "公司名" ? "building.2" : t === "联系人" ? "person.crop.circle" : undefined;
const sample = { 联系人: "Hi James,", 公司名: "Harbor Crest Investments Ltd", 申报事项: "政府年费", 截止日: "2026年11月30日", 剩余天数: "21", 中介名称: "Tortola Agents Ltd", 缺件清单: "董事名册、章程", 法域: "英属维尔京群岛" };

/** 5.6 设置 › 邮件模板：固定标签 + 自由文本，像水印那样组合。 */
export function MailTemplateSettings() {
  const { store } = useApp();
  const s = store.data.settings;
  const list = templatesOf(s);
  const [selID, setSelID] = useState<string | undefined>(list[0]?.id);
  const t = list.find((x) => x.id === selID) ?? list[0];
  const bodyRef = useRef<HTMLTextAreaElement | null>(null);
  const [focus, setFocus] = useState<"subject" | "body">("body");
  const save = (fn: (l: MailTemplate[]) => MailTemplate[]) => store.saveSettings((x) => { x.mailTemplates = fn(templatesOf(x).map((y) => ({ ...y }))); });
  const patch = (p: Partial<MailTemplate>) => save((l) => l.map((y) => (y.id === t.id ? { ...y, ...p } : y)));
  const insert = (tok: string) => {
    const tag = `{${tok}}`;
    if (focus === "subject") { patch({ subject: t.subject + tag }); return; }
    const el = document.querySelector<HTMLTextAreaElement>(".mt-body textarea");
    const at = el ? el.selectionStart : t.body.length;
    patch({ body: t.body.slice(0, at) + tag + t.body.slice(at) });
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = at + tag.length; } });
  };
  const add = () => { const n: MailTemplate = { id: uuid(), name: "新模板", subject: "{公司名} {申报事项}", body: "{联系人}\n\n\n\n{我的署名}" }; save((l) => [...l, n]); setSelID(n.id); };
  const remove = () => { if (list.length <= 1) return; save((l) => l.filter((y) => y.id !== t.id)); setSelID(list.find((y) => y.id !== t.id)?.id); };
  const duplicate = () => { const n: MailTemplate = { ...t, id: uuid(), name: `${t.name} 副本` }; save((l) => [...l, n]); setSelID(n.id); };
  if (!t) return null;
  return (
    <div className="col gap16">
      <PaneHeader title="邮件模板" detail="申报日历里的邮件按模板生成。字段会换成对应公司的实际内容。"><Button kind="primary" icon="plus" onClick={add}>新建模板</Button></PaneHeader>
      {/* beta.13 方案 A：顶部分段切换模板，编辑区一张卡，署名放卡片下方 */}
      <div className="row gap8 mt-switch">
        <Segmented ariaLabel="模板" panelID="mail-tpl" value={t.id} onChange={setSelID} options={list.map((x) => [x.id, <>{x.name}{x.id === (s.defaultMailTemplateID ?? list[0].id) ? <span className="seg-default">默认</span> : null}</>] as [string, React.ReactNode])} />
      </div>
      <div className="s4-card mt-card" {...tabPanelProps("mail-tpl", list.map((x) => [x.id, 0] as [string, number]), t.id)}>
        <div className="col gap12">
          <div className="col gap6"><div className="row u-min-height-28px"><span className="t-label muted">名称</span><span className="spacer" />
            <ActionMenu icon="ellipsis" ariaLabel="模板操作" align="end" showsChevron={false} kind="quiet" size="small" entries={[
              ...(t.id !== (s.defaultMailTemplateID ?? list[0].id) ? [item("设为默认", "checkmark", () => store.saveSettings((x) => { x.defaultMailTemplateID = t.id; }))] : []),
              item("复制一份", "doc.on.doc", duplicate),
              ...(list.length > 1 ? [divider, item("删除模板", "trash", remove, { destructive: true })] : []),
            ]} /></div>
            <TextField value={t.name} onChange={(v) => patch({ name: v })} ariaLabel="模板名称" /></div>
          <div className="col gap6"><span className="t-label muted">主题</span>
            <MailTextEditor key={t.id + "s"} singleLine ariaLabel="邮件主题" value={t.subject} onChange={(v) => patch({ subject: v })} tags={["公司名", "申报事项", "截止日", "缺件清单"]} /></div>
          <div className="col gap6"><span className="t-label muted">正文</span>
            <MailTextEditor key={t.id + "b"} ariaLabel="邮件正文" value={t.body} onChange={(v) => patch({ body: v })} tags={mailTokens} placeholder="直接输入正文，回车换行；需要变量时点下面的标签插入。" /></div>
          <div className="col gap6"><span className="t-label muted">预览</span><pre className="mt-preview">{renderMail(t, { ...sample, 我的署名: s.mailSignature ?? "" })}</pre></div>
        </div>
      </div>
      <label className="row gap12 mt-sign"><span className="t-label muted u-flex-none">我的署名（所有模板共用）</span><TextField value={s.mailSignature ?? ""} onChange={(v) => store.saveSettings((x) => { x.mailSignature = v; })} placeholder="例如：Pedro / 法务部" /></label>
    </div>
  );
}
