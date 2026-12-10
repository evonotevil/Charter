import { WatermarkExport } from "./WatermarkExport";
// 文件包、用途编辑、导出全部档案、文件详情。移植自 PacketView.swift、PurposeEditor.swift、ExportSheet.swift、DocumentSheet.swift。

import { ExtraTags, StatusTag, statusOfFreshness } from "./Status";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilePreview } from "./FilePreview";
import * as D from "../domain/day";
import { type Company, type Document, type NodeRef, type PacketTemplate, type PacketWatermark, archiveStateLabel, documentLabel, ref, sameRef, stateNeedsAttention, typeAppliesTo, latinPadEnd } from "../domain/models";
import { expiryOf, freshnessLabel } from "../domain/engine";
import { EvidenceSheet, LinkChips } from "./Evidence";
import type { PacketPreset } from "../state/router";
import { useApp } from "../state/hooks";
import { type PacketFailure, type PacketItem, type PacketResult, PacketFailuresError, PacketSourceChangedError, emptyWatermarkMessage, buildPacket, legacyPacketItemID, packetBaseName, wmContext, exportAll, exportPlan, packetIncluded, packetItemID, packetItemTitle, packetItems, packetMissing, packetReason, recencyText } from "../services/packets";
import { packetExtraItem, packetSkipped } from "../services/packets";
import { platform } from "../platform/platform";
import { Icon } from "../ui/Icon";
import { ActionMenu, Button, Popover, JurisdictionBadge, Checkbox, type Fate, FileFate, Note, OptionCard, PacketStepBar, ProgressBar, Tabs, useNarrow, ConfirmSheet, CopyTextSheet, DateField, FieldRow, FormGroup, Modal, Pill, Segmented, SelectField, SheetScaffold, Switch, TextField, divider, item } from "../ui/kit";
import { defaultPacketWatermark, inked, eligibilityPill, type PreviewFile, useEligibility, WatermarkPreview, WatermarkSettingsPanel, SignedConfirm } from "./PacketWatermark";
import { estimateSize, kindOf, resolveText, sizeLabel } from "../services/watermark";
import "./layout557.css";
import "./documentSheet.css";
import { ReissueRequestSheet, freshnessPill, statePill, useStageFile, refInfo, companyInfo } from "./common";
import { partialPacketFeedback } from "./fileFeedback";

const lastPurposeKey = (cid: string) => `packet.lastPurpose.${cid}`;

export function purposeSummary(p: PacketTemplate): string {
  const parts = [p.categories.length ? "需要" + p.categories.join("、") : "未选文件类别"];
  if (p.includeDirectorsPassports) parts.push("附现任董事护照");
  if (p.maxAgeMonths) parts.push(`限时文件须在 ${p.maxAgeMonths} 个月内签发`);
  return parts.join("；") + "。";
}

type Phase = { kind: "choosing" } | { kind: "building" } | { kind: "failed"; message: string } | { kind: "done"; result: PacketResult };
type RowState = { state: "wait" | "run" | "done"; note: string };
const lastDirKey = "packet.lastDir";

export function PacketView({ companyID: initialCompany, purposeID, recipient: initialRecipient, preset, onClose }: { companyID?: string; purposeID?: string; recipient?: string; preset?: PacketPreset; onClose: () => void }) {
  const { store } = useApp();
  const locked = !!initialCompany;
  const [companyID, setCompanyID] = useState<string>(initialCompany ?? store.data.companies[0]?.id ?? "");
  const packets = store.data.library.packets;
  const pickTemplate = (cid: string) => {
    if (purposeID && packets.some((p) => p.id === purposeID)) return purposeID;
    const last = platform().prefGet(lastPurposeKey(cid));
    return last && packets.some((p) => p.id === last) ? last : packets[0]?.id ?? "";
  };
  const [templateID, setTemplateID] = useState(() => pickTemplate(companyID));
  const [items, setItems] = useState<PacketItem[]>([]);
  const [phase, setPhase] = useState<Phase>({ kind: "choosing" });
  const [progress, setProgress] = useState<{ done: number; total: number }>({ done: 0, total: 0 });
  const [rowState, setRowState] = useState<RowState[]>([]);
  const [startedAt, setStartedAt] = useState(0);
  const [confirmPartial, setConfirmPartial] = useState(false);
  const [editing, setEditing] = useState<{ id?: string } | null>(null);
  const [reissue, setReissue] = useState<{ owner: NodeRef; typeIDs: string[] } | null>(null);
  const [note, setNote] = useState(false);
  const company = store.company(companyID);
  const [startUpload, uploadNode] = useStageFile();
  // beta.10：缺件就地上传，传完清单原地更新，不用离开窗口。
  const uploadMissing = (it: PacketItem) => {
    if (!company) return;
    const owner: NodeRef = it.isPersonal && it.ownerID ? ref("person", it.ownerID) : ref("company", company.id);
    const t = store.data.library.documentTypes.find((x) => x.category === it.category && x.owner === owner.kind && (owner.kind === "person" || !x.jurisdictions.length || x.jurisdictions.includes(company.jurisdiction)));
    void startUpload({ owner, typeID: t?.id });
  };
  const template = packets.find((p) => p.id === templateID);
  const fromTemplate = () => template?.watermark ?? defaultPacketWatermark();
  const fromPreset = () => { const base = preset?.wm ?? { ...fromTemplate(), enabled: false }; return { ...base, stripMeta: preset!.stripMeta }; };
  const [wm, setWmLocal] = useState<PacketWatermark>(() => (preset ? fromPreset() : fromTemplate()));
  /** 按发送记录再导出时，本次改动不写回用途。切换到别的用途后恢复正常。 */
  const presetFor = useRef<string | null>(preset ? templateID : null);
  const [recipient, setRecipient] = useState(initialRecipient ?? "");
  const [signedOK, setSignedOK] = useState<string[]>([]);
  const [askSigned, setAskSigned] = useState<{ id: string; title: string } | null>(null);
  const [step, setStepRaw] = useState(0);
  const [dir, setDir] = useState<"r" | "l">("r");
  const [previewIndex, setPreviewIndex] = useState(0);
  const [estimate, setEstimate] = useState<number | null>(null);
  const [focusRecipient, setFocusRecipient] = useState(false);
  const [nameEdit, setNameEdit] = useState<string | null>(null);
  const [askClose, setAskClose] = useState(false);
  const nameKey = `${companyID}|${templateID}|${recipient}|${wm.enabled}`;
  const lastNameKey = useRef(nameKey);
  useEffect(() => {
    if (lastNameKey.current === nameKey) return;
    lastNameKey.current = nameKey;
    if (nameEdit !== null) { setNameEdit(null); store.showToast("文件名已按新的模板、公司或接收方更新。"); }
  }, [nameKey]);
  const lastDir = platform().prefGet(lastDirKey);
  const [dest, setDest] = useState<{ kind: "packets" } | { kind: "last"; dir: string } | { kind: "path"; path: string }>({ kind: "packets" });
  const saveTimer = useRef<ReturnType<typeof setTimeout>>();
  const abort = useRef<AbortController | null>(null);
  useEffect(() => { if (presetFor.current === templateID) return; presetFor.current = null; setWmLocal(fromTemplate()); setSignedOK([]); }, [templateID]);
  const setWm = (w: PacketWatermark) => {
    setWmLocal(w); clearTimeout(saveTimer.current);
    if (presetFor.current === templateID) return;
    const id = templateID;
    saveTimer.current = setTimeout(() => store.saveLibrary((l) => { const t = l.packets.find((x) => x.id === id); if (t) t.watermark = structuredClone(w) as never; }), 400);
  };
  useEffect(() => () => clearTimeout(saveTimer.current), []);
  const reload = (keep = false) => {
    const fresh = company && template ? packetItems(template, company, store) : [];
    if (keep) {
      const was = new Map(items.map((i) => [packetItemID(i), i.included])); for (const i of fresh) { const v = was.get(packetItemID(i)); if (v !== undefined && i.document) i.included = v; }
      // rc.6：临时添加的文件在档案变动后保留（源文件已删除的去掉）
      for (const x of items) if (x.extra && x.document) { const d = company ? store.ownedDocuments(ref("company", company.id)).find((dd) => dd.id === x.document!.id) : undefined; if (d) fresh.push({ ...x, document: d }); }
    }
    setItems(fresh); setPhase({ kind: "choosing" }); if (!keep) setStepRaw(0);
  };
  useEffect(() => reload(), [companyID, templateID]);
  // beta.14：就地上传或在别处改了文件后，清单原地刷新（保留勾选）
  const docsSeen = useRef(store.data.documents);
  useEffect(() => { if (docsSeen.current === store.data.documents) return; docsSeen.current = store.data.documents; if (phase.kind === "choosing") reload(true); }, [store.data.documents]);
  const included = packetIncluded(items), missing = packetMissing(items);
  const complete = missing.length === 0;
  const [reviewRevision, setReviewRevision] = useState(0);
  const elig = useEligibility(items, store, wm.enabled, reviewRevision);
  const refreshReview = useCallback((title: string) => {
    setSignedOK([]);
    setPreviewIndex(0);
    setReviewRevision(n => n + 1);
    setPhase({ kind: "choosing" });
    setStepRaw(0);
    store.showToast(new PacketSourceChangedError(title).message);
  }, [store]);
  const canWM = (id: string) => { const e = elig[id]; return !!e && e.ok; };
  const legacy = new Map(items.map((i) => [packetItemID(i), legacyPacketItemID(i)]));
  const skipOf = (id: string) => { const e = elig[id]; return wm.skip.includes(id) || wm.skip.includes(legacy.get(id) ?? "") || !e || !e.ok || ("signed" in e && !signedOK.includes(id)); };
  /** 5.5.5：资格检查还没完成的文件（不能当作“原样”）。 */
  const checking = wm.enabled ? included.filter((i) => !elig[packetItemID(i)]) : [];
  const wmItems = wm.enabled ? included.filter((i) => !skipOf(packetItemID(i))) : [];
  const effective: PacketWatermark = { ...wm, settings: inked(wm.settings), skip: items.map(packetItemID).filter(skipOf) };
  const needsRecipient = wmItems.length > 0 && wm.settings.parts.some((p) => p.kind === "tag" && p.tag === "recipient") && !recipient.trim();
  const steps = wm.enabled ? ["选文件", "水印", "导出"] : ["选文件", "导出"];
  const stage = wm.enabled ? (["files", "watermark", "export"] as const)[step] : (["files", "export"] as const)[Math.min(step, 1)];
  const go = (n: number) => { setDir(n > step ? "r" : "l"); setStepRaw(n); };
  useEffect(() => {
    if (stage !== "export") return; let live = true;
    void Promise.all(included.map(async (i) => { const st = await platform().stat(store.fileURL(i.document!)); const bytes = st.size ?? 0; const flat = wm.enabled && wm.settings.flatten && !skipOf(packetItemID(i)) && kindOf(store.fileURL(i.document!)) === "pdf"; return { bytes, pages: Math.max(1, Math.round(bytes / 60_000)), flatten: flat }; }))
      .then((r) => live && setEstimate(estimateSize(r) + 40_000));
    return () => { live = false; };
  }, [stage, wm.settings.flatten, included.length, effective.skip.join()]);
  const typeName = (i: PacketItem) => (i.document ? store.docType(i.document.typeID)?.name : undefined);
  const title = (i: PacketItem) => packetItemTitle(i, typeName(i));
  // rc.6（规范 18）：模板只当起点——不需要的类别汇总一行；可从档案临时添加；导出时可存进模板
  const skipped = useMemo(() => (company && template ? packetSkipped(template, company, store) : []), [company, template, store.data]);
  const extras = items.filter((i) => i.extra);
  const required = items.filter((i) => !i.extra);
  const newCats = template ? [...new Set(extras.map((i) => i.category))].filter((c) => !template.categories.includes(c)) : [];
  const [savedToTemplate, setSavedToTemplate] = useState<string | null>(null);
  const addExtras = (docs: Document[]) => {
    if (!company) return;
    setItems((l) => [...l, ...docs.map((d) => {
      const tn = store.docType(d.typeID)?.name ?? "文件"; const lb = documentLabel(d, tn);
      const same = docs.filter((x) => x.typeID === d.typeID).length + l.filter((x) => x.document?.typeID === d.typeID).length > 1;
      return packetExtraItem(d, company, store, lb === tn && same && d.issueDate ? `${tn} · ${D.long(d.issueDate)}` : lb);
    })]);
    setSavedToTemplate(null);
  };
  const removeExtra = (id: string) => setItems((l) => l.filter((x) => packetItemID(x) !== id));
  const saveCatsToTemplate = () => {
    if (!template || !newCats.length) return;
    const id = template.id, cats = newCats;
    store.saveLibrary((lib) => { const t = lib.packets.find((x) => x.id === id); if (t) t.categories.push(...cats.filter((c) => !t.categories.includes(c))); });
    setSavedToTemplate(template.name);
  };
  const fateOf = (it: PacketItem): Fate => (!it.included ? "omit" : wm.enabled && !skipOf(packetItemID(it)) ? "wm" : "asis");
  const setFate = (i: number, f: Fate) => {
    const it = items[i], id = packetItemID(it);
    setItems(items.map((x, k) => (k === i ? { ...x, included: f !== "omit" } : x)));
    if (f === "wm") {
      const e = elig[id];
      if (e && e.ok && "signed" in e && !signedOK.includes(id)) { setAskSigned({ id, title: title(it) }); return; }
      if (wm.skip.includes(id)) setWm({ ...wm, skip: wm.skip.filter((x) => x !== id) });
    } else if (f === "asis" && wm.enabled && !wm.skip.includes(id)) { setWm({ ...wm, skip: [...wm.skip, id] }); setSignedOK(signedOK.filter((x) => x !== id)); }
  };
  const previewFiles: PreviewFile[] = wmItems.map(i => ({
    id: packetItemID(i), title: title(i), url: store.fileURL(i.document!), kind: kindOf(store.fileURL(i.document!)) === "image" ? "image" : "pdf",
    sha256: elig[packetItemID(i)].sha256!,
    text: company && template ? resolveText(wm.settings, wmContext(i, template, company, store, recipient)) : "",
  }));
  const emptyText = previewFiles.some(file => !file.text) && !needsRecipient;
  const fileName = company && template ? packetBaseName(company, template, store, complete, wm.enabled ? recipient : undefined) + ".zip" : "";
  const destLabel = dest.kind === "path" ? dest.path.replace(/[\\/][^\\/]*$/, "") : dest.kind === "last" ? dest.dir : store.folder.packetsDir;
  const shownName = dest.kind === "path" ? dest.path.split(/[\\/]/).pop()! : nameEdit ?? fileName;
  const [failures, setFailures] = useState<(PacketFailure & { choice: "omit" | "asis" })[] | null>(null);
  const build = async (decisions?: Record<string, "omit" | "asis">) => {
    if (!company || !template || emptyText || checking.length || needsRecipient) return;
    if (dest.kind !== "path") { const d = dest.kind === "last" ? dest.dir : store.folder.packetsDir; if (!(await platform().stat(d)).exists) { setPhase({ kind: "failed", message: `找不到保存位置：${d}。请换一个位置。` }); return; } }
    const ac = new AbortController(); abort.current = ac;
    setRowState(included.map(() => ({ state: "wait", note: "等待" })));
    setProgress({ done: 0, total: included.length + 1 }); setStartedAt(Date.now());
    setPhase({ kind: "building" });
    try {
      const result = await buildPacket(items, template, company, store, {
        watermark: wm.enabled ? { wm: effective, recipient } : undefined, signal: ac.signal,
        outDir: dest.kind === "last" ? dest.dir : undefined, outPath: dest.kind === "path" ? dest.path : undefined, outName: nameEdit ?? undefined, stripMeta: wm.stripMeta,
        failed: decisions,
        reviewed: Object.fromEntries(included.flatMap(item => {
          const id = packetItemID(item), hash = elig[id]?.sha256;
          return hash ? [[id, hash]] : [];
        })),
        onProgress: (done, total) => setProgress({ done, total }),
        onItem: (i, state, n) => setRowState((rs) => rs.map((r, k) => (k === i ? { state, note: state === "run" ? (n ? `处理中 · ${n}` : "处理中") : n } : r))),
      });
      const path = result.path;
      if (dest.kind !== "packets") platform().prefSet(lastDirKey, dest.kind === "path" ? path.replace(/[\\/][^\\/]*$/, "") : dest.dir);
      platform().prefSet(lastPurposeKey(company.id), template.id);
      setFailures(null);
      setPhase({ kind: "done", result });
      if (!result.complete) {
        const feedback = partialPacketFeedback(result.missingMaterials.map((material) => material.title));
        if (feedback) store.showToast(feedback, undefined, "", "missing");
      }
    } catch (e) {
      if (ac.signal.aborted) { setPhase({ kind: "choosing" }); store.showToast("已取消，未生成文件"); }
      else if (e instanceof PacketSourceChangedError) refreshReview(e.fileTitle);
      else if (e instanceof PacketFailuresError) { setPhase({ kind: "choosing" }); setFailures(e.failures.map((f) => ({ ...f, choice: "omit" as const }))); }
      else setPhase({ kind: "failed", message: e instanceof Error ? e.message : String(e) });
    } finally { abort.current = null; }
  };
  const sendNote = (result: PacketResult) => {
    const keptIDs = new Set(result.includedItemIDs);
    const inc = included.filter((item) => keptIDs.has(packetItemID(item)));
    const miss = result.missingMaterials.map(({ title, reason }) => `— ${title}：${reason}`);
    const lines = [`${company?.name ?? ""} ${latinPadEnd(template?.name ?? "")}文件包（${D.long(store.today)}）`, "", `已包含（${inc.length} 份）：`,
      ...inc.map((it, i) => `${String(i + 1).padStart(2, "0")} ${title(it)}${it.document?.issueDate ? `，${D.long(it.document.issueDate)}签发` : ""}`)];
    if (miss.length) lines.push("", `未包含（${miss.length} 项）：`, ...miss, "", "缺少的文件补齐后另行发送。");
    return lines.join("\n");
  };
  const building = phase.kind === "building";
  const elapsed = (Date.now() - startedAt) / 1000;
  const remain = progress.done > 0 ? Math.max(1, Math.round((elapsed / progress.done) * (progress.total - progress.done))) : null;

  const toc = <div className="col panel packet-toc">
    {stage === "export" && <span className="t-label muted">目录预览</span>}
    <div className="col packet-toc-group">
      <span className="t-title">{company?.name ?? "未选公司"}</span>
      <span className="t-meta muted">{template?.name ?? ""}文件包 · {D.long(store.today)}</span>
    </div>
    <div className="col packet-toc-group">
      <span className="t-row">已包含（{included.length} 份）</span>
      {included.map((it, i) => <div key={packetItemID(it)} className="row gap12 packet-toc-entry"><span className="num faint t-meta">{String(i + 1).padStart(2, "0")}</span><span>{title(it)}</span></div>)}
      {!included.length && <span className="packet-toc-entry muted">还没有放入任何文件。</span>}
    </div>
    {/* beta.15：已归档但这次没放入，与真正没有档案分开显示；口径与导出目录的“未选入 / 还没有这份文件”一致 */}
    {missing.some((it) => it.document) && <div className="col packet-toc-group">
      <span className="t-row">已归档、未放入（{missing.filter((it) => it.document).length} 份）</span>
      {missing.filter((it) => it.document).map((it) => <span key={packetItemID(it)} className="packet-toc-entry muted">— {title(it)}</span>)}
    </div>}
    {missing.some((it) => !it.document) && <div className="col packet-toc-group amber-text">
      <span className="t-row">尚缺（{missing.filter((it) => !it.document).length} 项）</span>
      {missing.filter((it) => !it.document).map((it) => <span key={packetItemID(it)} className="packet-toc-entry">— {packetItemTitle(it)}</span>)}
    </div>}
    {(wm.enabled || stage === "files") && <div className="col packet-toc-group packet-toc-watermark" aria-hidden={!wm.enabled}>
      <span className="t-row">水印（{wmItems.length} / {included.length} 份）</span>
      <span className="t-meta muted">{stage === "files" ? "目录页不加水印。" : "目录本身不加水印，这里会注明每份文件的处理方式。"}</span>
    </div>}
  </div>;

  // ---------- ① 选文件 ----------
  const filesStep = <div className="packet-files-layout">
    {!locked && <div className="row gap12 wrap packet-company-field"><span className="t-row">公司</span>
      <SelectField ariaLabel="公司" describe={(id) => companyInfo(store, id)} options={store.data.companies.map((c) => [c.id, c.name] as [string, string])} value={companyID} onChange={(v) => { setCompanyID(v); setTemplateID(pickTemplate(v)); }} placeholder="选择公司" minWidth={300} /></div>}
    <div className="row gap12 wrap packet-purpose-field"><span className="t-row">模板</span>
      {packets.length <= 4 ? <Segmented ariaLabel="模板" className="seg-scroll" options={packets.map((p) => [p.id, p.name] as [string, string])} value={templateID} onChange={setTemplateID} />
        : <SelectField ariaLabel="模板" options={packets.map((p) => [p.id, p.name] as [string, string])} value={templateID} onChange={setTemplateID} placeholder="选择模板" minWidth={240} />}
      {/* beta.18 RowActions：模板管理收进“…” */}
      <ActionMenu icon="ellipsis" ariaLabel="管理文件包模板" size="small" showsChevron={false} entries={[
        item("编辑这个模板…", "pencil", () => setEditing({ id: templateID }), { disabled: !template }),
        item("新建模板…", "plus", () => setEditing({})),
      ]} />
    </div>
    <div className="row gap12">
      <span className="col grow u-gap-2px"><span className="t-row">水印</span><span className="t-meta muted">{wm.enabled ? "只处理导出的副本。" : "导出的副本不加水印。"}</span></span>
      <Segmented ariaLabel="水印" options={[[false, "不加水印"], [true, "加水印"]]} value={wm.enabled} onChange={(enabled) => setWm({ ...wm, enabled })} />
    </div>
    <section className="packet-files-column" aria-label="清单">
      <div className="row baseline wrap gap8"><h3 className="t-row grow">清单</h3>
        <span className={`t-meta ${complete ? "muted" : "amber-text"} u-font-weight-fw-strong`}>需要 {required.length} 项 · 放入 {included.length} 份{wm.enabled ? ` · ${wmItems.length} 份加水印` : ""}</span></div>
      <div className="col gap12 packet-checklist-wrap"><div className="col panel-soft packet-checklist">
        {!items.length ? <p className="muted u-padding-16px">{!template ? "请先选择模板。" : !company ? "请先选择公司。" : skipped.length ? "这家公司不需要这个模板里的文件，可以从档案里添加。" : "这个模板没有要求任何文件。"}</p> :
          items.map((it, i) => {
            const id = packetItemID(it), pill = wm.enabled && it.document ? eligibilityPill(elig[id]) : null;
            return <div key={id}>
              {i > 0 && <div className="hairline u-margin-left-16px" />}
              <div className={`row gap12 packet-checklist-row ${fateOf(it) === "wm" && wm.enabled ? "pointer" : ""}`}
                onClick={() => { const k = wmItems.findIndex((x) => packetItemID(x) === id); if (k >= 0) setPreviewIndex(k); }}>
                {/* beta.28（Figma「左侧勾选 + 右侧水印控件」B）：行首勾选 = 放不放入；右侧“原样 / 加水印”只在放入且可加水印时出现 */}
                {it.document ? <span className="packet-include" onClick={(e) => e.stopPropagation()}><Checkbox checked={fateOf(it) !== "omit"} ariaLabel={`放入 ${title(it)}`}
                  onChange={(on) => setFate(i, on ? (wm.enabled && canWM(id) ? "wm" : "asis") : "omit")} /></span> : <span className="packet-include-gap" aria-hidden />}
                <span className="col grow u-gap-2px u-min-width-0">
                  <span className="row gap8"><span className={`t-row ellipsis ${it.document && fateOf(it) !== "omit" ? "" : "muted"}`}>{title(it)}</span>{it.extra && <Pill text="本次添加" kind="neutral" />}{pill && <Pill text={pill.text} kind={pill.kind} />}</span>
                  <span className={`t-meta ${it.problem ? "amber-text" : "muted"}`}>{it.problem ?? recencyText(it)}</span>
                </span>
                {it.document && wm.enabled && !elig[id] ? <span className="row gap8 t-meta muted"><span className="run-ring" aria-hidden />正在检查能否加水印…</span>
                  : it.document ? (fateOf(it) === "omit" ? <span className="t-meta muted">不放入</span>
                    : wm.enabled && canWM(id) ? <span onClick={(e) => e.stopPropagation()}><Segmented ariaLabel={`${title(it)}的处理方式`} radio className="seg-mini" value={fateOf(it)} onChange={(f) => setFate(i, f)} options={[["asis", "原样"], ["wm", "加水印"]]} /></span>
                    : null)
                  : <Button size="small" onClick={(e) => { e.stopPropagation(); uploadMissing(it); }}>上传</Button>}
                {it.extra && <span onClick={(e) => e.stopPropagation()}><Button kind="quiet" size="small" onClick={() => removeExtra(id)} ariaLabel={`移除 ${title(it)}`}>移除</Button></span>}
              </div>
            </div>;
          })}
      </div>
      {skipped.length > 0 && <span className="t-meta muted">已跳过 {skipped.length} 项：{skipped.map((x) => `${x.category}（${x.reason}）`).join("、")}</span>}
      {company && <ExtrasPicker company={company} taken={new Set(items.flatMap((i) => (i.document ? [i.document.id] : [])))} onAdd={addExtras} />}
      </div>
    </section>
    <section className="packet-files-column" aria-label="目录预览">
      <h3 className="t-row">目录预览</h3>
      {toc}
    </section>
  </div>;

  // ---------- ② 水印 ----------
  const watermarkStep = <div className="packet-watermark-layout">
    <div className="packet-watermark-settings"><WatermarkSettingsPanel wm={wm} onChange={setWm} recipient={recipient} onRecipient={setRecipient} focusRecipient={focusRecipient} onFocused={() => setFocusRecipient(false)} emptyText={emptyText} /></div>
    <div className="col grow gap12 packet-watermark-preview">
      <WatermarkPreview files={previewFiles} index={Math.min(previewIndex, Math.max(0, previewFiles.length - 1))} onIndex={setPreviewIndex} settings={inked(wm.settings)} onChanged={refreshReview} />
      {included.some((i) => kindOf(store.fileURL(i.document!)) === "other") && <Note>Word、Excel 等文件无法加水印，会原样放入，并在目录里注明。</Note>}
    </div>
  </div>;

  // 能清除文件信息的份数：可读的 PDF / 图片；带签名且不加水印的 PDF 保留原样。
  const cleanable = included.filter((i) => { const id = packetItemID(i), e = elig[id]; return !!e && e.ok && !("signed" in e && fateOf(i) !== "wm"); });
  const notCleanable = included.length - cleanable.length;
  // ---------- ③ 导出 ----------
  const blocked = checking.length ? "正在核对原件" : needsRecipient ? "水印里用了【接收方】，请先在“水印”一步填写接收方" : emptyText ? emptyWatermarkMessage : !included.length ? "还没有放入任何文件" : undefined;
  const pickPath = async () => { const p = await platform().saveDialog({ defaultName: shownName, extensions: ["zip"], title: "保存文件包" }); if (p) setDest({ kind: "path", path: p }); };
  const exportStep = <div className="row start gap24">
    <div className="col grow u-gap-20px u-min-width-0">
      {building ? <>
        <div className="row baseline gap8"><span className="t-title grow">正在生成…</span><span className="t-meta muted num">第 {Math.min(progress.done + 1, included.length)} / {included.length} 份{remain ? ` · 约 ${remain} 秒` : ""}</span></div>
        <ProgressBar value={progress.total ? progress.done / progress.total : 0} label="导出进度" />
        <div className="col panel-soft">
          {included.map((it, i) => { const r = rowState[i] ?? { state: "wait", note: "等待" }; return <div key={packetItemID(it)}>
            {i > 0 && <div className="hairline u-margin-left-16px" />}
            <div className="row gap12 u-padding-10px-16px">
              {r.state === "run" ? <span className="run-ring" aria-hidden /> : r.state === "done" ? <span className="state-dot done tick-pop" aria-hidden><Icon name="checkmark" size={12} /></span> : <span className="state-dot wait" aria-hidden />}
              <span className={`grow ${r.state === "wait" ? "muted" : "t-row"}`}>{title(it)}</span>
              <span className={`t-meta ${r.state === "run" ? "run-note" : "muted"}`}>{r.note}</span>
            </div></div>; })}
        </div>
        <span className="t-meta muted">每份文件处理完会打勾；取消后不会留下半成品。</span>
      </> : <>
        {phase.kind === "failed" && <Note tone="warn"><b>没有生成文件包</b><span className="t-meta selectable">{phase.message}</span></Note>}
        <section className="col gap8"><span className="t-row">保存到</span>
          <div className="row gap10">
            <SelectField options={[["packets", "文件包文件夹"] as [string, string], ...(lastDir ? [["last", "上次的位置"] as [string, string]] : []), ...(dest.kind === "path" ? [["path", "自选位置"] as [string, string]] : [])]}
              value={dest.kind} onChange={(v) => setDest(v === "last" && lastDir ? { kind: "last", dir: lastDir } : v === "path" ? dest : { kind: "packets" })} minWidth={180} />
            <div className="row gap8 grow t-meta muted u-min-width-0 u-height-40px u-padding-0-12px u-border-radius-r-input u-background-surface-sunken"><Icon name="folder" size={14} /><span className="ellipsis selectable" data-tip={destLabel}>{destLabel}</span></div>
            <Button size="small" onClick={() => void pickPath()}>更改…</Button>
          </div>
          <span className="t-meta muted">下拉里可选“上次的位置”；“更改…”打开系统存储窗口。</span>
        </section>
        <section className="col gap8"><span className="t-row">文件名</span>
          <TextField value={shownName} onChange={(v) => { if (dest.kind === "path") setDest({ kind: "path", path: dest.path.replace(/[^\\/]*$/, v) }); else setNameEdit(v); }} />
          <span className="t-meta muted">可以直接修改{wm.enabled && recipient ? "；接收方已写进文件名" : ""}。</span></section>
        <section className="col gap8"><span className="t-row">导出选项</span>
          <div className="row gap12 start">
            <OptionCard checked={wm.stripMeta} onChange={(stripMeta) => setWm({ ...wm, stripMeta })} icon="checkmark.shield" title="清除文件信息">去掉 PDF 的作者、标题、创建软件和照片的拍摄地点、时间。{wm.stripMeta ? ` 将清除 ${cleanable.length} / ${included.length} 份。` : ""}{notCleanable > 0 ? `带电子签名（不加水印时）、加密的 PDF 和 Word、Excel 等文件不会清除${wm.stripMeta ? `（${notCleanable} 份）` : ""}，目录里会逐份注明。` : ""}</OptionCard>
            {wm.enabled && <OptionCard checked={wm.settings.flatten} onChange={(flatten) => setWm({ ...wm, settings: { ...wm.settings, flatten } })} icon="doc.richtext" title="压平">每页转成图片再合成水印，水印无法被编辑器删除。文字不能再选中，文件会变大。</OptionCard>}
          </div></section>
        {blocked && <Note tone="warn" action={needsRecipient && wm.enabled ? <Button size="small" onClick={() => { go(1); setFocusRecipient(true); }}>去填写</Button> : undefined}>
          <b>还不能生成</b><span>{needsRecipient ? "水印文字里用了【接收方】，但还没有填写接收方。" : "还没有放入任何文件，请回到第一步选择。"}</span></Note>}
        <div className="row gap16 u-padding-12px-16px u-border-radius-r-control u-background-surface-sunken">
          <span className="t-row">{estimate === null ? "正在估算大小…" : `预计 ${sizeLabel(estimate)}`}</span>
          <span className="t-meta muted">{included.length} 份文件{wm.enabled ? ` · ${wmItems.length} 份加水印` : ""}</span></div>
        {(newCats.length > 0 || savedToTemplate) && template && <Note icon="doc.on.doc" action={savedToTemplate ? undefined : <Button size="small" onClick={saveCatsToTemplate}>存进“{template.name}”</Button>}>
          {savedToTemplate ? <span>已存进“{savedToTemplate}”，以后用这个模板会自动带上。</span>
            : <><b>这次比“{template.name}”模板多了 {extras.filter((i) => newCats.includes(i.category)).length} 份（{newCats.join("、")}）</b><span className="t-meta muted">不处理就只用这一次。</span></>}</Note>}
        {estimate !== null && estimate > 1024 ** 3 && <Note tone="warn">这个文件包预计超过 1 GB，生成会较慢。失败时可少放几份或关闭“合并图层”。</Note>}
      </>}
    </div>
    <div className="u-width-340px u-flex-none">{toc}</div>
  </div>;

  const R = phase.kind === "done" ? phase.result : null;
  const doneView = R && <div className="col u-align-items-center u-justify-content-center u-min-height-460px">
    <div className="col panel rise-in u-width-560px u-padding-32px u-gap-14px u-align-items-center u-text-align-center">
      <span className={`tick-pop result-badge ${R.complete ? "" : "warn"} u-animation-delay-160ms`}><Icon name="checkmark" size={28} /></span>
      <span className="t-headline">{R.complete ? "已生成文件包" : "已生成部分文件包"}</span>
      <span className="t-meta muted selectable">{R.path.split(/[\\/]/).pop()}</span>
      <div className="row gap8 u-justify-content-center"><Pill text={`${R.files} 份文件`} kind="neutral" />{R.watermarked > 0 && <Pill text={`${R.watermarked} 份已加水印`} kind="valid" />}{R.missing > 0 && <Pill text={`缺 ${R.missing} 项`} kind="warn" />}</div>
      {R.lostTitles.length > 0 && <Note tone="warn">生成时发现{R.lostTitles.map((x) => `“${x}”`).join("、")}的源文件不在了，已按缺件处理；目录、文件名和导出记录都已注明。</Note>}
      {R.omittedTitles.length > 0 && <Note tone="warn">{R.omittedTitles.map((x) => `“${x}”`).join("、")}处理失败，没有放入；目录里已注明。</Note>}
      <span className="t-meta muted">已记入公司页“文件包导出记录”。真正发出去后，可以在那里标为已发送。</span>
      <div className="row gap10 u-padding-top-6px">
        <Button onClick={() => void platform().reveal(R.path)}>{platform().os === "windows" ? "在资源管理器中显示" : "在访达中显示"}</Button>
        <Button onClick={() => setNote(true)}>复制发送说明</Button>
      </div>
    </div>
  </div>;

  const lastStep = steps.length - 1;
  const leading = phase.kind === "done" || building || step === 0 ? null : <Button kind="quiet" onClick={() => go(step - 1)}>上一步</Button>;
  const requestClose = () => (building ? setAskClose(true) : onClose());
  const trailing = phase.kind === "done" ? <Button kind="primary" onClick={onClose}>完成</Button>
    : building ? <><Button onClick={() => abort.current?.abort()}>取消</Button><Button kind="primary" disabled>正在生成…</Button></>
    : step < lastStep ? <Button kind="primary" disabled={!included.length || checking.length > 0 || (stage === "watermark" && emptyText)} title={stage === "watermark" && emptyText ? emptyWatermarkMessage : checking.length ? `正在检查 ${checking.length} 份文件能否加水印` : undefined} onClick={() => { if (stage === "watermark" && needsRecipient) { setFocusRecipient(true); return; } go(step + 1); }}>{`下一步：${steps[step + 1]}`}</Button>
    : <Button kind="primary" softDisabled={!!blocked} title={blocked} onClick={() => (complete ? void build() : setConfirmPartial(true))}>{phase.kind === "failed" ? "重试" : complete ? "生成文件包" : "生成部分文件包"}</Button>;

  return (
    <Modal onClose={requestClose}>
      <SheetScaffold title="准备文件包" context={company ? <><JurisdictionBadge code={company.jurisdiction} size={22} /><span>{company.name}</span></> : undefined} subtitle={company ? undefined : "按模板挑选每类文件的最新版本"} width={1120} height={820} fixedHeight onCloseButton={requestClose}
        headerCenter={<PacketStepBar watermarkEnabled={wm.enabled} stage={stage} done={phase.kind === "done"} />} leading={leading} trailing={trailing}>
        {phase.kind === "done" ? doneView : <div key={`${stage}`} className={dir === "r" ? "step-in-r" : "step-in-l"}>
          {stage === "files" ? filesStep : stage === "watermark" ? watermarkStep : exportStep}
        </div>}
      </SheetScaffold>
      {failures && <Modal onClose={() => setFailures(null)}>
        <SheetScaffold title={`有 ${failures.length} 份文件没能处理`} subtitle="这几份没能加水印，暂不放入。也可以改为原样放入。" width={640}
          leading={<Button kind="quiet" onClick={() => setFailures(null)}>取消导出</Button>}
          trailing={<Button kind="primary" onClick={() => { const d = Object.fromEntries(failures.map((f) => [f.id, f.choice])); void build(d); }}>{`继续生成（${included.length - failures.filter((f) => f.choice === "omit").length} 份）`}</Button>}>
          <div className="col gap12">
            <div className="col panel-soft">{failures.map((f, i) => <div key={f.id}>{i > 0 && <div className="hairline u-margin-left-16px" />}
              <div className="row gap12 u-padding-10px-14px-10px-16px">
                <span className="col grow u-gap-2px"><span className="t-row">{f.title}</span><span className="t-meta amber-text">{f.reason}</span></span>
                <FileFate label={f.title} limited value={f.choice} onChange={(v) => setFailures(failures.map((x) => (x.id === f.id ? { ...x, choice: v as "omit" | "asis" } : x)))} />
              </div></div>)}</div>
            {failures.some((f) => f.choice === "asis") && <Note tone="warn">原样放入的文件不会加水印，也不会清除文件信息；目录里会逐份注明。</Note>}
          </div>
        </SheetScaffold>
      </Modal>}
      {askClose && <ConfirmSheet title="取消导出并关闭？" message="正在生成的文件包会被丢弃，不会留下半成品。" cancelTitle="继续生成" confirmTitle="取消并关闭" destructive onClose={() => setAskClose(false)} onConfirm={() => { setAskClose(false); abort.current?.abort(); onClose(); }} />}
      {uploadNode}
      {confirmPartial && <ConfirmSheet title="生成部分文件包？" message={`目录和文件名会标明“部分文件包”，并列出缺少的 ${missing.length} 项。`} confirmTitle="生成部分文件包" onClose={() => setConfirmPartial(false)} onConfirm={() => { setConfirmPartial(false); void build(); }} />}
      {askSigned && <SignedConfirm title={askSigned.title} onClose={() => setAskSigned(null)} onConfirm={() => { setSignedOK([...signedOK, askSigned.id]); setWm({ ...wm, skip: wm.skip.filter((x) => x !== askSigned.id) }); }} />}
      {editing && <PurposeEditor purposeID={editing.id} onClose={() => setEditing(null)} onSaved={(id) => { if (id === templateID) reload(true); else setTemplateID(id); }} onDeleted={() => setTemplateID(store.data.library.packets[0]?.id ?? "")} />}
      {reissue && <ReissueRequestSheet owner={reissue.owner} typeIDs={reissue.typeIDs} onClose={() => setReissue(null)} />}
      {note && R && <CopyTextSheet title="发送说明" subtitle="可直接粘贴进邮件正文，列出包含的文件和缺少的文件。" initial={sendNote(R)} onClose={() => setNote(false)} />}
    </Modal>
  );
}

export function PurposeEditor({ purposeID, onClose, onSaved, onDeleted }: { purposeID?: string; onClose: () => void; onSaved?: (id: string) => void; onDeleted?: () => void }) {
  const { store } = useApp();
  const existing = store.data.library.packets.find((p) => p.id === purposeID);
  const isNew = !existing;
  const [draft, setDraft] = useState<PacketTemplate>(() => existing ? structuredClone(existing) : { id: `custom.${crypto.randomUUID().slice(0, 8).toLowerCase()}`, name: "", categories: [], includeDirectorsPassports: false });
  const [cats] = useState(() => [...new Set([
    ...store.data.library.documentTypes.map((t) => t.category).filter(Boolean),
    ...(existing?.categories ?? []),
  ])].sort((a, b) => a.localeCompare(b, "zh")));
  const [attempted, setAttempted] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const name = draft.name.trim();
  const taken = store.data.library.packets.some((p) => p.id !== draft.id && p.name === name);
  const nameError = taken ? "已有同名模板" : attempted && !name ? "请填写名称" : null;
  const contentError = attempted && !draft.categories.length && !draft.includeDirectorsPassports ? "至少选择一个文件类别，或打开“附上现任董事的护照”" : null;
  const canSave = !!name && !taken && (draft.categories.length > 0 || draft.includeDirectorsPassports);
  const selectedCats = cats.filter((c) => draft.categories.includes(c));
  const allCatsSelected = cats.length > 0 && selectedCats.length === cats.length;
  const setCategory = (category: string, selected: boolean) => setDraft({
    ...draft,
    categories: selected ? [...new Set([...draft.categories, category])] : draft.categories.filter((c) => c !== category),
  });
  const toggleAllCategories = () => setDraft({ ...draft, categories: allCatsSelected ? [] : cats });
  const ages = [...new Set([1, 3, 6, 12, ...(draft.maxAgeMonths ? [draft.maxAgeMonths] : [])])].sort((a, b) => a - b);
  const save = () => {
    setAttempted(true);
    if (!canSave) return;
    const p = { ...draft, name };
    store.saveLibrary((l) => { const i = l.packets.findIndex((x) => x.id === p.id); if (i >= 0) l.packets[i] = p as any; else l.packets.push(p as any); });
    onSaved?.(p.id);
    store.showToast(isNew ? `已创建模板 ${p.name}` : `已保存 ${p.name}`);
    onClose();
  };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title={isNew ? "新建模板" : "编辑模板"} subtitle="选择这个模板所需的文件类别。准备文件包时，Charter 会按它挑出每类最新的一份。" width={600} height={760} onSubmit={save}
        leading={!isNew ? <Button onClick={() => setConfirmDelete(true)}>删除模板</Button> : null}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" onClick={save}>{isNew ? "创建模板" : "保存"}</Button></>}>
        <div className="col u-gap-18px">
          <FormGroup title="基本信息"><FieldRow label="名称" error={nameError}><TextField value={draft.name} onChange={(v) => setDraft({ ...draft, name: v })} placeholder="例如：银行开户" invalid={taken} autoFocus={isNew} /></FieldRow></FormGroup>
          <div className="col gap6">
            <div className="purpose-category-group">
              <FormGroup>
                <div className="col gap8">
                  <div className="row u-justify-content-space-between u-min-height-34px">
                    <span className="row gap8"><span className="t-row">需要的文件类别</span><span className="t-meta muted purpose-category-count" aria-live="polite">已选 {selectedCats.length} / {cats.length} 类</span></span>
                    {cats.length > 0 && <Button className="purpose-category-bulk" kind="quiet" size="small" onClick={toggleAllCategories}>{allCatsSelected ? "取消全选" : "全选"}</Button>}
                  </div>
                  {!cats.length ? <span className="muted">还没有文件类型。先在“设置 → 法域与常备文件”里添加。</span> : (
                    <div className="u-display-grid u-grid-template-columns-1fr-1fr u-gap-10px-12px">
                      {cats.map((c) => <Checkbox key={c} checked={draft.categories.includes(c)} onChange={(on) => setCategory(c, on)}>{c}</Checkbox>)}
                    </div>
                  )}
                  {!contentError && <span className="t-meta muted">类别按文件类型的“通用类别”划分，跨法域把同类文件放在一起。</span>}
                </div>
              </FormGroup>
            </div>
            {contentError && <span className="ferror u-padding-left-4px">{contentError}</span>}
          </div>
          <FormGroup title="其他要求">
            <Switch checked={draft.includeDirectorsPassports} onChange={(v) => setDraft({ ...draft, includeDirectorsPassports: v })}>附上现任董事的护照</Switch>
            <FieldRow label="签发时限" hint="限时文件须在这个时间内签发。只约束“签发后若干个月有效”的文件，例如存续证明。">
              <SelectField options={[[0, "不限"] as [number, string], ...ages.map((m) => [m, `${m} 个月内`] as [number, string])]} value={draft.maxAgeMonths ?? 0} onChange={(v) => setDraft({ ...draft, maxAgeMonths: v || undefined })} minWidth={140} />
            </FieldRow>
          </FormGroup>
        </div>
      </SheetScaffold>
      {confirmDelete && <ConfirmSheet title={`删除模板“${name || "未命名"}”？`} message="删除后准备文件包时不再能选这个模板。已经生成的文件包不受影响。" confirmTitle="删除" destructive onClose={() => setConfirmDelete(false)}
        onConfirm={() => { store.saveLibrary((l) => { l.packets = l.packets.filter((p) => p.id !== draft.id); }); onDeleted?.(); setConfirmDelete(false); onClose(); }} />}
    </Modal>
  );
}

// MARK: - 导出全部档案

export function ExportSheet({ companyID, onClose }: { companyID: string; onClose: () => void }) {
  const { store, router } = useApp();
  const [includeOld, setIncludeOld] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [failure, setFailure] = useState<string | null>(null);
  const c = store.company(companyID);
  if (!c) return <Modal onClose={onClose}><SheetScaffold title="找不到这家公司" subtitle="它可能已被删除。" width={420} trailing={<Button kind="primary" onClick={onClose}>关闭</Button>}><span /></SheetScaffold></Modal>;
  const plan = exportPlan(c, store);
  const run = async () => {
    setWorking(true); setFailure(null); setProgress({ done: 0, total: 0 });
    try { setResult(await exportAll(c, store, includeOld, (done, total) => setProgress({ done, total }))); }
    catch (e) { setFailure((e instanceof Error ? e.message : String(e))); }
    finally { setWorking(false); }
  };
  return (
    <Modal onClose={() => !working && onClose()} dismissOnEscape={!working}>
      <SheetScaffold title="导出全部档案" subtitle={`${c.name}。导出为一个 ZIP，附目录和公司资料摘要。`} width={580} height={680}
        leading={result ? <Button onClick={() => void platform().reveal(result)}>{platform().os === "windows" ? "在资源管理器中显示" : "在访达中显示"}</Button>
          : <Button disabled={working} title="例如银行开户、审计、KYC：按清单挑选文件" onClick={() => router.open({ kind: "packet", companyID: c.id })}>按模板挑选导出…</Button>}
        trailing={result ? <Button kind="primary" onClick={onClose}>完成</Button> : <>
          <Button disabled={working} onClick={onClose}>取消</Button>
          <Button kind="primary" disabled={working || !plan.included.length} onClick={() => void run()}>{working ? "正在导出…" : failure ? "重试" : "导出 ZIP"}</Button>
        </>}>
        <div className="col u-gap-18px">
          {working && <Note icon="archivebox"><b className="num">{progress.total ? `正在写入 ${progress.done} / ${progress.total}…` : "正在准备目录…"}</b><ProgressBar value={progress.total ? progress.done / progress.total : 0} label="导出进度" /></Note>}
          {result && <Note tone="ok"><b>已导出</b><span className="t-meta selectable">{result.split(/[\\/]/).pop()}</span></Note>}
          {failure && <Note tone="warn"><b>导出失败</b><span className="t-meta selectable">{failure}</span></Note>}
          <FormGroup title={`将包含 ${plan.included.length} 份现行文件`}>
            {!plan.included.length && <span className="muted">还没有可以导出的文件。</span>}
            {plan.included.map((it, i) => (
              <div key={i} className="row baseline gap8">
                <span className="grow">{it.type?.name ?? "未知文件类型"}</span>
                {stateNeedsAttention(it.state) && <Pill text={archiveStateLabel(it.state)} kind={statePill(it.state)} />}
                <span className="t-meta muted num">{it.document?.issueDate ? `${D.long(it.document.issueDate)}签发` : "未注明签发日期"}</span>
              </div>
            ))}
          </FormGroup>
          {plan.excluded.length > 0 && <FormGroup title={`不包含 ${plan.excluded.length} 项，目录里会注明原因`}>
            {plan.excluded.map((it, i) => <div key={i} className="row baseline gap8"><span className="grow">{it.type?.name ?? "未知文件类型"}</span><span className="t-meta amber-text u-text-align-right">{it.note ? `${archiveStateLabel(it.state)}，${it.note}` : archiveStateLabel(it.state)}</span></div>)}
          </FormGroup>}
          {plan.oldVersions > 0 && <FormGroup title="选项"><Checkbox checked={includeOld} disabled={working || !!result} onChange={setIncludeOld}>同时导出 {plan.oldVersions} 份旧版文件（放在“旧版”文件夹）</Checkbox></FormGroup>}
          <span className="t-meta muted">另附：目录（PDF 和 Excel 各一份），以及根据已录入的公司、董事和持股关系生成的公司资料摘要。</span>
        </div>
      </SheetScaffold>
    </Modal>
  );
}

// MARK: - 文件详情

const forms = ["扫描件", "原件", "核证副本", "公证件", "海牙认证", "翻译件"];

// 用 pdf.js 逐页渲染：各平台 WebView 对内嵌 PDF 的支持不一致（Linux 完全不支持）。

export function DocumentSheet({ documentID, onClose }: { documentID: string; onClose: () => void }) {
  const [wmOpen, setWmOpen] = useState(false);
  const { store, router } = useApp();
  const [linking, setLinking] = useState(false);
  const orig = store.data.documents.find((d) => d.id === documentID);
  const [doc, setDoc] = useState<Document | undefined>(orig ? { ...orig } : undefined);
  const [reissue, setReissue] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [startStage, stageNode] = useStageFile();
  if (!doc) return <Modal onClose={onClose}><SheetScaffold title="找不到这份文件" subtitle="它可能已被移除。" width={420} trailing={<Button kind="primary" onClick={onClose}>关闭</Button>}><span /></SheetScaffold></Modal>;
  const set = (patch: Partial<Document>) => setDoc({ ...doc, ...patch });
  const f = store.freshness(doc);
  const t = store.docType(doc.typeID);
  const j = doc.owner.kind === "company" ? store.company(doc.owner.id)?.jurisdiction : undefined;
  const typeChoices: [string, string][] = store.data.library.documentTypes.filter((x) => x.owner === doc.owner.kind && (!j || typeAppliesTo(x, j))).map((x) => [x.id, x.name]);
  if (!typeChoices.some(([id]) => id === doc.typeID)) typeChoices.push([doc.typeID, t?.name ?? "未知类型"]);
  const owners: NodeRef[] = [...store.data.companies.map((c) => ref("company", c.id)), ...store.data.people.map((p) => ref("person", p.id))];
  if (!owners.some((r) => sameRef(r, doc.owner))) owners.push(doc.owner);
  const formChoices = forms.includes(doc.form) ? forms : [...forms, doc.form];
  const ruleExpiry = !doc.expiryDate ? expiryOf(doc, t) : undefined;
  const needsReissue = f.kind === "expired" || f.kind === "expiring" || f.kind === "needsUpdate";
  const waiting = store.openRequest(doc.owner, doc.typeID);
  const save = async () => {
    try {
      const u = await store.updateDocument(doc);
      let text = "文件信息已保存";
      if (orig && !sameRef(orig.owner, doc.owner)) text = `已改归属到 ${store.nameOf(doc.owner)}`;
      else if (orig && orig.typeID !== doc.typeID) text = `已改为“${store.docType(doc.typeID)?.name ?? "文件"}”`;
      store.showToast(text, u ? () => store.undoID(u) : undefined);
      onClose();
    } catch (e) { setSaveError((e instanceof Error ? e.message : String(e))); }
  };
  const reveal = platform().os === "windows" ? "在资源管理器中显示" : "在访达中显示";
  return (
    <Modal onClose={onClose}>
      <SheetScaffold className="document-sheet" title={t?.name ?? "文件"} subtitle={store.nameOf(doc.owner)} width={1056} height={760} fixedHeight onSubmit={() => void save()}
        leading={<>
          <ActionMenu title="更多" placement="top" entries={[
            ...(store.fileMissing(doc) ? [item("重新定位…", "folder", () => void store.relocateDocument(doc))] : [item("打开", "arrow.up.forward.app", () => void store.openDocument(doc)),
              item(reveal, "folder", () => void store.revealDocument(doc))]),
            item("归档新版…", "square.and.arrow.up", () => void startStage({ typeID: doc.typeID, owner: doc.owner, replaces: doc, form: doc.form, onArchived: (n) => setDoc({ ...n }) })),
            ...(store.fileMissing(doc) ? [] : [item("带水印导出…", "square.and.arrow.down", () => setWmOpen(true))]),
            divider,
            item("移到废纸篓…", "trash", () => { onClose(); setTimeout(() => router.open({ kind: "trashDocs", ids: [doc.id] }), 150); }, { destructive: true }),
          ]} />
          {saveError && <span className="row gap6 t-meta amber-text" title={saveError} aria-label={`无法保存：${saveError}`}><Icon name="exclamationmark.triangle.fill" /><span className="ellipsis u-max-width-240px">{saveError}</span></span>}
        </>}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" onClick={() => void save()}>保存</Button></>}>
        <div className="document-columns">
          <h2 className="t-section">文件预览</h2>
          <h2 className="t-section">文件信息</h2>
          <div className="document-preview">
            <FilePreview key={doc.filePath + (store.fileMissing(doc) ? "#missing" : "")} path={store.fileURL(doc)} onOpenOriginal={() => void store.openDocument(doc)}
              onRelocate={() => void store.relocateDocument(doc)} onReissue={() => void startStage({ typeID: doc.typeID, owner: doc.owner, replaces: doc, form: doc.form, onArchived: (n) => setDoc({ ...n }) })} />
          </div>
          <div className="document-info scroll" role="region" aria-label="文件信息">
            <section>
              <div className="document-basic-heading">
                <h3 className="t-row">基本信息</h3>
                <div className="row gap8 wrap">
                  <StatusTag s={statusOfFreshness(f)} showIcon={f.kind !== "valid"} />
                  {doc.needsUpdate && f.kind !== "needsUpdate" && <StatusTag s={statusOfFreshness({ kind: "needsUpdate" })} />}
                  <ExtraTags d={doc} t={t} />
                </div>
              </div>
              <FieldRow label="文件名"><TextField ariaLabel="文件名" value={doc.title ?? ""} onChange={(title) => set({ title: title || undefined })} placeholder={documentLabel({ originalFileName: doc.originalFileName }, t?.name)} /></FieldRow>
              <FieldRow label="类型"><SelectField ariaLabel="类型" indicator="chevron.down" options={typeChoices} value={doc.typeID} onChange={(typeID) => set({ typeID })} minWidth={0} /></FieldRow>
              <FieldRow label="归属"><SelectField ariaLabel="归属" indicator="chevron.down" describe={(r) => refInfo(store, r)} options={owners.map((r) => [r, store.nameOf(r)] as [NodeRef, string])} value={doc.owner} onChange={(owner) => set({ owner })} minWidth={0} keyOf={(r) => `${r.kind}:${r.id}`} /></FieldRow>
              <FieldRow label="形态"><SelectField ariaLabel="形态" indicator="chevron.down" options={formChoices.map((x) => [x, x] as [string, string])} value={doc.form} onChange={(form) => set({ form })} minWidth={0} /></FieldRow>
            </section>
            <section>
              <h3 className="t-row">日期</h3>
              <FieldRow label="签发日期"><DateField ariaLabel="签发日期" value={doc.issueDate} onChange={(issueDate) => set({ issueDate })} /></FieldRow>
              {(() => {
                // 5.3.2：到期日提示按类型说清楚——留空是否算长期
                const v = store.docType(doc.typeID)?.validity;
                const fixed = v === "permanent" || v === "untilChanged";
                const onDoc = !fixed && !ruleExpiry;
                return <>
                  <FieldRow label="到期日期" hint={ruleExpiry ? `留空时按规则算出：${D.long(ruleExpiry)}` : onDoc && !doc.expiryDate && !doc.noExpiry ? "留空会算作“未填日期”，计入需处理。" : undefined}>
                    <DateField ariaLabel="到期日期" value={doc.expiryDate} onChange={(expiryDate) => set({ expiryDate, ...(expiryDate ? { noExpiry: undefined } : {}) })}
                      placeholder={fixed ? "长期有效，无需填写" : ruleExpiry ? "留空按规则计算" : doc.noExpiry ? "长期有效" : "填写文件上的到期日"} relativeTo={doc.issueDate} />
                  </FieldRow>
                  {onDoc && <Checkbox checked={!!doc.noExpiry && !doc.expiryDate} disabled={!!doc.expiryDate} title={doc.expiryDate ? "已填写到期日" : undefined}
                    onChange={(on) => set({ noExpiry: on || undefined })}>文件上写明长期有效 / 没有到期日</Checkbox>}
                </>;
              })()}
            </section>
            <section>
              <h3 className="t-row">备注</h3>
              {doc.needsUpdate && <div className="row gap8"><span className="t-meta muted grow">公司信息有变更，这份文件可能需要更新。</span><Button size="small" kind="quiet" onClick={() => set({ needsUpdate: false })}>已确认无需更新</Button></div>}
              {t?.requiresSignature && <FieldRow label="签署日期" hint="这类文件需要签署；留空表示待签署。"><DateField ariaLabel="签署日期" value={doc.signedOn} onChange={(signedOn) => set({ signedOn })} placeholder="待签署" /></FieldRow>}
              <FieldRow label="备注"><TextField ariaLabel="备注" multiline rows={3} value={doc.notes} onChange={(notes) => set({ notes })} placeholder="可选" /></FieldRow>
            </section>
            <section>
              <h3 className="t-row">依据关联</h3>
              <div className="row gap8 wrap"><LinkChips doc={doc} onEdit={() => setLinking(true)} /><Button size="small" kind="quiet" onClick={() => setLinking(true)}>编辑关联…</Button></div>
            </section>
            <section>
              <h3 className="t-row">记录</h3>
              <FieldRow label="原始文件名"><span className="ellipsis selectable" title={doc.originalFileName}>{doc.originalFileName || "—"}</span></FieldRow>
              <FieldRow label="归档日期"><span>{D.long(doc.addedOn)}</span></FieldRow>
              <FieldRow label="Charter 副本"><span className="mono selectable t-meta u-overflow-wrap-anywhere">{doc.filePath}</span></FieldRow>
              <FieldRow label="原件位置" hint="导入时的位置，只作记录；Charter 不会改动原件。"><span className="mono selectable t-meta u-overflow-wrap-anywhere">{doc.sourcePath || "未记录（5.3 之前归档）"}</span></FieldRow>
              {(() => { const older = store.data.documents.filter((x) => x.supersededBy === doc.id); const newer = doc.supersededBy ? store.data.documents.find((x) => x.id === doc.supersededBy) : undefined;
                return <FieldRow label="版本">{newer ? <span>旧版，已被 {newer.issueDate ?? "新版"} 的版本替代</span> : <span>现行{older.length ? `，替代了 ${older.length} 个旧版` : ""}</span>}</FieldRow>; })()}
            </section>
          </div>
        </div>
        {stageNode}
      </SheetScaffold>
      {reissue && <ReissueRequestSheet owner={doc.owner} typeIDs={[doc.typeID]} onClose={() => setReissue(false)} />}
      {linking && orig && <EvidenceSheet doc={orig} onClose={() => setLinking(false)} />}
      {wmOpen && <WatermarkExport doc={doc} onClose={() => setWmOpen(false)} />}
    </Modal>
  );
}


/** rc.6（规范 18）：从这家公司的档案里临时添加文件。按类别分组、可搜索、可多选；已在清单里的灰显。 */
function ExtrasPicker({ company, taken, onAdd }: { company: Company; taken: Set<string>; onAdd: (docs: Document[]) => void }) {
  const { store } = useApp();
  const anchor = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const docs = store.ownedDocuments(ref("company", company.id));
  const label = (d: Document) => documentLabel(d, store.docType(d.typeID)?.name);
  const ql = q.trim().toLowerCase();
  const shown = docs.filter((d) => !ql || `${label(d)} ${store.docType(d.typeID)?.name ?? ""} ${d.originalFileName ?? ""}`.toLowerCase().includes(ql));
  const groups = new Map<string, Document[]>();
  for (const d of shown.filter((x) => !taken.has(x.id))) { const k = store.docType(d.typeID)?.category ?? "其他"; groups.set(k, [...(groups.get(k) ?? []), d]); }
  const inList = shown.filter((x) => taken.has(x.id));
  const close = () => { setOpen(false); setQ(""); setPicked(new Set()); };
  const toggle = (id: string, on: boolean) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; });
  return <>
    <span ref={anchor}><Button kind="quiet" size="small" icon="plus" className="packet-add-extra" onClick={() => setOpen(true)}>从这家公司的档案里添加…</Button></span>
    <Popover anchor={anchor} open={open} onClose={close} placement="top" ariaLabel="从档案添加文件" focusOnOpen className="packet-extras">
      <div className="packet-extras-search"><TextField value={q} onChange={setQ} placeholder="搜索这家公司的文件" ariaLabel="搜索这家公司的文件" /></div>
      <div className="packet-extras-list">
        {[...groups].map(([g, ds]) => <div key={g} className="col">
          <span className="t-label muted packet-extras-group">{g}</span>
          {ds.map((d) => <label key={d.id} className="row gap10 packet-extras-row"><Checkbox checked={picked.has(d.id)} onChange={(on) => toggle(d.id, on)} ariaLabel={label(d)} />
            <span className="grow ellipsis t-row">{label(d)}</span><span className="t-meta faint">{d.issueDate ? D.long(d.issueDate) : "未注明日期"}</span></label>)}
        </div>)}
        {inList.length > 0 && <div className="col"><span className="t-label muted packet-extras-group">已在清单里</span>
          {inList.map((d) => <div key={d.id} className="row gap10 packet-extras-row is-taken"><Checkbox checked disabled onChange={() => {}} ariaLabel={label(d)} /><span className="grow ellipsis">{label(d)}</span><span className="t-meta faint">已放入</span></div>)}</div>}
        {!shown.length && <p className="t-meta muted packet-extras-empty">{docs.length ? "没有找到匹配的文件。" : "这家公司还没有归档文件。"}</p>}
      </div>
      <div className="row gap8 packet-extras-foot"><span className="spacer" /><Button size="small" onClick={close}>取消</Button>
        <Button kind="primary" size="small" disabled={!picked.size} onClick={() => { onAdd(docs.filter((d) => picked.has(d.id))); close(); }}>{picked.size ? `添加 ${picked.size} 份` : "添加"}</Button></div>
    </Popover>
  </>;
}
