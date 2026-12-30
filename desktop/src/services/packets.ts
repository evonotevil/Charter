// 文件包、全部材料导出、交办邮件与提醒。移植自 Packager / ArchiveExporter / Mailer / Notifier / CalendarSync。

import * as D from "../domain/day";
import { sha256Bytes } from "./hash";
import { writeNewPacketZip } from "./packetOutput";
import { type ArchiveItem, type Company, type Document, type PacketMaterial, type PacketTemplate, type PacketWatermark, type Party, archiveStateLabel, isNotApplicable, ref, stateNeedsAttention, latinPad, latinPadEnd, latinPadStart } from "../domain/models";
import { type Obligation, expiryLabel, expiryOf, obligationStatus, reminderDays, reminderLocalDateTime } from "../domain/engine";
import { filingCalendarEvent, remindersEnabled, systemCalendarOwnsReminders } from "./calendarSync";
import { handoffText, messageText } from "../domain/filingText";
import { safeName } from "../domain/folder";
import { extname, platform } from "../platform/platform";
import type { Store } from "../state/store";
import { writePDF, writeUnique, writeXLSX, writeZip, type PDFSection } from "./files";
import { writePacketChecklistPDF, type PacketChecklistData } from "./packetChecklistPDF";
import { type WMContext, flattenPDF, imageToPDF, inspectPDF, kindOf, resolveText, watermarkImage, reencodeImage, watermarkPDF } from "./watermark";
import { englishDocName } from "../domain/docnames";

// MARK: 文件包

export interface PacketItem {
  category: string;
  ownerName: string;
  /** 5.5.5：主人的 ID（个人项目按人去重、区分同名）。 */
  ownerID?: string;
  isPersonal: boolean;
  document?: Document;
  problem?: string;
  included: boolean;
  maxAgeMonths?: number;
  /** rc.6（规范 18）：模板外、这次从档案里临时添加的文件 */
  extra?: boolean;
  /** rc.6：临时添加的文件按文件本身命名（同类多份时区分） */
  label?: string;
}
export const packetItemID = (i: PacketItem) => i.extra && i.document ? `extra:${i.document.id}` : i.category + "|" + (i.isPersonal && i.ownerID ? `person:${i.ownerID}` : i.ownerName);
/** 5.5.4 及以前按姓名生成的标识；读取旧的“跳过水印”设置时一并识别。 */
export const legacyPacketItemID = (i: PacketItem) => i.category + "|" + i.ownerName;
export const packetItemTitle = (i: PacketItem, typeName?: string) => i.label ?? (i.isPersonal ? `${typeName ?? i.category}（${i.ownerName}）` : typeName ?? i.category);

export function recencyText(i: PacketItem): string {
  if (i.maxAgeMonths === undefined) {
    return i.document?.issueDate ? `${D.long(i.document.issueDate)}签发` : "未注明签发日期";
  }
  if (!i.document?.issueDate) return `要求 ${i.maxAgeMonths} 个月内签发，未注明签发日期，无法确认`;
  return `要求 ${i.maxAgeMonths} 个月内签发，${D.long(i.document.issueDate)}签发` + (i.problem ? "" : "，符合");
}

export const packetIncluded = (items: PacketItem[]) => items.filter((i) => i.included && i.document);
export const packetMissing = (items: PacketItem[]) => items.filter((i) => !(i.included && i.document));
export const packetReason = (i: PacketItem) => i.problem ?? (i.document ? "未选入" : "还没有这份文件");

/** rc.6（规范 18）：模板里这家公司不需要的类别——法域没有这类文件，或档案里标了“不适用”。不算缺，清单下方汇总一行。 */
export function packetSkipped(t: PacketTemplate, c: Company, s: Store): { category: string; reason: string }[] {
  const docs = s.ownedDocuments(ref("company", c.id));
  const archive = s.archive(c);
  const out: { category: string; reason: string }[] = [];
  for (const cat of t.categories) {
    if (docs.some((d) => s.docType(d.typeID)?.category === cat)) continue;
    const types = s.data.library.documentTypes.filter((x) => x.category === cat && x.owner === "company");
    if (types.length && !types.some((x) => !x.jurisdictions.length || x.jurisdictions.includes(c.jurisdiction))) { out.push({ category: cat, reason: `${s.jurisdictionName(c.jurisdiction)}公司不需要` }); continue; }
    // rc.10（P1-2）：与公司页“设置需要哪些材料”读同一份设置
    const marked = archive.filter((a) => a.type?.category === cat);
    if (marked.length && marked.every((a) => a.custody === "na" || isNotApplicable(a.state))) out.push({ category: cat, reason: "已设为不适用或不归我保管" });
  }
  return out;
}

/** rc.6：从档案临时添加的一份文件 */
export function packetExtraItem(doc: Document, c: Company, s: Store, label: string): PacketItem {
  return { category: s.docType(doc.typeID)?.category ?? "其他", ownerName: c.name, isPersonal: false, document: doc, included: true, extra: true, label };
}

export function packetProblem(doc: Document | undefined, t: PacketTemplate, s: Store): string | undefined {
  if (!doc) return "还没有这份文件";
  const f = s.freshness(doc);
  if (f.kind === "fileMissing") return "源文件不可用";
  if (f.kind === "expired") return `已过期 ${f.days} 天`;
  if (f.kind === "needsUpdate") return "信息有变更，需要重开";
  if (t.maxAgeMonths && s.docType(doc.typeID)?.validity === "monthsAfterIssue") {
    if (!doc.issueDate) return `未注明签发日期，无法确认是否在 ${t.maxAgeMonths} 个月内`;
    if (D.addMonths(doc.issueDate, t.maxAgeMonths) < s.today) return `签发已超过 ${t.maxAgeMonths} 个月`;
  }
  return undefined;
}

export function packetItems(t: PacketTemplate, c: Company, s: Store): PacketItem[] {
  const skipped = new Set(packetSkipped(t, c, s).map((x) => x.category));
  const out: PacketItem[] = [];
  const docs = s.ownedDocuments(ref("company", c.id));
  const archive = s.archive(c);
  const maxAgeOf = (doc?: Document) => (doc && s.docType(doc.typeID)?.validity === "monthsAfterIssue" ? t.maxAgeMonths : undefined);
  // 档案列表将缺源、过期项排在前面。准备外发时优先选同类中符合模板要求的现行件。
  const pick = (all: Document[], category: string) => {
    const matches = all.filter(d => s.docType(d.typeID)?.category === category);
    return matches.find(d => !packetProblem(d, t, s)) ?? matches[0];
  };
  for (const cat of t.categories) {
    if (skipped.has(cat)) continue;
    const doc = pick(docs, cat);
    let problem: string | undefined;
    if (!doc) {
      const marked = archive.filter((a) => a.type?.category === cat && a.state.kind === "marked");
      problem = marked.length ? marked.map((a) => `${a.type?.name ?? "条目"}：${archiveStateLabel(a.state)}`).join("；") : "还没有这份文件";
    } else problem = packetProblem(doc, t, s);
    out.push({ category: cat, ownerName: c.name, isPersonal: false, document: doc, problem, included: !!doc && !problem, maxAgeMonths: maxAgeOf(doc) });
  }
  if (t.includeDirectorsPassports) {
    const seen = new Set<string>();
    for (const p of s.directors(c.id)) {
      if (seen.has(p.id)) continue; seen.add(p.id);
      const doc = pick(s.ownedDocuments(ref("person", p.id)), "护照");
      const problem = packetProblem(doc, t, s);
      out.push({ category: "护照", ownerName: p.name, ownerID: p.id, isPersonal: true, document: doc, problem, included: !!doc && !problem, maxAgeMonths: maxAgeOf(doc) });
    }
  }
  return out;
}

const stampOf = (s: Store) => s.today.replace(/-/g, "");
const two = (n: number) => String(n).padStart(2, "0");

/** 5.5：材料包导出选项。 */
export interface PacketWatermarkRun {
  wm: PacketWatermark;
  recipient: string;
}
export interface BuildOptions {
  /** 6.0 审阅入口提供的环境与选件校验。该路径只新建 ZIP，所有纳入项必有摘要。 */
  reviewGuard?: () => void;
  checkArchive?: () => Promise<void>;
  watermark?: PacketWatermarkRun;
  /** 选文件时核实的内容摘要，用于确认导出的字节就是本次审阅的版本。 */
  reviewed?: Record<string, string>;
  signal?: AbortSignal;
  /** done/total 按份计；label 为当前处理的文件（和页码）。 */
  onProgress?: (done: number, total: number, label?: string) => void;
  /** 每份文件开始 / 进展 / 完成时回调，给导出中的逐行状态用。index 为在“已放入”中的序号。 */
  onItem?: (index: number, state: "run" | "done", note: string) => void;
  /** 保存到这个文件夹（自动避开重名）；不给时为公司文件夹。 */
  outDir?: string;
  /** 清除文件信息（PDF 作者、标题等，图片拍摄信息）；不加水印时也生效。 */
  stripMeta?: boolean;
  /** 5.5.5：处理失败的文件怎么办（按 packetItemID）。没给的失败项会抛 PacketFailuresError。 */
  failed?: Record<string, "omit" | "asis">;
  /** 改过的文件名（不含 .zip）；为空时用默认名。 */
  outName?: string;
  /** 直接保存为这个完整路径（来自系统“存储为”窗口，已由系统确认覆盖）。 */
  outPath?: string;
}

/** 每份文件能否加水印，以及原因。 */
export type WMEligibility = { ok: true; signed?: true; sha256?: string } | { ok: false; reason: "other" | "encrypted" | "missing"; label: string; signed?: true; sha256?: string };
export async function wmEligibility(item: PacketItem, s: Store, reviewBytes = false): Promise<WMEligibility> {
  if (!item.document) return { ok: false, reason: "missing", label: "还没有这份文件" };
  const src = s.fileURL(item.document);
  const k = kindOf(src);
  if (k === "other" && !reviewBytes) return { ok: false, reason: "other", label: "无法加水印" };
  if (k === "image" && !reviewBytes) return { ok: true };
  try {
    const bytes = await platform().readBytes(src);
    const sha256 = reviewBytes ? await sha256Bytes(bytes) : undefined;
    if (k === "other") return { ok: false, reason: "other", label: "无法加水印", sha256 };
    if (k === "pdf") {
      const info = inspectPDF(bytes);
      if (info.encrypted) return { ok: false, reason: "encrypted", label: "已加密", sha256, ...(info.signed && { signed: true }) };
      if (info.signed) return { ok: true, signed: true, sha256 };
    }
    return { ok: true, sha256 };
  } catch { return { ok: false, reason: "missing", label: "读不到文件" }; }
}

export class PacketSourceChangedError extends Error {
  constructor(readonly fileTitle: string) { super(`「${fileTitle}」的原件已更新或移走，请重新核对后生成文件包。`); }
}
export const emptyWatermarkMessage = "请至少添加一项水印文字或标签。";

export const packetBaseName = (c: Company, t: PacketTemplate, s: Store, complete: boolean, recipient?: string) =>
  safeName(`${c.name}_${t.name}${recipient?.trim() ? `_${recipient.trim()}` : ""}${complete ? "" : "_部分"}_${stampOf(s)}`);

/** 每份文件的水印上下文。 */
export function wmContext(item: PacketItem, t: PacketTemplate, c: Company, s: Store, recipient: string): WMContext {
  const zh = packetItemTitle(item, item.document ? s.docType(item.document.typeID)?.name : undefined);
  const typeName = item.document ? s.docType(item.document.typeID)?.name ?? item.category : item.category;
  const en = englishDocName(typeName) + (item.isPersonal ? ` (${item.ownerName})` : "");
  return { day: s.today, fileName: zh, fileNameEn: en, company: c.name, packet: t.name, recipient };
}

/** 5.5.5：生成服务返回的实际结果；完成页、发送说明、发送记录都以它为准。 */
export interface PacketResult {
  recordID: string;
  path: string;
  files: number;
  watermarked: number;
  missing: number;
  complete: boolean;
  includedItemIDs: string[];
  missingMaterials: PacketChecklistData["missing"];
  missingTitles: string[];
  lostTitles: string[];
  omittedTitles: string[];
}
export interface PacketFailure { id: string; title: string; reason: string }
/** 有文件加水印或清除信息失败、且还没决定怎么处理时抛出；什么都没写入。 */
export class PacketFailuresError extends Error {
  constructor(public failures: PacketFailure[]) { super(`${failures.length} 份文件没能处理`); this.name = "PacketFailuresError"; }
}

export class EmptyPacketError extends Error {}
/** ZIP 已经发布，此时不应自动再生成一份。 */
export class PacketPublishedError extends Error {
  constructor(readonly path: string) { super("文件包已生成，导出记录未能确认。"); }
}

export async function buildPacket(items: PacketItem[], t: PacketTemplate, c: Company, s: Store, opts: BuildOptions = {}): Promise<PacketResult> {
  const p = platform();
  const { watermark: run, signal, onProgress, onItem, reviewGuard } = opts;
  const folder = s.folder, session = s.filingSession, day = s.today;
  const check = () => {
    reviewGuard?.();
    if (folder !== s.folder || session !== s.filingSession || day !== s.today || s.isLoading || s.loadFailed)
      throw new PacketSourceChangedError(c.name);
  };
  const abort = () => {
    if (signal?.aborted) throw new DOMException("已取消", "AbortError");
    check();
  };
  abort();
  // 记录在、但文件不在数据文件夹里（比如另一台电脑还没同步过来）：不让整包失败，算作缺件并注明原因。
  const lost = new Set<string>();
  const lostTitles: string[] = [];
  for (const i of packetIncluded(items)) {
    abort();
    const id = packetItemID(i), title = packetItemTitle(i, s.docType(i.document!.typeID)?.name);
    if (reviewGuard && !opts.reviewed?.[id]) throw new PacketSourceChangedError(title);
    const stat = await p.stat(folder.abs(i.document!.filePath));
    if (stat.exists && !stat.error && !stat.isDir) continue;
    if (opts.reviewed?.[id]) throw new PacketSourceChangedError(title);
    lost.add(id); lostTitles.push(title);
  }
  items = items.map((i) => (lost.has(packetItemID(i)) ? { ...i, included: false, problem: "文件不在数据文件夹里，可能还没同步过来" } : i));
  const included = packetIncluded(items), missing = packetMissing(items);
  const wm = run?.wm.enabled ? run.wm : undefined;
  const recipient = run?.recipient.trim() ?? "";
  const strip = opts.stripMeta ?? !!wm?.stripMeta;
  type Done = {
    item: PacketItem; title: string; fileName: string; data: Uint8Array;
    marked: boolean; cleaned: boolean; flattened: boolean; note: string;
    failure?: PacketFailure; omit: boolean; material?: PacketMaterial;
  };
  const one = async (i: number, item: PacketItem): Promise<Done> => {
    abort();
    const doc = item.document!;
    const title = packetItemTitle(item, s.docType(doc.typeID)?.name);
    const src = folder.abs(doc.filePath);
    let ext = extname(src) || "pdf";
    const id = packetItemID(item), expected = opts.reviewed?.[id];
    const dataRead = await p.readBytes(src).catch(e => { if (expected) throw new PacketSourceChangedError(title); throw e; });
    let data = dataRead;
    if (expected && await sha256Bytes(data) !== expected) throw new PacketSourceChangedError(title);
    abort();
    const kind = kindOf(src);
    // 审阅入口已把旧设置解析为本次逐项 ID。临时件不得继承同类模板件的签名保护或跳过决定。
    const want = !!wm && !wm.skip.includes(id) && (!!reviewGuard || !wm.skip.includes(legacyPacketItemID(item)));
    const info = kind === "pdf" ? inspectPDF(data) : undefined;
    let marked = false, cleaned = false, flattened = false, converted = false;
    // 新计划的逐项决定绑定刚才复核过的原件，重试时不会因某次转换偶然成功而改变取舍。
    const choice = reviewGuard ? opts.failed?.[id] : undefined;
    let failure: PacketFailure | undefined, omit = choice === "omit";
    const notes: string[] = [];
    if (choice === "asis") notes.push("处理失败，经确认原样放入");

    onItem?.(i, "run", "");
    const canProcess = kind !== "other" && !info?.encrypted && !(info?.signed && !want);
    if (!choice && canProcess && (want || strip)) {
      const text = want ? resolveText(wm!.settings, wmContext(item, t, c, s, recipient)) : "";
      if (want && !text) throw new Error(emptyWatermarkMessage);
      try {
        if (kind === "pdf") {
          const onPage = (n: number, total: number) => onItem?.(i, "run", `第 ${n} / ${total} 页`);
          if (want && wm!.settings.flatten) {
            data = await flattenPDF(data, text, wm!.settings, { stripMeta: true, signal, onPage });
            flattened = true;
          } else {
            data = await watermarkPDF(data, text, want ? wm!.settings : null, { stripMeta: strip, signal, onPage });
          }
        } else {
          const image = want ? await watermarkImage(data, ext.toLowerCase(), text, wm!.settings) : await reencodeImage(data, ext.toLowerCase());
          data = image.bytes;
          ext = image.ext;
        }
        marked = want && !!text;
        cleaned = strip || flattened;
      } catch (e) {
        if (signal?.aborted) throw e;
        const reason = kind === "pdf" ? "PDF 无法读取" : "图片无法读取";
        const id = packetItemID(item);
        const choice = opts.failed?.[id];
        if (!choice) failure = { id, title, reason };
        omit = choice === "omit";
        notes.push(reason);
      }
    }
    if (wm || strip) {
      if (info?.encrypted) notes.push("文件已加密");
      if (info?.signed) notes.push(marked ? "原件带电子签名，本副本签名已失效" : "保留原电子签名");
      if (flattened) notes.push("已压平");
      if (wm && !marked) notes.push(kind === "other" || info?.encrypted || want ? "无法加水印" : "未加水印");
      if (strip && !cleaned) notes.push("未清除文件信息");
      if (notes.length && !marked && !cleaned) notes.unshift("原样放入");
    }
    if (item.maxAgeMonths !== undefined) notes.push(recencyText(item));
    if (item.problem) notes.push(item.problem);
    // rc.10（P1-5）：图片也输出成 PDF（每份材料一个可打开的 PDF）
    if (kind === "image" && !choice && !omit && !failure) {
      try { data = await imageToPDF(data, ext); converted = true; ext = "pdf"; notes.push("图片已转为 PDF"); }
      catch {
        abort();
        if (reviewGuard) failure = { id, title, reason: "图片无法转为 PDF" };
        else notes.push("图片无法转为 PDF，原样放入");
      }
    }
    abort();
    const exception: PacketMaterial["exception"] = choice ? "failed" : info?.encrypted ? "encrypted" :
      info?.signed && !marked ? "signed" : kind === "other" ? "unsupported" : wm && !marked ? "skipped" : undefined;
    const material = reviewGuard && expected ? { documentID: doc.id, sourceSHA256: expected, watermarked: marked,
      cleaned, flattened, converted, exception } : undefined;
    onItem?.(i, "done", omit ? "未放入" : marked ? "已加水印" : cleaned ? "已清除文件信息" : "原样放入");
    return { item, title, fileName: `${safeName(title)}.${ext}`, data, marked, cleaned, flattened, note: notes.join(" · "), failure, omit, material };
  };
  // 两份并行：读写和 PDF 处理交错，整体更快；结果按清单顺序装入。
  const results: Done[] = new Array(included.length);
  let next = 0, finished = 0;
  onProgress?.(0, included.length + 1, included[0] ? packetItemTitle(included[0]) : "目录");
  const worker = async () => {
    while (next < included.length) {
      const i = next++;
      try {
        results[i] = await one(i, included[i]);
        onProgress?.(++finished, included.length + 1, included[next] ? packetItemTitle(included[next]) : "目录");
      } catch (e) {
        next = included.length;
        throw e;
      }
    }
  };
  // 任一任务失败也等另一份结束，防止重试收到上一次的进度或读到混用的选项。
  const workers = await Promise.allSettled([worker(), worker()]);
  for (const w of workers) if (w.status === "rejected") throw w.reason;
  abort();
  const failures = results.flatMap((r) => (r.failure ? [r.failure] : []));
  if (failures.length) throw new PacketFailuresError(failures);
  const omitted = results.filter(r => r.omit);
  const omittedTitles = omitted.map(r => r.title);
  const kept = results.filter((r) => !r.omit);
  if (reviewGuard && !kept.length) throw new EmptyPacketError("没有可放入的文件。");
  // 未随包发送的个人证件不在对外目录中披露姓名。
  const missingTitle = (item: PacketItem) => reviewGuard && item.isPersonal ? item.category :
    packetItemTitle(item, item.document ? s.docType(item.document.typeID)?.name : undefined);
  const missingMaterials = [
    ...missing.map((item) => ({ title: missingTitle(item), reason: packetReason(item) })),
    ...omitted.map(({ item }) => ({ title: missingTitle(item), reason: "处理失败，未放入" })),
  ];
  const done = missingMaterials.length === 0;
  const finalBase = packetBaseName(c, t, s, done, wm ? recipient : undefined);
  const watermarked = kept.filter((r) => r.marked).length;
  const sample = wm && watermarked ? resolveText(wm.settings, { day: s.today, fileName: "【文件名称】", fileNameEn: "[File name]", company: c.name, packet: t.name, recipient }) : "";
  const entries = kept.map((r, index) => ({ path: `${finalBase}/${two(index + 1)} ${r.fileName}`, data: r.data }));
  abort();
  onProgress?.(included.length, included.length + 1, "目录");
  const checklist: PacketChecklistData = {
    company: c.name,
    purpose: t.name,
    day: D.long(s.today),
    files: kept.map((result, index) => ({
      number: index + 1,
      fileName: result.fileName,
      issueText: result.item.document?.issueDate ?? "未注明",
      warning: result.note || undefined,
    })),
    missing: missingMaterials,
    summary: wm || strip ? {
      total: kept.length,
      watermarked: wm ? watermarked : undefined,
      cleaned: strip ? kept.filter((result) => result.cleaned).length : undefined,
      watermarkText: sample || undefined,
    } : undefined,
  };
  const toc = await writePacketChecklistPDF(checklist);
  entries.unshift({ path: `${finalBase}/00 目录.pdf`, data: toc });
  abort();
  const zip = await writeZip(entries, (a, b) => onProgress?.(included.length, included.length + 1, `压缩 ${a} / ${b}`));
  abort();
  if (opts.checkArchive) { await opts.checkArchive(); abort(); }
  let out: string;
  const base = opts.outName?.replace(/\.zip$/i, "").trim() || finalBase;
  if (reviewGuard) out = await writeNewPacketZip(opts.outDir ?? folder.packetsDir, base, zip, abort);
  else if (opts.outPath) { await p.writeBytes(opts.outPath, zip); out = opts.outPath; }
  else out = await writeUnique(opts.outDir ?? folder.packetsDir, safeName(base), "zip", zip);
  // 明确覆盖的旧入口写完后不再删除目标。新计划在发布函数内完成最后一次取消检查。
  if (!reviewGuard && !opts.outPath && signal?.aborted) { await p.removeFile(out).catch(() => {}); abort(); }
  let recordID: string;
  try {
    // 大包复制期间同步盘可能已写入另一条历史，不能直接覆盖。
    if (opts.checkArchive) await opts.checkArchive();
    check();
    recordID = crypto.randomUUID();
    s.commit((d) => {
      d.sends.unshift({ id: recordID, companyID: c.id, at: new Date().toISOString(), day, packetID: t.id, packetName: t.name, recipient,
        ...(reviewGuard ? { materials: kept.map(r => r.material!) } : {}),
        watermarkText: sample, files: kept.length, watermarked, flattened: kept.some((r) => r.flattened), missing: missingMaterials.length, path: out,
        watermark: wm ? structuredClone(wm) : undefined, stripMeta: strip });
      if (d.sends.length > 500) d.sends.length = 500;
    });
  } catch { throw new PacketPublishedError(out); }
  return { recordID, includedItemIDs: kept.map((r) => packetItemID(r.item)), missingMaterials, path: out, files: kept.length, watermarked, missing: missingMaterials.length, complete: done, missingTitles: missing.map(missingTitle), lostTitles, omittedTitles };
}

// MARK: 全部材料

export function exportPlan(c: Company, s: Store) {
  const items = s.archive(c);
  const old = s.data.documents.filter((d) => d.owner.kind === "company" && d.owner.id === c.id && d.supersededBy).length;
  return { included: items.filter((i) => i.document), excluded: items.filter((i) => !i.document), oldVersions: old };
}

export async function exportAll(c: Company, s: Store, includeOld: boolean, onProgress?: (a: number, b: number) => void): Promise<string> {
  const p = platform();
  const plan = exportPlan(c, s);
  const base = safeName(`${c.name}_全部材料_${stampOf(s)}`);
  const entries: { path: string; data: Uint8Array }[] = [];
  const rows: string[][] = [["序号", "条目", "状态", "签发日期", "到期日期", "文件名", "备注"]];
  const incLines: string[] = [];
  const nameOf = (i: ArchiveItem) => i.type?.name ?? "未知条目";
  const lostLines: string[] = [];
  const present: ArchiveItem[] = [];
  for (const item of plan.included) {
    if ((await p.stat(s.fileURL(item.document!))).exists) present.push(item);
    else lostLines.push(`${nameOf(item)}：文件不在数据文件夹里，可能还没同步过来`);
  }
  for (const [i, item] of present.entries()) {
    const d = item.document!;
    const num = two(i + 1);
    const src = s.fileURL(d);
    const name = safeName(`${num} ${nameOf(item)}${d.issueDate ? `_${d.issueDate}` : ""}`) + "." + (extname(src) || "pdf").toLowerCase();
    entries.push({ path: `${base}/${name}`, data: await p.readBytes(src) });
    const exp = expiryOf(d, item.type);
    const note = d.notes || item.note;
    rows.push([num, nameOf(item), archiveStateLabel(item.state), d.issueDate ?? "", expiryLabel(d, item.type), name, note]);
    let line = `${num}  ${nameOf(item)}`;
    if (d.issueDate) line += `，签发 ${d.issueDate}`;
    if (exp) line += `，到期 ${exp}`;
    if (stateNeedsAttention(item.state)) line += `〔${archiveStateLabel(item.state)}〕`;
    if (note) line += `（${note}）`;
    incLines.push(line);
  }
  if (includeOld) {
    const olds = s.data.documents.filter((d) => d.owner.kind === "company" && d.owner.id === c.id && d.supersededBy);
    for (const [i, d] of olds.entries()) {
      const src = s.fileURL(d);
      if (!(await p.stat(src)).exists) continue;
      const name = safeName(`${String(i + 1).padStart(4, "0")} ${s.docType(d.typeID)?.name ?? "文件"}${d.issueDate ? `_${d.issueDate}` : ""}_旧版`) + "." + (extname(src) || "pdf").toLowerCase();
      entries.push({ path: `${base}/旧版/${name}`, data: await p.readBytes(src) });
    }
  }
  const exLines: string[] = [], naLines: string[] = [];
  for (const item of plan.excluded) {
    // 5.3：按保管范围说明为什么没有附上
    const why = item.custody === "na" ? "不适用或不归我保管" : archiveStateLabel(item.state);
    const line = `${nameOf(item)}：${why}${item.note ? `（${item.note}）` : ""}`;
    (item.custody === "na" || item.custody === "outOfScope" || isNotApplicable(item.state) ? naLines : exLines).push(line);
    rows.push(["", nameOf(item), why, "", "", "", item.note]);
  }
  const summary = s.companySummary(c);
  const sections: PDFSection[] = [{ heading: `已包含（${incLines.length} 份）`, lines: incLines, alert: false }];
  exLines.push(...lostLines);
  if (exLines.length) sections.push({ heading: `未包含（${exLines.length} 项）`, lines: exLines, alert: true });
  if (naLines.length) sections.push({ heading: `不适用（${naLines.length} 项）`, lines: naLines, alert: false });
  sections.push({ heading: "公司资料摘要", lines: summary.split("\n"), alert: false });
  const toc = await writePDF(c.name, `档案材料　${D.long(s.today)}　共 ${incLines.length} 份` + (exLines.length ? `，另有 ${exLines.length} 项未包含` : ""), sections,
    exLines.length ? "“未包含”的条目已在目录中注明原因（未取得、外部保管或尚未归档）。" : undefined);
  entries.unshift({ path: `${base}/00 目录.pdf`, data: toc }, { path: `${base}/00 目录.xlsx`, data: await writeXLSX("目录", rows) },
    { path: `${base}/00 公司资料摘要.txt`, data: new TextEncoder().encode(summary) });
  const zip = await writeZip(entries, onProgress);
  return await writeUnique(s.folder.packetsDir, base, "zip", zip);
}

// MARK: 交办文字

export { obligationMessage } from "../domain/filingText";

/** 只复制，由用户自己粘贴发送。 */
export async function copyHandoff(party: Party, list: Obligation[], nudge = false) {
  const text = handoffText(party, list, nudge);
  await platform().copyText(text);
}

export async function copyMessage(list: Obligation[], nudge = false) {
  const text = messageText(list, nudge);
  await platform().copyText(text);
}

// MARK: 提醒

export interface Reminder { id: string; at: number; title: string; body: string }

/** 所有即将到来的提醒（主设备在应用运行时按时发出）。 */
export function upcomingReminders(s: Store, now = Date.now()): Reminder[] {
  if (s.isLoading || s.loadFailed) return [];
  const at = (day: D.Day) => new Date(reminderLocalDateTime(day, s.data.settings)).getTime();
  const out: Reminder[] = [];
  if (s.complianceOn) for (const o of s.openObligations) {
    for (const d of reminderDays(o, s.data.settings)) {
      const fire = at(d);
      if (fire <= now) continue;
      const left = D.daysBetween(d, o.due);
      const draft = s.trust(o).kind === "confirmed" ? "" : "（规则待核对）";
      let body = o.company.name;
      const p = s.responsibleParty(o);
      if (p) {
        const st = obligationStatus(o);
        body += st === "pending" ? `。尚未交给${latinPadStart(p.name)}。` : st === "drafted" ? `。给${latinPad(p.name)}的消息尚未确认发出。` : `。${latinPadEnd(p.name)}正在办理。`;
      }
      out.push({ id: `charter.${o.key}|${d}`, at: fire, title: (left === 0 ? `今天截止：${o.rule.name}` : `${left} 天后截止：${o.rule.name}`) + draft, body });
    }
    const follow = s.filingFollowUp(o);
    if (follow) {
      const fire = at(follow.due);
      // 同一事项再次确认联系后，新一轮提醒不应被上一轮的通知去重记录吞掉。
      if (fire > now) out.push({ id: `charter.follow|${o.key}|${follow.since}`, at: fire, title: `需要催办：${o.rule.name}`, body: `${o.company.name}，距上次联系已过 ${follow.days} 天。` });
    }
  }
  for (const doc of s.data.documents) {
    if (doc.supersededBy) continue;
    const exp = expiryOf(doc, s.docType(doc.typeID));
    if (!exp) continue;
    for (const before of s.data.settings.reminderDays) {
      const fire = at(D.addDays(exp, -before));
      if (fire <= now) continue;
      out.push({ id: `charter.doc|${doc.id}|${before}`, at: fire, title: `${before} 天后到期：${s.docType(doc.typeID)?.name ?? "文件"}`, body: s.nameOf(doc.owner) });
    }
  }
  return out.sort((a, b) => a.at - b.at);
}

/** 应用运行期间每分钟检查一次，到点就发系统通知；已发过的记在本机，不重复。 */
export function startReminderLoop(s: Store): () => void {
  const p = platform();
  const tick = async () => {
    if (!s.isPrimaryDevice || s.isLoading || s.loadFailed || !remindersEnabled()) return;
    const sent = new Set<string>(JSON.parse(p.prefGet("sentReminders") ?? "[]"));
    const now = Date.now();
    const calendarOwns = systemCalendarOwnsReminders();
    const reminders = upcomingReminders(s, now - 36 * 3600 * 1000);
    // 5.x 仅按事项去重。保留最近 36 小时内已发的提醒，后续联系可独立提醒。
    let updated = false;
    for (const r of reminders) {
      if (!r.id.startsWith("charter.follow|") || !sent.delete(r.id.slice(0, r.id.lastIndexOf("|")))) continue;
      if (r.at <= now) sent.add(r.id);
      updated = true;
    }
    const due = reminders.filter((r) =>
      r.at <= now && r.at > now - 36 * 3600 * 1000 && !sent.has(r.id) && (!calendarOwns || r.id.startsWith("charter.follow|")));
    // 5.6.0（Figma 规范 24 通知）：同一时刻超过 3 条就合成一条，避免刷屏
    if (due.length > 3) { await p.notify(`有 ${due.length} 项提醒`, due.slice(0, 2).map((r) => r.title).join("；") + " 等，打开 Charter 查看"); due.forEach((r) => sent.add(r.id)); }
    else for (const r of due) { await p.notify(r.title, r.body); sent.add(r.id); }
    if (updated || due.length) p.prefSet("sentReminders", JSON.stringify([...sent].slice(-500)));
  };
  void tick();
  const timer = setInterval(() => void tick(), 60 * 1000);
  return () => clearInterval(timer);
}

// MARK: 日历

export const CALENDAR_SUBSCRIPTION_DAYS = 400;

/** 把未完成事项写成 iCalendar 文件，放在数据文件夹里：Outlook、Apple 日历、Google 日历都能订阅或导入。 */
export function calendarPath(s: Store): string { return platform().join(s.folder.root, `${safeName(s.data.settings.calendarName || "Charter")}.ics`); }

function icsTimestamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

// iCalendar 内容行每行最多 75 个 UTF-8 字节，续行的前导空格也占一个字节。
function foldCalendarLine(line: string): string {
  let result = "", bytes = 0;
  for (const character of line) {
    const code = character.codePointAt(0)!;
    const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    if (bytes + size > 75) {
      result += "\r\n ";
      bytes = 1;
    }
    result += character;
    bytes += size;
  }
  return result;
}

/** 日历文件的完整内容；stamp 为空时用于比较是否需要重写（不含生成时间）。 */
export function calendarText(s: Store, stamp = ""): string {
  const esc = (t: string) => t.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r\n?|\n/g, "\\n");
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Charter//CN", `X-WR-CALNAME:${esc(s.data.settings.calendarName)}`, "CALSCALE:GREGORIAN"];
  const limit = D.addDays(s.today, CALENDAR_SUBSCRIPTION_DAYS);
  for (const o of s.openObligations) {
    if (o.due > limit) continue;
    const event = filingCalendarEvent(s, o);
    const d = o.due.replace(/-/g, "");
    const next = D.addDays(o.due, 1).replace(/-/g, "");
    lines.push("BEGIN:VEVENT", `UID:${encodeURIComponent(o.key)}@charter`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${d}`, `DTEND;VALUE=DATE:${next}`,
      `SUMMARY:${esc(event.title)}`, `DESCRIPTION:${esc(event.notes)}`);
    for (const at of event.reminders ?? []) {
      // Resolve the local clock on the reminder day itself, including its daylight-saving offset.
      const trigger = icsTimestamp(new Date(at));
      lines.push("BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${esc(event.title)}`, `TRIGGER;VALUE=DATE-TIME:${trigger}`, "END:VALARM");
    }
    lines.push("END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(foldCalendarLine).join("\r\n");
}

export async function writeCalendarFile(s: Store): Promise<string> {
  const path = calendarPath(s);
  await platform().writeText(path, calendarText(s, icsTimestamp(new Date())));
  return path;
}

/**
 * 5.5.5：数据变化后同步日历文件。按最终内容判断是否重写（公司改名、换中介、改日历名都会更新）；
 * 改名时删掉旧文件，关闭“同步到日历”时删掉文件。
 */
let calendarState: { key: string; path: string | null } = { key: "", path: null };
export async function syncCalendarFile(s: Store) {
  const p = platform();
  const on = s.data.settings.calendarEnabled && s.complianceOn;
  const path = calendarPath(s);
  if (!on) {
    if (calendarState.path === null && calendarState.key === "off") return;
    calendarState = { key: "off", path: null };
    try { if ((await p.stat(path)).exists) await p.removeFile(path); } catch { /* 忽略 */ }
    return;
  }
  const key = path + "\n" + calendarText(s);
  if (key === calendarState.key) return;
  const old = calendarState.path;
  calendarState = { key, path };
  await writeCalendarFile(s);
  if (old && old !== path) { try { if ((await p.stat(old)).exists) await p.removeFile(old); } catch { /* 忽略 */ } }
}
export function resetCalendarFileState() { calendarState = { key: "", path: null }; }
