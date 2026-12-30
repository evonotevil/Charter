import { describe, expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { normPerson } from "../domain/normalize";
import { copySearchValue, prepareWorkspaceSearch, resolveSearchTarget, searchWorkspace, type WorkspaceSearchRequest } from "../state/globalSearch";
import { ungrouped } from "../state/store";
import { filingFixture } from "./filingFixture";

async function setup() {
  const { p, s } = await filingFixture();
  const receipt = s.data.documents[0], company = s.data.companies[0];
  await p.writeText(s.fileURL(receipt), "不检索正文");
  s.commit(d => {
    Object.assign(d.companies[0], { name: "遠瀾貿易", formerNames: ["Old Harbor"], aliases: ["YL"], registrationNumber: "HK-001",
      registeredAddress: "保密地址", notes: "保密备注" });
    d.companies.push({ ...company, id: "c2", name: "遠瀾貿易", registrationNumber: "HK-002", defaultPartyID: undefined, rulePartyIDs: {} });
    d.groups.push({ id: "g", name: "朝阳品牌", tops: [ref("company", "c1")], extraCompanyIDs: [], notes: "" });
    d.people.push(normPerson({ id: "p", name: "何女士", aliases: ["Wendy"], email: "wendy@example.org" }),
      normPerson({ id: "past", name: "前任主管" }), normPerson({ id: "holder", name: "某股东" }));
    d.appointments.push({ id: "a", personID: "p", companyID: "c1", title: "董事", to: "2026-02-02" },
      { id: "past", personID: "past", companyID: "c1", title: "主管", to: s.today });
    d.holdings.push({ id: "h", companyID: "c1", holder: ref("person", "holder"), shareClass: "", shares: "1", isNominee: false, percent: 100 });
    d.parties[0].contacts = [{ id: "k", name: "主要对接人", email: "private@example.org", phone: "13899999999", role: "" },
      { id: "k2", name: "备用对接人", email: "", phone: "", role: "" }];
    d.parties.push({ ...s.data.parties[0], id: "outside", name: "独立中介" });
    Object.assign(d.documents[0], { originalFileName: "C:\\机密文件夹\\Receipt-2025.txt",
      sourcePath: "/private/隐藏位置", title: "周年表凭证", notes: "文档备注" });
    d.documents.push({ ...receipt, id: "old", title: "旧版凭证", supersededBy: "receipt" },
      { ...receipt, id: "other", title: "另一份凭证", owner: ref("company", "c2"), filePath: "files/b.pdf" },
      { ...receipt, id: "personal", title: "私人凭证", owner: ref("person", "p"), filePath: "files/p.pdf" },
      { ...receipt, id: "lost", title: "孤立凭证", owner: ref("company", "deleted") });
  });
  await s.flushWrites();
  await s.checkFiles(true);
  const session = s.filingSession;
  const search = (query: string, options: Partial<WorkspaceSearchRequest> = {}) => {
    const result = searchWorkspace(s, { session, query, ...options });
    if (result.kind !== "ready") throw new Error(result.kind);
    return result.hits;
  };
  return { s, p, session, search };
}

describe("当前档案的搜索和动作", () => {
  it("空闲预建复用索引，旧档案空白姓名或邮箱占位不影响其他检索", async () => {
    const { s, session, search } = await setup();
    s.commit(d => {
      d.parties[0].contacts![0].name = "private@example.org";
      d.parties[0].contacts![1].name = undefined as never;
      d.parties[1].contactName = "+86 13912345678";
      d.companies[0].aliases.push(null as never);
    });
    expect(prepareWorkspaceSearch(s, { session }).kind).toBe("ready");
    const build = vi.spyOn(s, "freshness");
    expect(search("13912345678")).toEqual([]);
    expect(search("@example.org")).toEqual([]);
    expect(search("默认秘书处")[0].subtitle).not.toContain("@");
    expect(search("HK-001")[0].matchedFields).toContain("identifier");
    expect(build).not.toHaveBeenCalled();
    s.commit(d => { d.groups[0].id = ungrouped; });
    expect(prepareWorkspaceSearch(s, { session, group: ungrouped }).kind).toBe("invalidScope");
  });
  it("多词跨名称、曾用名、品牌、现任人员和注册编号，同名不按行号跳转", async () => {
    const { s, search } = await setup();
    const [a] = search("远澜 Harbor 朝阳 Wendy ＨＫ-００１");
    expect(a).toMatchObject({ id: "c1", kind: "company", sameName: true });
    expect(a.actions).toEqual(["open", "filings", "missing", "packet", "structure"]);
    const [b] = search("hk-002");
    expect(b.sameName).toBe(true);
    expect(resolveSearchTarget(s, b)).toMatchObject({ kind: "ready", target: { kind: "company", id: "c2" } });
    for (const action of ["filings", "missing", "packet", "structure"] as const) {
      expect(resolveSearchTarget(s, a, action)).toMatchObject({ kind: "ready", target: { kind: action, companyID: "c1" } });
    }
    expect(search("前任主管", { kinds: ["company"] })).toEqual([]);
    expect(search("YL", { kinds: ["company"] })[0].id).toBe("c1");
  });

  it("支持人员别名、中介多联系人和文件原名，搜索与导航不读原件、不打开或写入数据", async () => {
    const { s, p, search } = await setup();
    const before = s.data;
    const read = vi.spyOn(p, "readBytes"), open = vi.spyOn(p, "openPath");
    const write = vi.spyOn(p, "prefSet"), persist = vi.spyOn(s, "persist");
    expect(search("Wendy")[0]).toMatchObject({ id: "p", kind: "person" });
    const [party] = search("备用对接人");
    expect(party).toMatchObject({ id: "default", kind: "party" });
    expect(resolveSearchTarget(s, party, "packet").kind).toBe("invalidAction");
    const [file] = search("receipt-2025 回执");
    expect(file).toMatchObject({ kind: "document", id: "receipt", title: "周年表凭证", ownerKey: "company:c1" });
    expect(resolveSearchTarget(s, file)).toMatchObject({ target: { kind: "document", id: "receipt" } });
    expect(search("凭证", { kinds: ["document"] }).map(h => h.id).sort()).toEqual(["other", "personal", "receipt"]);
    for (const q of ["@example.org", "13899999999", "保密地址", "保密备注", "文档备注", "机密文件夹", "隐藏位置", "不检索正文", "files/"]) {
      expect(search(q)).toEqual([]);
    }
    expect(s.data).toBe(before);
    for (const spy of [read, open, write, persist]) expect(spy).not.toHaveBeenCalled();
  });

  it("按品牌限定现任人员、中介和公司文件，个人档案只在全局返回，未分组单独查询", async () => {
    const { s, search, session } = await setup();
    const filter = { group: "g" };
    expect(search("凭证", filter).map(h => h.id)).toEqual(["receipt"]);
    expect(search("凭证", { group: ungrouped }).map(h => h.id)).toEqual(["other"]);
    expect(search("某股东", filter)[0].id).toBe("holder");
    expect(search("前任主管", filter)).toEqual([]);
    for (const name of ["默认秘书处", "年报组", "本期专员"]) expect(search(name, filter)[0].kind).toBe("party");
    expect(search("独立中介", filter)).toEqual([]);
    expect(searchWorkspace(s, { query: "远澜", session, group: "deleted" }).kind).toBe("invalidScope");
    const hit = search("HK-001", filter)[0];
    s.commit(d => { d.groups[0].tops = []; });
    expect(resolveSearchTarget(s, hit).kind).toBe("notFound");
    expect(search("远澜", filter)).toEqual([]);
    s.commit(d => { d.groups.push({ ...s.data.groups[0] }); });
    expect(searchWorkspace(s, { query: "远澜", session, group: "g" }).kind).toBe("invalidScope");
  });

  it("跨日任职、文件状态及归属变化重新核对，换版后不会悄悄改开新版", async () => {
    const { s, search } = await setup();
    expect(search("Wendy", { group: "g", kinds: ["person"] })).toHaveLength(1);
    s.today = "2026-02-02";
    expect(search("Wendy", { group: "g", kinds: ["person"] })).toEqual([]);
    const [hit] = search("周年表凭证");
    s.missingFiles = new Set(["receipt"]);
    expect(resolveSearchTarget(s, hit).kind).toBe("changed");
    const [missing] = search("周年表凭证");
    expect(missing.subtitle).toContain("源文件不可用");
    s.commit(d => { d.documents[0].owner = ref("company", "c2"); });
    expect(resolveSearchTarget(s, missing).kind).toBe("changed");
    const [moved] = search("周年表凭证");
    s.commit(d => { d.documents[0].supersededBy = "other"; });
    expect(resolveSearchTarget(s, moved).kind).toBe("notFound");
  });

  it("复制仅使用当前可见字段，拒绝伪造动作、改名及重载前的结果", async () => {
    const { s, p, search, session } = await setup();
    const [hit] = search("HK-001");
    const before = s.data, prefs = structuredClone(p.prefs);
    expect((await copySearchValue(s, hit, "registrationNumber")).kind).toBe("copied");
    expect(p.clipboard).toBe("HK-001");
    expect((await copySearchValue(s, hit, "title")).kind).toBe("copied");
    expect(p.clipboard).toBe("遠瀾貿易");
    expect(s.data).toBe(before);
    expect(p.prefs).toEqual(prefs);
    const [person] = search("何女士");
    person.copyFields.push("registrationNumber");
    expect((await copySearchValue(s, person, "registrationNumber")).kind).toBe("invalidAction");
    s.commit(d => { d.companies[0].name = "改名"; });
    expect((await copySearchValue(s, hit, "title")).kind).toBe("changed");
    expect(p.clipboard).toBe("遠瀾貿易");
    await s.flushWrites();
    await s.load();
    expect((await copySearchValue(s, hit, "title")).kind).toBe("sessionMismatch");
    expect(searchWorkspace(s, { session, query: "改名" }).kind).toBe("sessionMismatch");
  });

  it("复制失败和复制期间切换档案分别返回状态，不自动再次复制", async () => {
    const { s, p, search } = await setup();
    const [hit] = search("HK-001");
    const copy = vi.spyOn(p, "copyText").mockRejectedValueOnce(new Error("拒绝访问"));
    expect((await copySearchValue(s, hit, "title")).kind).toBe("copyFailed");
    copy.mockImplementationOnce(async text => { p.clipboard = text; s.resetFilingSession(); });
    expect((await copySearchValue(s, hit, "title")).kind).toBe("copiedPrevious");
    expect(copy).toHaveBeenCalledTimes(2);
  });

  it("重复 ID 和丢失归属不会被误认为唯一，档案不可用时不返回缓存", async () => {
    const { s, session, search } = await setup();
    const [hit] = search("HK-001");
    s.commit(d => { d.companies.push({ ...s.data.companies[0] }); });
    expect(resolveSearchTarget(s, hit).kind).toBe("notFound");
    expect(search("周年表凭证")).toEqual([]);
    for (const flag of ["isLoading", "isImporting", "loadFailed"] as const) {
      s[flag] = true;
      expect(searchWorkspace(s, { session, query: "远澜" }).kind).toBe("unavailable");
      s[flag] = false;
    }
  });
});
