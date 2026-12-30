import { describe, expect, it } from "vitest";
import { createWorkspaceIndex, type SearchEntry } from "../domain/workspaceSearch";

const entry = (id: string, title: string, fields: Partial<SearchEntry> = {}): SearchEntry =>
  ({ kind: "company", id, title, subtitle: "", ...fields });

describe("工作区检索", () => {
  it("名称和编号精确匹配优先，其次为别名、前缀、子串和关联信息", () => {
    const rows = [
      entry("context", "A", { context: ["港湾"] }),
      entry("part", "B港湾"),
      entry("start", "港湾贸易"),
      entry("alias", "C", { aliases: ["港灣"] }),
      entry("name", "港湾"),
      entry("number", "D", { kind: "document", identifiers: ["港湾"] }),
    ];
    const expected = ["name", "number", "alias", "start", "part", "context"];
    for (const source of [rows, [...rows].reverse()]) {
      expect(createWorkspaceIndex(source).search("港湾").hits.map(h => h.id)).toEqual(expected);
    }
  });

  it("多词可以跨字段，兼容全角、简繁和大小写，空白及缺词不命中", () => {
    const { search } = createWorkspaceIndex([
      entry("a", "東方國際", { subtitle: "香港", aliases: ["遠瀾"], identifiers: ["ＨＫ-００９"], context: ["顾问 Lee"] }),
      entry("b", "東方國際", { identifiers: ["HK-010"] }),
    ]);
    expect(search("  东方　 远澜\thK-009 香港\nＬＥＥ ").hits).toMatchObject([
      { id: "a", matchedFields: ["title", "subtitle", "alias", "identifier", "context"] },
    ]);
    expect(search("國際 hk-010").hits).toMatchObject([{ id: "b", matchedFields: ["title", "identifier"] }]);
    for (const query of ["", " \t　\n", "东方 HK-011", "国际远澜"]) {
      expect(search(query)).toEqual({ total: 0, hits: [] });
    }
  });

  it("同词命中多个字段时保留全部来源，同一字段只出现一次", () => {
    const { search } = createWorkspaceIndex([
      entry("a", "國際", { subtitle: "国际贸易", aliases: ["国际", "國際"], identifiers: ["HK"], context: ["国际服务"] }),
    ]);
    expect(search("国际").hits[0].matchedFields).toEqual(["title", "subtitle", "alias", "context"]);
    expect(search("国际 国际").hits[0].matchedFields).toEqual(["title", "subtitle", "alias", "context"]);
    expect(search("贸易").hits[0].matchedFields).toEqual(["subtitle"]);
  });

  it("多词全名与别名优先于前缀，分散在多个字段的词不算精确命中", () => {
    const { search } = createWorkspaceIndex([
      entry("split", "Harbor", { identifiers: ["Bank"] }),
      entry("alias", "C", { aliases: ["harbor bank"] }),
      entry("prefix", "Harbor Bank Limited"),
      entry("name", "Harbor  Bank", { kind: "party" }),
    ]);
    expect(search("Harbor\tBANK").hits.map(h => h.id)).toEqual(["name", "alias", "split", "prefix"]);
  });

  it("同名保留各自身份，剔除同类重复 ID，类型过滤在计数与截断之前生效", () => {
    const { search } = createWorkspaceIndex([
      entry("2", "同名"), entry("1", "同名"), entry("1", "同名", { kind: "person" }),
      entry("x", "同名"), entry("x", "另一家"), entry("x", "第三家"), entry(" ", "同名"),
    ]);
    expect(search("同名").hits.map(h => [h.kind, h.id])).toEqual([["company", "1"], ["company", "2"], ["person", "1"]]);
    expect(search("家").total).toBe(0);
    expect(search("同名", { kinds: ["person"], limit: 1 })).toEqual({
      total: 1, hits: [{ ...entry("1", "同名", { kind: "person" }), matchedFields: ["title"] }],
    });
    expect(search("同名", { kinds: [] }).total).toBe(0);
  });

  it("不返回或持有输入对象，修改结果不能污染后续检索", () => {
    const aliases = ["旧称"];
    const source = entry("internal-1", "示例", { subtitle: "HK", aliases, identifiers: ["号码"], context: ["联系人"] });
    const { search } = createWorkspaceIndex([source]);
    aliases[0] = "新称";
    source.title = "新名称";
    const expected = entry("internal-1", "示例", { subtitle: "HK" });
    const first = search("旧称");
    expect(first.hits).toStrictEqual([{ ...expected, matchedFields: ["alias"] }]);
    first.hits[0].title = "已改";
    first.hits[0].matchedFields.push("title");
    expect(search("旧称").hits).toStrictEqual([{ ...expected, matchedFields: ["alias"] }]);
    expect(search("号码 联系人").hits).toStrictEqual([{ ...expected, matchedFields: ["identifier", "context"] }]);
    expect(search("新称").total).toBe(0);
    expect(search("internal-1").total).toBe(0);
  });

  it("大量结果按相关性取前若干条，总数不截断，默认 30 条、最多 100 条", () => {
    const rows = Array.from({ length: 2000 }, (_, i) => entry(String(i), "Harbor " + i));
    rows.push(entry("exact", "Harbor", { kind: "document" }));
    const { search } = createWorkspaceIndex(rows);
    expect(search("harbor").hits).toHaveLength(30);
    expect(search("harbor", { limit: 1 })).toEqual({ total: 2001, hits: [{ ...rows[2000], matchedFields: ["title"] }] });
    expect(search("harbor", { limit: 5000 }).hits).toHaveLength(100);
    expect(search("harbor", { limit: 0 })).toEqual({ total: 2001, hits: [] });
  });
});
