import { expect, it, vi } from "vitest";
import { ref } from "../domain/models";
import { normPerson } from "../domain/normalize";
import { searchWorkspace } from "../state/globalSearch";
import { filingFixture } from "./filingFixture";

const pad = (i: number) => String(i).padStart(2, "0");

/** 固定虚构档案。每家公司 25 份现行回执，原件可用，文件准备与状态扫描不计入搜索耗时。 */
async function setup() {
  const { s, p } = await filingFixture();
  const companies = Array.from({ length: 40 }, (_, i) => ({
    ...s.data.companies[0], id: "c" + (i + 1), name: "示例東方貿易" + pad(i + 1) + "有限公司",
    registrationNumber: "HK-0000" + pad(i + 1), aliases: ["Harbor " + pad(i + 1)],
  }));
  const people = Array.from({ length: 20 }, (_, i) =>
    normPerson({ id: "p" + i, name: "示例董事" + pad(i + 1), aliases: ["Lee " + pad(i + 1)] }));
  const documents = companies.flatMap(c => Array.from({ length: 25 }, (_, i) => {
    const month = (2023 + Math.floor(i / 12)) + "-" + pad(i % 12 + 1);
    const originalFileName = "receipt-" + c.registrationNumber + "-" + month + ".txt";
    return {
      ...s.data.documents[0], id: c.id === "c1" && i === 24 ? "receipt" : c.id + "-" + i,
      owner: ref("company", c.id), title: month + " 申报回执", issueDate: month + "-01", addedOn: month + "-02",
      filePath: "files/" + c.id + "/" + originalFileName, originalFileName,
    };
  }));
  for (const doc of documents) await p.writeText(s.fileURL(doc), doc.id);
  s.commit(d => {
    d.companies = companies;
    d.people = people;
    d.appointments = companies.map((c, i) => ({
      id: "a" + i, companyID: c.id, personID: people[i % people.length].id, title: "董事", from: "2022-01-01",
    }));
    d.groups = Array.from({ length: 4 }, (_, i) => ({
      id: "g" + i, name: "示例品牌" + i, tops: [], notes: "",
      extraCompanyIDs: companies.slice(i * 10, i * 10 + 10).map(c => c.id),
    }));
    d.documents = documents;
  });
  await s.flushWrites();
  await s.checkFiles(true);
  return { s, p };
}

function timings(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const percentile = (q: number) => Number(sorted[Math.ceil(sorted.length * q) - 1].toFixed(2));
  return { n: sorted.length, p50: percentile(.5), p95: percentile(.95), max: percentile(1) };
}

it("千份现行文件的全局搜索复用索引，不读取原件", async () => {
  const { s, p } = await setup();
  expect(s.missingFiles.size).toBe(0);
  const read = vi.spyOn(p, "readBytes");
  const cold: number[] = [], warm: number[] = [];
  const measure = (query: string, samples: number[]) => {
    const start = performance.now();
    const result = searchWorkspace(s, { session: s.filingSession, query });
    samples.push(performance.now() - start);
    if (result.kind !== "ready") throw new Error(result.kind);
    return result;
  };
  // 每轮切换会话使搜索索引失效，保留同一份已加载的档案。首轮另记，便于识别首次初始化成本。
  for (let i = 0; i < 20; i++) {
    if (i) s.resetFilingSession();
    const first = measure("回执", cold);
    expect(first.total).toBe(1000);
    expect(first.hits).toHaveLength(30);
    const freshness = vi.spyOn(s, "freshness");
    const n = pad(i + 1);
    for (const query of ["东", "东方贸易", "示例董事" + n, "年报组", "示例品牌1", "Harbor " + n,
      "ＨＫ-0000" + n, "回执", "2024-06 回执", "receipt-HK-0000" + n + "-2024-06"]) {
      expect(measure(query, warm).total).toBeGreaterThan(0);
    }
    expect(measure("未命中的档案", warm).total).toBe(0);
    expect(freshness).not.toHaveBeenCalled();
    freshness.mockRestore();
  }
  expect(read).not.toHaveBeenCalled();
  // 记录相对 50 ms 目标的观测值，避免共享运行环境中的调度和垃圾回收影响测试结果。
  console.log("全局搜索（毫秒）", JSON.stringify({
    companies: s.data.companies.length, people: s.data.people.length, parties: s.data.parties.length,
    groups: s.data.groups.length, currentDocuments: s.data.documents.length, target: 50,
    first: Number(cold[0].toFixed(2)), cold: timings(cold), warm: timings(warm),
  }));
}, 30_000);
