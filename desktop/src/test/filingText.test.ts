import { describe, expect, it, vi } from "vitest";
import type { Obligation } from "../domain/engine";
import { handoffText, messageText, obligationMessage } from "../domain/filingText";
import { normCompany, normLibrary, normParty } from "../domain/normalize";
import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { copyHandoff, copyMessage, obligationMessage as legacyMessage } from "../services/packets";
import fixture from "./fixtures/charter-5.6.1-v1.json";

const party = normParty({ id: "p", name: "秘书处", contactName: "陈小姐" });
const rule = normLibrary(fixture["templates.json"]).rules[0];
function filing(name: string, due: string): Obligation {
  const company = normCompany({ id: name, name });
  const originalDue = "2026-02-12";
  return { company, rule, originalDue, due, key: [rule.id, company.id, originalDue].join("|") };
}
const a = filing("甲公司", "2026-02-10");

describe("申报文字", () => {
  it("单件交办沿用原文案，主题和正文均显示改期后的截止日", () => {
    expect(handoffText(party, [a])).toBe(
      "主题：甲公司：周年申报表（2月10日截止）\n\n陈小姐，您好：\n\n麻烦协助办理以下事项：\n" +
      "1. 甲公司：周年申报表，2026年2月10日截止\n\n办妥后请把回执或新文件发给我，谢谢。"
    );
    expect(legacyMessage).toBe(obligationMessage);
    expect(messageText([a])).toBe("甲公司 的「周年申报表」2026年2月10日截止，麻烦跟进，办妥后把回执发我。");
  });

  it("单件催办未填联系人时沿用通用称呼", () => {
    expect(handoffText({ contactName: "" }, [a], true)).toBe(
      "主题：跟进：甲公司：周年申报表（2月10日截止）\n\n您好：\n\n想跟进之前交给您的事项，请问目前进展如何？\n" +
      "1. 甲公司：周年申报表，2026年2月10日截止\n\n办妥后请把回执或新文件发给我，谢谢。"
    );
    expect(messageText([a], true)).toBe("跟进：甲公司 的「周年申报表」2026年2月10日截止，进展如何？办妥后把回执发我。");
  });

  it("多件按截止日排序，同一天保留传入顺序，不改变原数组", () => {
    const list = Object.freeze([a, filing("丙公司", "2026-02-03"), filing("乙公司", "2026-02-03")]);
    const lines = "1. 丙公司：周年申报表，2026年2月3日截止\n2. 乙公司：周年申报表，2026年2月3日截止\n3. 甲公司：周年申报表，2026年2月10日截止";
    const subject = "3 件合规事项交办（最早 2月3日 截止）\n\n陈小姐，您好：\n\n";
    const tail = "\n" + lines + "\n\n办妥后请把回执或新文件发给我，谢谢。";
    expect(handoffText(party, list)).toBe("主题：" + subject + "麻烦协助办理以下 3 件事项：" + tail);
    expect(handoffText(party, list, true)).toBe("主题：跟进：" + subject + "想跟进之前交给您的以下事项，请问目前进展如何？" + tail);
    expect(messageText(list)).toBe("麻烦协助办理以下 3 件事项，办妥后把回执发我：\n" + lines);
    expect(messageText(list, true)).toBe("想跟进以下事项的进展：\n" + lines);
  });

  it("空列表拒绝生成且不写入剪贴板", async () => {
    const p = new MemoryPlatform("");
    setPlatform(p);
    const copy = vi.spyOn(p, "copyText");
    expect(() => handoffText(party, [])).toThrow("至少选择一件");
    expect(() => messageText([], true)).toThrow("至少选择一件");
    await expect(copyHandoff(party, [])).rejects.toThrow("至少选择一件");
    await expect(copyMessage([])).rejects.toThrow("至少选择一件");
    expect(copy).not.toHaveBeenCalled();
  });

  it("旧入口只复制生成的文字，原样传递剪贴板错误", async () => {
    const p = new MemoryPlatform("");
    setPlatform(p);
    const copy = vi.spyOn(p, "copyText").mockResolvedValue(undefined);
    await copyHandoff(party, [a], true);
    await copyMessage([a]);
    expect(copy.mock.calls).toEqual([[handoffText(party, [a], true)], [messageText([a])]]);
    const error = new Error("剪贴板不可用");
    copy.mockRejectedValue(error);
    await expect(copyHandoff(party, [a])).rejects.toBe(error);
    await expect(copyMessage([a])).rejects.toBe(error);
  });
});
