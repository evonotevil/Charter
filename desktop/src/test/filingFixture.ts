import { MemoryPlatform } from "../platform/memory";
import { setPlatform } from "../platform/platform";
import { Store } from "../state/store";
import files from "./fixtures/charter-5.6.1-v1.json";

/** 固定虚构档案，含一项已交办的年报及两项同日、同名的变更。 */
export async function filingFixture() {
  const p = new MemoryPlatform(JSON.stringify(files["templates.json"]));
  setPlatform(p);
  for (const [name, rows] of Object.entries(files)) {
    if (name.startsWith("data/")) await p.writeText("/A/" + name, JSON.stringify(rows));
  }
  const s = new Store("/A");
  s.today = "2026-02-01";
  await s.load();
  return { p, s };
}
