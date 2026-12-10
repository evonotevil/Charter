// beta.13：从文件详情直接带水印导出单份文件。沿用文件包的水印引擎和默认样式。
import { useState } from "react";
import type { Document } from "../domain/models";
import { useApp } from "../state/hooks";
import { platform } from "../platform/platform";
import { defaultWatermark, inspectPDF, watermarkImage, watermarkPDF } from "../services/watermark";
import { SignedConfirm } from "./PacketWatermark";
import { Button, Modal, SheetScaffold, TextField } from "../ui/kit";

const extOf = (p: string) => (/\.([a-z0-9]+)$/i.exec(p)?.[1] ?? "pdf").toLowerCase();

export function WatermarkExport({ doc, onClose }: { doc: Document; onClose: () => void }) {
  const { store } = useApp();
  const owner = store.nameOf(doc.owner);
  const [recipient, setRecipient] = useState("");
  const [purpose, setPurpose] = useState("仅供指定用途使用");
  const [busy, setBusy] = useState(false);
  const [askSigned, setAskSigned] = useState(false);
  const text = [recipient.trim() && `${recipient.trim()} 专用`, store.today, purpose.trim()].filter(Boolean).join(" ");
  const src = store.fileURL(doc);
  const ext = extOf(src);
  const canWM = ["pdf", "png", "jpg", "jpeg", "webp"].includes(ext);
  // beta.14：已签署或加密的 PDF 和文件包一样先确认，加水印会让电子签名失效
  const start = async () => {
    if (ext === "pdf") {
      try { const info = inspectPDF(await platform().readBytes(src)); if (info.encrypted) { store.setError("这份 PDF 有密码保护，不能加水印。"); return; } if (info.signed) { setAskSigned(true); return; } }
      catch (e) { store.setError(`读取失败：${(e as Error).message}`); return; }
    }
    void run();
  };
  const run = async () => {
    const base = `${owner} - ${store.docType(doc.typeID)?.name ?? "文件"}（水印）`;
    const dest = await platform().saveDialog({ defaultName: `${base}.${ext === "jpeg" ? "jpg" : ext}`, extensions: [ext], title: "带水印导出" });
    if (!dest) return;
    setBusy(true);
    try {
      const bytes = await platform().readBytes(src);
      const s = defaultWatermark();
      const out = ext === "pdf" ? await watermarkPDF(bytes, text, s, { stripMeta: true }) : (await watermarkImage(bytes, ext, text, s)).bytes;
      await platform().writeBytes(dest, out);
      store.showToast("已带水印导出。");
      onClose();
    } catch (e) { store.setError(`导出失败：${(e as Error).message}`); }
    finally { setBusy(false); }
  };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="带水印导出" subtitle={`${owner} · ${store.docType(doc.typeID)?.name ?? "文件"}`} width={480} onCloseButton={onClose}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" disabled={!canWM || busy} onClick={() => void start()}>{busy ? "正在导出…" : "导出"}</Button></>}>
        {canWM ? <div className="col gap14">
          <label className="col gap6"><span className="t-label muted">给谁</span><TextField value={recipient} onChange={setRecipient} placeholder="例如：汇丰银行" /></label>
          <label className="col gap6"><span className="t-label muted">模板</span><TextField value={purpose} onChange={setPurpose} /></label>
          <div className="col gap6"><span className="t-label muted">水印文字</span><div className="wm-preview-line">{text || "（空）"}</div></div>
        </div> : <span className="muted">这种格式不能加水印，只支持 PDF 和图片。</span>}
      </SheetScaffold>
      {askSigned && <SignedConfirm title={store.docType(doc.typeID)?.name ?? "这份文件"} onClose={() => setAskSigned(false)} onConfirm={() => { setAskSigned(false); void run(); }} />}
    </Modal>
  );
}
