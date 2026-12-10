import * as D from "../domain/day";
// 个人文件（5.3）：保管范围由用户设置，“我负责”的就是必备；两种视图；文件可经证据链关联多家公司、多个任职。

import { useState } from "react";
import { type ArchiveItem, type Document, type Person, archiveItemName, documentLabel, hasFile, inView, ref } from "../domain/models";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { ActionMenu, Button, Card, Note, item } from "../ui/kit";
import { DropTarget } from "../ui/drop";
import { RecognizingChip, useStageFile } from "./common";
import { StatusTag, statusOfFreshness } from "./Status";
import { ScopedItems, itemStatus, useFileView } from "./Scope";
import { EvidenceList, EvidenceSheet } from "./Evidence";

const isUUIDName = (n: string) => /^[0-9A-F-]{36}\.[a-z]+$/i.test(n);

export function PersonFiles({ person }: { person: Person }) {
  const { store, router } = useApp();
  const [startStage, stageNode, busy] = useStageFile();
  const [linking, setLinking] = useState<Document | null>(null);
  const view = useFileView();
  const items = store.personArchive(person.id);
  const cnt = store.personCounts(person.id);
  const owner = ref("person", person.id);
  const alerts = items.filter((i) => inView(i.custody) && (i.state.kind === "expired" || i.state.kind === "expiring"));
  const appts = store.data.appointments.filter((a) => a.personID === person.id);
  const companies = [...new Set(appts.map((a) => a.companyID))];
  const upload = (typeID?: string, path?: string) => void startStage({
    owner, typeID, path,
    // 任职类文件：此人只在一家公司任职时，自动关联到那项任职
    onArchived: (d) => {
      if (companies.length === 1 && ["person.consent", "person.appointment", "person.resignation"].includes(d.typeID)) {
        const a = appts.filter((x) => x.companyID === companies[0]);
        store.setLinks(d.id, [{ target: "company", id: companies[0], kind: "appointment" }, ...a.map((x) => ({ target: "appointment" as const, id: x.id, kind: "appointment" as const }))]);
      }
    },
  });
  const onDrop = (paths: string[]) => { if (paths.length === 1) upload(undefined, paths[0]); else router.startImport(paths, null); };
  // 同类现行文件逐份显示（例如两家公司的董事同意书），不再只留最新一份
  const row = (i: ArchiveItem) => {
    const all = i.document ? [i.document, ...i.others] : [undefined];
    return <div key={i.typeID} className="col">{all.map((d, k) => line(i, d, k, all.length))}</div>;
  };
  const line = (i: ArchiveItem, d: Document | undefined, k: number, n: number) => {
    const date = d ? (d.expiryDate ? `${D.list(d.expiryDate)} 到期` : d.issueDate ? `${D.list(d.issueDate)} 签发` : "") : "";
    const status = d && k > 0 ? statusOfFreshness(store.freshness(d)) : itemStatus(i);
    const fr = status.key;
    const tone = !d ? "missing" : fr === "expired" ? "bad" : fr === "expiring" || fr === "needsUpdate" ? "warn" : "";
    return (
      <div key={d?.id ?? i.typeID} className="doc-row">
        <span className={`doc-ic ${tone}`}><Icon name={d ? "doc.text" : "plus"} size={15} /></span>
        <span className="col grow u-min-width-0">
          <span className="row gap6 u-min-width-0">
            <span className="ellipsis u-font-weight-fw-strong" style={{ color: d ? undefined : "var(--muted)" }}>{d ? documentLabel(d, archiveItemName(i)) : archiveItemName(i)}{n > 1 && <span className="t-meta muted u-font-weight-fw-regular"> {k + 1}/{n}</span>}</span>
            {i.suggested && !i.explicit && !d && <span className="t-meta muted">常见要求</span>}
          </span>
          <span className="t-meta muted ellipsis">{d ? [archiveItemName(i), date].filter(Boolean).join(" · ") : status.hint}</span>
        </span>
        <StatusTag s={status} />
        {/* beta.18 RowActions：一个可见按钮 + “…”；关联、重新定位、上传新版都在菜单里 */}
        {d ? <span className="row-actions">
          <Button size="small" onClick={() => router.open({ kind: "document", id: d.id })}>查看</Button>
          <ActionMenu icon="ellipsis" ariaLabel={`${archiveItemName(i)} 的更多操作`} size="small" kind="quiet" showsChevron={false} align="end" entries={[
            item("上传新版…", "square.and.arrow.up", () => void startStage({ owner, typeID: i.typeID, replaces: d })),
            item("关联到公司或任职…", "link", () => setLinking(d)),
            ...(fr === "fileMissing" ? [item("重新定位…", "folder", () => void store.relocateDocument(d))] : []),
          ]} /></span>
          : i.custody === "mine" && <Button size="small" onClick={() => upload(i.typeID)}>上传</Button>}
      </div>
    );
  };
  const hidden = items.filter((i) => !inView(i.custody)).length;
  return (
    <DropTarget message={`松开即可归档到 ${person.name} 的个人文件`} onDrop={onDrop}>
      <Card title={<h2 className="t-card">个人文件</h2>}
        action={<span className="row gap8">{busy && <RecognizingChip />}<Button size="small" icon="square.and.arrow.up" onClick={() => upload()}>上传</Button></span>}>
        <ScopedItems items={items} view="held" row={row}
          empty={<span className="muted u-padding-8px-0">{view === "held" ? "还没有归档的个人文件。把文件拖到这里即可归档。" : "没有需要审阅的文件类型。"}</span>} />
      </Card>
      <div className="u-height-20px" />
      <EvidenceList target="person" id={person.id} title="其他文件里的依据" />
      {stageNode}
      {linking && <EvidenceSheet doc={linking} onClose={() => setLinking(null)} />}
    </DropTarget>
  );
}

void hasFile;
