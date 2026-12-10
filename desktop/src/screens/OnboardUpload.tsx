import { CompanyNeedsSheet } from "./Scope";
import { useState } from "react";
import { hasFile, archiveItemName, ref, type Company } from "../domain/models";
import { useApp } from "../state/hooks";
import { quickArchive } from "../state/actions";
import type { Store } from "../state/store";
import { Icon } from "../ui/Icon";
import { Button, JurisdictionBadge, Modal, SheetScaffold } from "../ui/kit";
import { DropTarget } from "../ui/drop";
import { UploadProgress, useStageFile } from "./common";

export const onboardItems = (store: Store, c: Company) => store.archive(c).filter((i) => i.custody !== "na");

/** 底部左侧的进度说明（新建向导和单独窗口共用）。 */
export function OnboardProgress({ c }: { c: Company }) {
  const { store } = useApp();
  const items = onboardItems(store, c);
  const held = items.filter((i) => hasFile(i.state)).length;
  return <span className="t-small faint">{held === items.length ? "常备文件齐了。" : `还差 ${items.length - held} 份，之后在公司页也能继续上传。`}</span>;
}

export function onboardDone(store: Store, c: Company) {
  const items = onboardItems(store, c);
  return items.every((i) => hasFile(i.state));
}

/** 5.6：左边一次拖多份，右边按清单一项项来，随时可跳过。 */
export function OnboardUploadBody({ c }: { c: Company }) {
  const { store, router } = useApp();
  const [startStage, stageNode] = useStageFile();
  const [busy, setBusy] = useState(0);
  const [needs, setNeeds] = useState(false); // rc.8（P1-3）
  const items = onboardItems(store, c);
  const held = items.filter((i) => hasFile(i.state)).length;
  const onDrop = async (paths: string[]) => {
    setBusy(paths.length);
    let left: string[] = [];
    try { left = await quickArchive(store, paths, c.id); } finally { setBusy(0); }
    const archived = paths.length - left.length;
    if (archived > 0) store.showToast(`已归档 ${archived} 份${left.length ? `，${left.length} 份需要你确认` : ""}。`);
    if (left.length === 1) void startStage({ owner: ref("company", c.id), path: left[0] });
    else if (left.length > 1) router.startImport(left, { kind: "company", id: c.id });
  };
  return (
    <>
      <div className="ou-grid">
        <DropTarget className="u-display-flex" message={`松开即可归档到 ${c.name}`} onDrop={(p) => void onDrop(p)}>
          <div className={`ou-drop ${busy ? "busy" : ""}`}>
            <Icon name="tray.and.arrow.down" size={28} className="muted" />
            <b>{busy ? `正在读取 ${busy} 份文件…` : "把文件拖到这里"}</b>
            <span className="t-meta muted">可以一次拖多份，Charter 会认出类型，你逐份确认。</span>
            <Button kind="primary" disabled={!!busy} onClick={() => void router.chooseFiles({ kind: "company", id: c.id })}>选择文件</Button>
          </div>
        </DropTarget>
        <div className="ou-list">
          <div className="row u-justify-content-space-between"><b>{store.jurisdictionName(c.jurisdiction)}要求的常备文件</b><span className="t-meta muted num">{held} / {items.length}</span></div>
          {items.map((i) => { const done = hasFile(i.state); return (
            <div key={i.typeID} className={`ou-row ${done ? "done" : ""}`}>
              <span className={`ou-mark ${done ? "on" : ""}`}>{done && <Icon name="checkmark" size={10} strokeWidth={3} />}</span>
              <span className="grow ellipsis">{archiveItemName(i)}</span>
              {done ? <span className="t-meta muted">已归档</span> : <Button size="small" onClick={() => void startStage({ owner: ref("company", c.id), typeID: i.typeID })}>上传</Button>}
            </div>); })}
          <span><Button kind="quiet" size="small" className="packet-add-extra" onClick={() => setNeeds(true)}>设置这家公司需要哪些材料…</Button></span>
        </div>
      </div>
      {stageNode}
      {needs && <CompanyNeedsSheet companyID={c.id} onClose={() => setNeeds(false)} />}
      <UploadProgress count={busy} />
    </>
  );
}

/** 从公司页单独打开时。 */
export function OnboardUpload({ companyID, onClose }: { companyID: string; onClose: () => void }) {
  const { store } = useApp();
  const c = store.data.companies.find((x) => x.id === companyID);
  if (!c) return null;
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="上传常备文件" context={<><JurisdictionBadge code={c.jurisdiction} size={22} /><span>{c.name}</span></>} width={880} height={620} onCloseButton={onClose}
        leading={<OnboardProgress c={c} />}
        trailing={<Button kind="primary" onClick={onClose}>{onboardDone(store, c) ? "完成" : "稍后继续"}</Button>}>
        <OnboardUploadBody c={c} />
      </SheetScaffold>
    </Modal>
  );
}
