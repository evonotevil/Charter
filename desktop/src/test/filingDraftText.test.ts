import { describe, expect, it } from "vitest";
import { filingDraftText } from "../domain/filingDraftText";
import { handoffText, messageText } from "../domain/filingText";
import { emptyArchive } from "../domain/models";
import { filingFixture } from "./filingFixture";

const recipient = { contactName: "林小姐", partyName: "示例秘书处" };

describe("申报草稿初始文字", () => {
  it("单件首次交办按用户指定的默认模板生成，套用主联系人、改期、缺件和署名等全部标签", async () => {
    const { s } = await filingFixture();
    const type = s.data.library.documentTypes[0];
    s.commit(d => {
      d.settings.mailTemplates = [
        { id: "first", name: "备用", subject: "备用标题", body: "备用文字" },
        { id: "selected", name: "催办", subject: "{法域} / {公司名} / {申报事项}",
          body: "{联系人}\n请{中介名称}跟进，{截止日}截止，剩余{剩余天数}天。缺：{缺件清单}\n\n{我的署名}" },
      ];
      d.settings.defaultMailTemplateID = "selected";
      d.settings.mailSignature = "林 / 法务";
      d.library.documentTypes.push({ ...type, id: "id", name: "证书" }, { ...type, id: "na", name: "不适用文件" });
      d.library.archiveItems = { HK: ["common.receipt", "id", "na"] };
      d.companies[0].archive = { ...emptyArchive(), custody: { na: "na" } };
    });
    await s.flushWrites();
    const annual = s.openObligations.find(o => o.rule.id === "hk.annual-return")!;
    const text = filingDraftText(s, { ...recipient, contactName: "Amy Lin" }, [annual], false, "email");
    expect(text).toBe("主题：香港 / 示例一号有限公司 / 周年申报表\n\nHi Amy,\n请示例秘书处跟进，2026年2月10日截止，剩余9天。缺：证书\n\n林 / 法务");
    const follow = filingDraftText(s, { ...recipient, contactName: "Amy Lin" }, [annual], true, "email");
    expect(follow).toContain("Hi Amy,");
    expect(follow).toContain("2026年2月10日");
    expect(follow).toContain("进展");
    expect(follow).not.toContain("缺：证书");
  });

  it("同一件申报从首次交办到确认联系再到跟进，主题和正文都切换，署名只出现一次", async () => {
    const { s, p } = await filingFixture();
    s.saveSettings(settings => { settings.mailSignature = "  林 / 法务  "; });
    await s.flushWrites();
    const item = s.openObligations.find(o => o.rule.id === "hk.address-change")!;
    const request = { session: s.filingSession, keys: [item.key], channel: "email" as const };
    const first = s.filingDrafts.open({ ...request, purpose: "handoff" });
    if (first.kind !== "ready") throw new Error(first.kind);
    expect(first.draft.text).toContain("麻烦确认所需材料和时间安排");
    expect((await s.confirmFilingContact(first.draft)).kind).toBe("recorded");
    const next = s.filingDrafts.open({ ...request, purpose: "followUp" });
    if (next.kind !== "ready") throw new Error(next.kind);
    const { text } = next.draft;
    expect(text).not.toBe(first.draft.text);
    expect(text).toMatch(/^主题：跟进/);
    expect(text).toContain(item.company.name);
    expect(text).toContain(item.rule.name);
    expect(text).toContain("2026年2月9日");
    expect(text).toContain("进展如何");
    expect(text).not.toContain("麻烦确认所需材料和时间安排");
    expect(text.match(/林 \/ 法务/g)).toHaveLength(1);
    expect(text.endsWith("\n\n林 / 法务")).toBe(true);
    expect((await s.filingDrafts.copy(next.draft)).kind).toBe("copied");
    expect(p.clipboard).toBe(text);
  });

  it("单件跟进没有联系人和署名时保留通用称呼，末尾没有空行", async () => {
    const { s } = await filingFixture();
    const text = filingDraftText(s, { ...recipient, contactName: "" }, [s.openObligations[0]], true, "email");
    expect(text).toContain("\n\n您好：\n\n");
    expect(text).toContain("进展如何");
    expect(text.trim()).toBe(text);
  });

  it("单件默认使用内置模板，无称呼、无缺件或已逾期时填入对应文字", async () => {
    const { s } = await filingFixture();
    const [o] = s.openObligations;
    expect(filingDraftText(s, recipient, [o], false, "email")).toContain("林小姐，您好：");
    s.saveSettings(settings => { settings.defaultMailTemplateID = "builtin.missing"; });
    await s.flushWrites();
    const text = filingDraftText(s, { ...recipient, contactName: "" }, [{ ...o, due: "2026-01-31" }], false, "email");
    expect(text).toContain("还缺 无\n\n您好：");
    expect(text).toContain("还有 0 天");
    expect(text.endsWith("谢谢。")).toBe(true);
  });

  it("合并邮件保留交办与催办编号列表，邮件末尾只署名一次，消息不套模板和署名", async () => {
    const { s } = await filingFixture();
    const list = s.openObligations.filter(o => o.rule.id === "hk.address-change");
    expect(filingDraftText(s, recipient, list, false, "email")).toBe(handoffText(recipient, list));
    s.saveSettings(settings => { settings.mailSignature = "林 / 法务"; });
    await s.flushWrites();
    for (const followUp of [false, true]) {
      expect(filingDraftText(s, recipient, list, followUp, "email")).toBe(handoffText(recipient, list, followUp) + "\n\n林 / 法务");
      for (const items of [list, [list[0]]]) {
        expect(filingDraftText(s, recipient, items, followUp, "message")).toBe(messageText(items, followUp));
      }
    }
  });

  it("署名变化后复制前要求复核，保留已编辑的正文", async () => {
    const { s, p } = await filingFixture();
    const o = s.openObligations.find(o => o.rule.id === "hk.address-change")!;
    const initial = s.filingDrafts.open({ session: s.filingSession, keys: [o.key], purpose: "handoff", channel: "email" });
    if (initial.kind !== "ready") throw new Error(initial.kind);
    const edited = s.filingDrafts.save(initial.draft, "已核对的正文");
    if (edited.kind !== "ready") throw new Error(edited.kind);
    s.saveSettings(settings => { settings.mailSignature = "新署名"; });
    await s.flushWrites();
    expect(await s.filingDrafts.copy(edited.draft)).toMatchObject({
      kind: "needsReview", changes: ["template"], draft: { text: "已核对的正文" },
      current: { generatedText: expect.stringContaining("新署名") },
    });
    expect(p.clipboard).toBe("");
  });

  it("未选事项不能仅生成署名或空消息", async () => {
    const { s } = await filingFixture();
    for (const channel of ["email", "message"] as const) {
      expect(() => filingDraftText(s, recipient, [], false, channel)).toThrow("请至少选择一件申报事项。");
    }
  });
});
