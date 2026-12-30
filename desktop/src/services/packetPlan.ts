// 一次审阅对应一次导出。用户更改输入时重新准备，所有确认仅适用于刚才审阅的版本。
import { freeze } from "immer";
import { uuid, type PacketMaterial, type PacketWatermark } from "../domain/models";
import { comparePacketHistory } from "../domain/packetHistory";
import type { Store } from "../state/store";
import { defaultWatermark, kindOf, resolveText } from "./watermark";
import { selectPacketItems, type PacketSelectionOptions } from "./packetSelection";
import { PacketCleanupError } from "./packetOutput";
import {
  buildPacket, EmptyPacketError, legacyPacketItemID, packetItemID, packetItemTitle, packetReason,
  PacketFailuresError, PacketPublishedError, PacketSourceChangedError, wmContext, wmEligibility, type BuildOptions,
} from "./packets";

export interface PacketExportRequest extends PacketSelectionOptions {
  session: string;
  companyID: string;
  templateID: string;
  recipient?: string;
  /** 由用户明确选择参照记录，不把最近导出视为已经发送。 */
  compareWithRecordID?: string;
  watermark?: PacketWatermark;
  /** 默认保留签名。若请求在副本上加水印，必须核对本次审阅的签名失效提示。 */
  markSignedDocumentIDs?: readonly string[];
}

export interface PacketExportOptions extends Pick<BuildOptions, "signal" | "onProgress" | "onItem" | "outDir" | "outName" | "failed"> {
  acknowledged?: readonly string[];
}

export interface PacketRisk {
  id: string;
  kind: "partial" | "personal" | "outdated" | "signatureLoss" | "noWatermark" | "notCleaned";
  itemID?: string;
}

interface FileReview {
  id: string;
  documentID?: string;
  title: string;
  included: boolean;
  personal: boolean;
  extra: boolean;
  reason?: string;
  signed: boolean;
  exception?: Exclude<PacketMaterial["exception"], "failed">;
  watermarkText: string;
  stripMeta: boolean;
}

const invalid = (reason: string) => ({ kind: "invalid" as const, reason });

/** 清单中与本次选择或处理相关的字段。不因无关编辑（例如公司备注）中断导出。 */
function selection(s: Store, req: PacketExportRequest) {
  const company = s.company(req.companyID);
  const templates = s.data.library.packets.filter(t => t.id === req.templateID);
  if (!company || templates.length !== 1) return invalid("公司或用途模板已改变，请重新选择。");
  const template = templates[0];
  const selected = selectPacketItems(s, company, template, req);
  if (selected.kind !== "selected") return selected;
  const { items, skipped } = selected;
  const matches = req.compareWithRecordID === undefined ? [] : s.data.sends.filter(r => r.id === req.compareWithRecordID);
  if (req.compareWithRecordID !== undefined && (matches.length !== 1 || !req.compareWithRecordID.trim()))
    return invalid("无法唯一确定参照记录，请重新选择。");
  const previous = matches[0];
  const basis = JSON.stringify([company.name, template, previous, skipped, items.map(i => {
    const d = i.document;
    return [packetItemID(i), i.ownerName, i.included, i.problem, i.label, i.category, d?.id, d?.typeID,
      d && s.docType(d.typeID)?.name, d?.filePath, d?.issueDate, d?.expiryDate, d?.addedOn, d?.sha256];
  })]);
  return { kind: "selected" as const, company, template, items, skipped, basis, previous };
}

class PlanChanged extends Error {
  constructor(readonly kind: "sessionMismatch" | "unavailable" | "changed") { super(kind); }
}

function checkSession(s: Store, session: string) {
  if (session !== s.filingSession) throw new PlanChanged("sessionMismatch");
  if (s.isLoading || s.loadFailed || s.isImporting) throw new PlanChanged("unavailable");
}

function checkCancelled(signal?: AbortSignal) {
  if (signal?.aborted) throw new DOMException("已取消", "AbortError");
}

function failure(error: unknown) {
  if (error instanceof PlanChanged) return { kind: error.kind };
  if (error instanceof PacketSourceChangedError) return { kind: "changed" as const, title: error.fileTitle };
  if (error instanceof EmptyPacketError) return { kind: "empty" as const };
  if (error instanceof PacketCleanupError) return { kind: "cleanupFailed" as const, path: error.path };
  if (error instanceof DOMException && error.name === "AbortError") return { kind: "cancelled" as const };
  return { kind: "failed" as const };
}

export async function preparePacketExport(s: Store, input: PacketExportRequest, signal?: AbortSignal) {
  try {
    const req = structuredClone(input);
    checkSession(s, req.session);
    checkCancelled(signal);
    const selected = selection(s, req);
    if (selected.kind === "invalid") return selected;
    const { company, template, basis, skipped, items, previous } = structuredClone(selected);
    const day = s.today;
    const recipient = req.recipient?.trim() ?? "";
    const source = req.watermark ?? template.watermark ??
      { enabled: false, settings: defaultWatermark(), stripMeta: false, skip: [] };
    const { size, angle, opacity, style, lang, flatten, parts } = source.settings;
    if (![size, angle, opacity].every(Number.isFinite) ||
      !(size >= 1 && size <= 12 && angle >= -90 && angle <= 90 && opacity >= 1 && opacity <= 100))
      return invalid("请核对水印字号、角度和透明度。");
    const wm: PacketWatermark = {
      enabled: source.enabled, stripMeta: source.stripMeta, skip: source.skip,
      settings: { size, angle, opacity, style, lang, flatten, color: "#25352C",
        parts: parts.map(p => p.kind === "tag" ? { kind: "tag", tag: p.tag } : { kind: "text", text: p.text }) },
    };

    let data = s.data, missing = s.missingFiles;
    const check = (force = false) => {
      checkSession(s, req.session);
      if (day !== s.today) throw new PlanChanged("changed");
      if (!force && data === s.data && missing === s.missingFiles) return;
      const fresh = selection(s, req);
      if (fresh.kind !== "selected" || fresh.basis !== basis) throw new PlanChanged("changed");
      data = s.data;
      missing = s.missingFiles;
    };
    const checkDisk = async () => {
      check();
      const current = await s.packetDataCurrent();
      check(true);
      if (!current) throw new PlanChanged("unavailable");
    };
    const reviewed: Record<string, string> = Object.create(null);
    const planned: PacketMaterial[] = [];
    const risks: PacketRisk[] = [], files: FileReview[] = [];
    const flag = (kind: PacketRisk["kind"], itemID?: string) => risks.push({ kind, itemID, id: uuid() });
    const markSigned = new Set(req.markSignedDocumentIDs);
    const skip: string[] = [];
    const extraCategories = new Set<string>();
    for (const item of items) {
      checkCancelled(signal);
      check();
      const id = packetItemID(item), doc = item.document;
      const title = packetItemTitle(item, doc && s.docType(doc.typeID)?.name);
      const file: FileReview = { id, title, documentID: doc?.id, included: item.included, personal: item.isPersonal,
        extra: !!item.extra, reason: item.included ? item.problem : packetReason(item),
        signed: false, watermarkText: "", stripMeta: false };
      files.push(file);
      if (!item.included || !doc) continue;
      // 无水印、原样以及仅清除信息也核对实读内容，不能依赖归档时的摘要。
      const info = await wmEligibility(item, s, true);
      checkCancelled(signal);
      check();
      if (!info.sha256) {
        item.included = file.included = false;
        item.problem = file.reason = "源文件不可用";
        continue;
      }
      if (doc.sha256 && doc.sha256.toLowerCase() !== info.sha256)
        return { kind: "sourceMismatch" as const, documentID: doc.id, title };
      reviewed[id] = info.sha256;
      file.signed = !!info.signed;
      const wantsMark = wm.enabled && !wm.skip.includes(id) && !(item.isPersonal && wm.skip.includes(legacyPacketItemID(item)));
      const mark = wantsMark && info.ok && (!file.signed || markSigned.delete(doc.id));
      if (mark) {
        if (!recipient && wm.settings.parts.some(p => p.kind === "tag" && p.tag === "recipient"))
          return invalid("水印使用了接收方标签，请先填写接收方。");
        file.watermarkText = resolveText(wm.settings, wmContext(item, template, company, s, recipient));
        if (!file.watermarkText) return invalid("请至少添加一项水印文字或标签。");
        if (file.signed) flag("signatureLoss", id);
      } else {
        skip.push(id);
        file.exception = !info.ok ? (info.reason === "encrypted" ? "encrypted" : "unsupported") :
          file.signed ? "signed" : wm.enabled ? "skipped" : undefined;
        if (wm.enabled) flag("noWatermark", id);
      }
      const kind = kindOf(doc.filePath);
      const flattened = mark && wm.settings.flatten && kind === "pdf";
      file.stripMeta = (wm.stripMeta && info.ok && (!file.signed || mark)) || flattened;
      if (previous) planned.push({ documentID: doc.id, sourceSHA256: info.sha256, watermarked: mark,
        cleaned: file.stripMeta, flattened, converted: kind === "image", exception: file.exception });
      if (wm.stripMeta && !file.stripMeta) flag("notCleaned", id);
      if (item.isPersonal) flag("personal", id);
      if (item.problem) flag("outdated", id);
      if (item.extra && !template.categories.includes(item.category)) extraCategories.add(item.category);
    }
    if (markSigned.size) return invalid("所选签名文件已改变，请重新核对。");
    if (files.some(f => !f.included)) flag("partial");
    checkCancelled(signal);
    await checkDisk();
    checkCancelled(signal);
    const comparison = previous && comparePacketHistory(previous, {
      companyID: company.id, packetID: template.id, recipient, materials: planned, files: planned.length,
      watermarked: planned.filter(m => m.watermarked).length, flattened: planned.some(m => m.flattened),
    });
    const preview = freeze({ day, companyID: company.id, companyName: company.name, templateID: template.id,
      templateName: template.name, recipient, files, skipped, risks, extraCategories: [...extraCategories],
      compareWithRecordID: previous?.id, comparison, watermark: structuredClone(wm) }, true);
    let busy = false, published = false;
    let pending: string[] = [];
    const decisions: NonNullable<BuildOptions["failed"]> = Object.create(null);

    async function generate(options: PacketExportOptions = {}) {
      if (published) return { kind: "alreadyGenerated" as const };
      if (busy) return { kind: "busy" as const };
      busy = true;
      try {
        check();
        if (!files.some(f => f.included)) return { kind: "empty" as const };
        const required = risks.filter(r => !options.acknowledged?.includes(r.id));
        if (required.length) return { kind: "needsReview" as const, risks: required };
        const answers = Object.entries(options.failed ?? {});
        if (answers.length !== pending.length || answers.some(([id, v]) => !pending.includes(id) || (v !== "omit" && v !== "asis")))
          return invalid("请逐项确认本次处理失败的文件。");
        Object.assign(decisions, options.failed);
        checkCancelled(options.signal);
        await checkDisk();
        const result = await buildPacket(items, template, company, s, {
          reviewGuard: check, checkArchive: checkDisk, reviewed, failed: decisions,
          watermark: { wm: { ...wm, skip }, recipient }, stripMeta: wm.stripMeta,
          signal: options.signal, onItem: options.onItem, onProgress: options.onProgress,
          outDir: options.outDir, outName: options.outName,
        });
        published = true;
        await s.flushWrites();
        if (req.session !== s.filingSession || s.loadFailed || s.unsaved.has("sends") ||
          !s.data.sends.some(record => record.id === result.recordID))
          return { kind: "historyUnconfirmed" as const, path: result.path };
        return { kind: "generated" as const, result };
      } catch (error) {
        if (error instanceof PacketFailuresError) {
          pending = error.failures.map(f => f.id);
          return { kind: "processingFailed" as const, failures: error.failures };
        }
        if (error instanceof PacketPublishedError) {
          published = true;
          return { kind: "historyUnconfirmed" as const, path: error.path };
        }
        return failure(error);
      } finally { busy = false; }
    }

    /** 仅保存明确勾选的默认项。本次接收方、签名确认、逐件例外与文件 ID 均不进模板。 */
    async function saveDefaults(options: { watermark?: boolean; addCategories?: readonly string[] }) {
      if (busy) return { kind: "busy" as const };
      const categories = [...new Set(options.addCategories)];
      const saveWatermark = !!options.watermark;
      if ((!saveWatermark && !categories.length) || categories.some(c => !extraCategories.has(c)))
        return invalid("请选择本次可保存的默认设置。");
      busy = true;
      try {
        await checkDisk();
        check();
        s.saveLibrary(lib => {
          const target = lib.packets.find(t => t.id === template.id)!;
          if (saveWatermark) target.watermark = { enabled: wm.enabled, settings: structuredClone(wm.settings),
            stripMeta: wm.stripMeta, skip: [...(template.watermark?.skip ?? [])] };
          target.categories.push(...categories.filter(c => !target.categories.includes(c)));
        });
        await s.flushWrites();
        checkSession(s, req.session);
        return s.unsaved.has("library") ? { kind: "saveFailed" as const } : { kind: "saved" as const };
      } catch (error) { return failure(error); }
      finally { busy = false; }
    }
    return { kind: "ready" as const, preview, generate, saveDefaults };
  } catch (error) { return failure(error); }
}
