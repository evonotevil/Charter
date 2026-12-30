import { describe, expect, it } from "vitest";
import { MANIFEST, planRestoreNames, portableEntryName, portableSegment, safeEntryName } from "../domain/restoreNames";

describe("恢复路径校验", () => {
  it("档案路径校验保留旧口径，Windows 恢复单独转换每段名称", () => {
    const original = "files/示例 Pte. Ltd. /部门. ./A:B?\\C.pdf.  ";
    expect(safeEntryName("files/示例 Pte. Ltd./a.pdf", "windows")).toBe(true);
    expect(safeEntryName(original, "windows")).toBe(false);
    expect(portableEntryName(original, "windows")).toBe("files/示例 Pte. Ltd/部门/A-B--C.pdf");
    expect(portableSegment("CON. ")).toBe("_CON");
    expect(portableSegment("nul .txt")).toBe("_nul .txt");
    expect(portableSegment("COM¹.txt")).toBe("_COM¹.txt");
    expect(portableSegment("LPT2.txt")).toBe("_LPT2.txt");
    expect(portableSegment("Company.")).toBe("Company");
    expect(portableSegment("a\u0001*?\"<>|b")).toBe("a-------b");
    for (const segment of ["", " . . ", "  ", "....", ".", "..", "a/b", "a\0b", "..\\x"]) {
      expect(portableSegment(segment)).toBeNull();
    }
  });

  it("绝对、越界、空段和未知根路径均不能靠改名通过", () => {
    const bad = ["", "D:/files/a", "/files/a", "\\files\\a", "other/a", "files", "files/", "files//a",
      "files/./a", "files/../a", "files/a\0b", "files/x\\..\\a", "files/.. \\a",
      "files/. . /a", "files/   ", "group-icons/...", "inbox/../x", "trash/..\\x"];
    const plan = planRestoreNames(bad, "windows");
    expect(plan.bad).toEqual(bad);
    expect(plan.map.size).toBe(0);
  });

  it.each(["linux", "mac"] as const)("%s 保留旧档案中的字面反斜杠和尾点", os => {
    const original = "files/公司 Ltd./ACRA\\I220682655.pdf";
    expect(safeEntryName(original, os)).toBe(true);
    expect(portableEntryName(original, os)).toBe(original);
    expect(portableSegment("A\\B", os)).toBe("A\\B");
    expect(portableEntryName("files/../x", os)).toBeNull();
  });

  it("控制记录只允许原名，不改名也不合并", () => {
    const controls = [MANIFEST, "templates.json", "data/companies.json", "data/custom.json"];
    const bad = ["data/a?.json", "data/aux.json", "data/x\\y.json", "data/x/y.json", "data/.json",
      "data/x.txt", "data/x.json.", "data/Companies.json", ...controls];
    const plan = planRestoreNames([...controls, ...bad], "windows");
    expect(plan.bad).toEqual(bad);
    expect([...plan.map]).toEqual(controls.map(n => [n, n]));
    expect(planRestoreNames(["data/a.json", "data/A.json"], "mac").bad).toEqual(["data/A.json"]);
  });
});

describe("整份备份的恢复名", () => {
  it("后出现的合法名和已有序号仍优先，按归档顺序编号并保留扩展名", () => {
    const names = ["files/x:y.pdf", "files/x\\y.pdf", "files/X-Y.PDF", "files/x-y (2).pdf", "files/x-y.pdf."];
    const { map, bad } = planRestoreNames(names, "windows");
    expect(bad).toEqual([]);
    expect([...map.keys()]).toEqual(names);
    expect([...map.values()]).toEqual(["files/x-y (3).pdf", "files/x-y (4).pdf", "files/X-Y.PDF",
      "files/x-y (2).pdf", "files/x-y (5).pdf"]);
  });

  it("同一父目录所有后代共用新名，不同父目录不合并，目录中的点不是扩展名", () => {
    const names = ["files/A Ltd./x?/a.pdf", "files/A Ltd/x-/a.pdf", "files/A Ltd./x?/b.pdf",
      "files/A Ltd./x-/c.pdf", "files/A Ltd (2)/d.pdf", "files/A Ltd./x?/A.pdf"];
    const { map, bad } = planRestoreNames(names, "windows");
    expect(bad).toEqual([]);
    expect([...map.values()]).toEqual([
      "files/A Ltd (3)/x- (2)/a.pdf", "files/A Ltd/x-/a.pdf", "files/A Ltd (3)/x- (2)/b.pdf",
      "files/A Ltd (3)/x-/c.pdf", "files/A Ltd (2)/d.pdf", "files/A Ltd (3)/x- (2)/A (2).pdf",
    ]);
  });

  it.each(["mac", "windows"] as const)("%s 文件与目录即使大小写不同也不能共用目标", os => {
    const names = ["files/Acme.Ltd", "files/ACME.LTD/a", "files/ACME.LTD/b", "files/Acme.Ltd/a",
      "inbox/scan.pdf/child", "inbox/scan.pdf", "trash/scan.pdf", "group-icons/Logo", "group-icons/logo"];
    const { map, bad } = planRestoreNames(names, os);
    expect(bad).toEqual([]);
    expect([...map.values()]).toEqual(["files/Acme.Ltd", "files/ACME.LTD (2)/a", "files/ACME.LTD (2)/b",
      "files/Acme.Ltd (3)/a", "inbox/scan.pdf/child", "inbox/scan (2).pdf", "trash/scan.pdf", "group-icons/Logo", "group-icons/logo (2)"]);
  });

  it("Mac 兼容组合字符，Linux 尊重大小写，同一原始路径重复则拒绝", () => {
    const names = ["files/É.pdf", "files/e\u0301.pdf", "files/é.pdf"];
    expect([...planRestoreNames(names, "mac").map.values()]).toEqual(["files/É.pdf", "files/e\u0301 (2).pdf", "files/é (3).pdf"]);
    expect([...planRestoreNames(names, "linux").map.values()]).toEqual(names);
    expect(planRestoreNames([...names, names[0]], "linux").bad).toEqual([names[0]]);
  });

  it("大量同名映射连续编号，不重复覆盖已有文件", () => {
    const names = Array.from({ length: 2000 }, (_, i) => "files/" + i.toString(2).padStart(11, "0").replace(/0/g, "*").replace(/1/g, "?") + ".txt");
    const { map, bad } = planRestoreNames(names, "windows");
    expect(bad).toEqual([]);
    expect(new Set(map.values()).size).toBe(names.length);
    expect(map.get(names[1999])).toBe("files/----------- (2000).txt");
  });
});
