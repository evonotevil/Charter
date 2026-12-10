// 5.3 文件范围：法定应有（模板建议）/ 由我保管（保管范围）/ Charter 实有（已归档）分开。
// 完整度只算“我负责”∩“已归档”；没配置过范围的显示“未设置文件范围”。

import { useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { type ArchiveItem, type Custody, type NodeRef, archiveItemName, completeness, custodies, custodyHint, custodyLabel, hasFile, inView, ref, refKey, uuid } from "../domain/models";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { Button, Checkbox, Modal, Pill, PopoverRow, ProgressTrack, SelectField, SheetScaffold, TextField, Note } from "../ui/kit";
import { PickChip } from "./PropChips";
import { StatusTag, statusOfArchive, type StatusView } from "./Status";

// MARK: 视图偏好（按这台电脑记住）

export type FileView = "held" | "review";
const viewKey = "charter.fileView";
const viewListeners = new Set<() => void>();
let currentView: FileView = (() => { try { return localStorage.getItem(viewKey) === "review" ? "review" : "held"; } catch { return "held"; } })();
export function setFileView(v: FileView) { currentView = v; try { localStorage.setItem(viewKey, v); } catch { /* 只在本次有效 */ } viewListeners.forEach((l) => l()); }
export const useFileView = () => useSyncExternalStore((l) => { viewListeners.add(l); return () => viewListeners.delete(l); }, () => currentView);

export function FileViewToggle() {
  const v = useFileView();
  const b = (x: FileView, label: string, hint: string) => (
    <button className={v === x ? "on" : ""} aria-pressed={v === x} title={hint} onClick={() => setFileView(x)}
      style={v === x ? { background: "var(--seg-on)", color: "var(--seg-on-text)", boxShadow: "0 0 0 2px var(--green-soft-line)" } : undefined}>{label}</button>
  );
  return <div className="seg" role="group" aria-label="文件视图">{b("held", "已有文件", "只列已经归档的文件")}{b("review", "完整性审阅", "列出需要但还缺的，以及需要处理的文件")}</div>;
}

// MARK: 状态

/** 没有文件时按保管范围显示；有文件时显示文件状态。 */
export function itemStatus(i: ArchiveItem): StatusView {
  if (hasFile(i.state)) return statusOfArchive(i.state);
  switch (i.custody) {
    case "mine": return { key: "missing", text: "缺件", cls: "warn", hint: "应由我方保管 · 尚未归档" };
    case "agent": return { key: "external", text: "中介保管", icon: "lock.circle", cls: "quiet", hint: "由中介或其他机构保管，不算缺件" };
    case "pending": return { key: "unfiled", text: "未归档", cls: "quiet", hint: "保管责任待确认 · 尚未归档" };
    case "na": return { key: "notApplicable", text: "不适用", icon: "minus.circle", cls: "quiet", hint: "用不到" };
    case "outOfScope": return { key: "notApplicable", text: "不在我的范围", icon: "minus.circle", cls: "quiet", hint: "不归你管" };
  }
}

/** 两种视图下的条目列表。row 由调用方渲染一行（含上传、查看）。 */
export function ScopedItems({ items, view, row, empty }: { items: ArchiveItem[]; view: "held" | "review"; row: (i: ArchiveItem) => ReactNode; empty: ReactNode }) {
  const [showAgent, setShowAgent] = useState(false);
  if (view === "held") {
    const held = items.filter((i) => hasFile(i.state));
    return held.length ? <div className="col">{held.map(row)}</div> : <>{empty}</>;
  }
  const missing = items.filter((i) => i.custody === "mine" && !hasFile(i.state));
  const attention = items.filter((i) => hasFile(i.state) && inView(i.custody) && i.state.kind !== "valid");
  const pending = items.filter((i) => i.custody === "pending" && !hasFile(i.state));
  const agent = items.filter((i) => i.custody === "agent" && !hasFile(i.state));
  const ok = items.filter((i) => hasFile(i.state) && i.state.kind === "valid");
  const group = (title: string, list: ArchiveItem[], hint?: string) => list.length > 0 && (
    <div className="col u-margin-top-8px">
      <span className="t-label u-padding-6px-0">{title} · {list.length}{hint ? <span className="muted u-font-weight-fw-regular">　{hint}</span> : null}</span>
      {list.map(row)}
    </div>
  );
  return <div className="col">
    {group("需要但还没有", missing)}
    {group("已归档但需要处理", attention)}
    {group("待确认", pending, "决定是否由你保管；法域模板建议的文件类型也在这里")}
    {group("已归档", ok)}
    {!missing.length && !attention.length && !pending.length && !agent.length && !ok.length && empty}
  </div>;
}

// MARK: 批量设置文件范围
// rc.9：只有“需要 / 不适用或不归我保管”两种（5.6 起取消多级保管范围）
const NEED_LABEL = { mine: "需要", na: "不适用或不归我保管" } as const;
const NEED_OPTIONS: [string, string][] = [["mine", NEED_LABEL.mine], ["na", NEED_LABEL.na]];

export function ScopeSheet({ kind: initialKind, owners: initialOwners, onClose }: { kind: "company" | "person"; owners?: string[]; onClose: () => void }) {
  const { store } = useApp();
  const [kind, setKind] = useState(initialKind);
  const [owners, setOwners] = useState<Set<string>>(new Set(initialOwners ?? []));
  const [plan, setPlan] = useState<Record<string, Custody>>({});
  const [preview, setPreview] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [presetName, setPresetName] = useState("");
  const presets = store.data.settings.scopePresets ?? [];
  const list = kind === "company"
    ? store.data.companies.filter((c) => c.status !== "dissolved" && c.status !== "redomiciled").sort((a, b) => a.name.localeCompare(b.name, "zh")).map((c) => ({ id: c.id, name: c.name, sub: store.jurisdictionName(c.jurisdiction), configured: store.scopeConfigured(ref("company", c.id)) }))
    : store.data.people.slice().sort((a, b) => a.name.localeCompare(b.name, "zh")).map((p) => ({ id: p.id, name: p.name, sub: store.personHint(p.id), configured: store.scopeConfigured(ref("person", p.id)) }));
  const refs = [...owners].map((id) => ref(kind, id));
  // 条目：所选对象涉及的全部条目（模板建议 + 已有文件 + 已设置过的），没选对象时列出这一类的全部类型
  const types = useMemo(() => {
    const ids = new Map<string, number>();
    const add = (id: string) => ids.set(id, (ids.get(id) ?? 0) + 1);
    if (kind === "company") for (const id of owners) { const c = store.company(id); if (c) for (const i of store.archive(c)) add(i.typeID); }
    else for (const id of owners) for (const i of store.personArchive(id)) add(i.typeID);
    if (!ids.size) for (const t of store.data.library.documentTypes.filter((t) => t.owner === kind)) add(t.id);
    return [...ids.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id).filter((id) => store.docType(id));
  }, [kind, owners, store.data]);
  const changes = refs.length ? store.scopeChanges(refs, plan) : [];
  // 所选对象现在的保管范围：一致时显示该值，不一致时写“各不相同”
  const currentOf = (typeID: string) => {
    if (!refs.length) return "—";
    const vals = new Set(refs.map((r) => ((r.kind === "company" ? (store.company(r.id) ? store.archive(store.company(r.id)!) : []) : store.personArchive(r.id)).find((i) => i.typeID === typeID)?.custody === "na" ? "na" : "mine")));
    return vals.size === 1 ? NEED_LABEL[[...vals][0] as "mine" | "na"] : "各不相同";
  };
  const switchKind = (k: "company" | "person") => { setKind(k); setOwners(new Set()); setPlan({}); setPicked(new Set()); setPreview(false); };
  const savePreset = () => {
    const n = presetName.trim(); if (!n || !Object.keys(plan).length) return;
    store.saveSettings((s) => { s.scopePresets = [...(s.scopePresets ?? []).filter((p) => p.name !== n), { id: uuid(), name: n, kind, plan }]; });
    store.showToast(`已保存范围方案“${n}”。`); setPresetName("");
  };
  const apply = () => { store.applyScope(refs, plan); onClose(); };
  const toggleAll = (on: boolean) => setOwners(new Set(on ? list.map((x) => x.id) : []));
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="设置文件范围" width={980} height={760}
        subtitle="给多家公司或多个人一次设定哪些常备文件需要。不适用或不归你保管的设为“不适用”，不算缺件。"
        leading={<span className="t-meta muted">{refs.length ? `${refs.length} 个对象 × ${Object.keys(plan).length} 个文件类型 · 将改动 ${changes.length} 处` : "先在左边选对象"}</span>}
        trailing={<>
          <Button onClick={onClose}>取消</Button>
          {preview ? <><Button onClick={() => setPreview(false)}>返回修改</Button><Button kind="primary" disabled={!changes.length} onClick={apply}>应用 {changes.length} 处修改</Button></>
            : <Button kind="primary" disabled={!changes.length} onClick={() => setPreview(true)}>预览修改</Button>}
        </>}>
        {preview ? <ChangePreview changes={changes} /> : (
          <div className="row u-gap-20px u-align-items-flex-start">
            <div className="col gap8 u-width-320px u-flex-none">
              <div className="seg u-align-self-flex-start">
                {(["company", "person"] as const).map((k) => <button key={k} className={kind === k ? "on" : ""} style={kind === k ? { background: "var(--seg-on)", color: "var(--seg-on-text)", boxShadow: "0 0 0 2px var(--green-soft-line)" } : undefined} onClick={() => switchKind(k)}>{k === "company" ? "公司" : "人员"}</button>)}
              </div>
              <div className="row gap8">
                <button className="link t-meta" onClick={() => toggleAll(true)}>全选</button>
                <button className="link t-meta" onClick={() => toggleAll(false)}>清除</button>
                <button className="link t-meta" onClick={() => setOwners(new Set(list.filter((x) => !x.configured).map((x) => x.id)))}>选未配置的</button>
              </div>
              <div className="col scroll card flush u-max-height-460px u-padding-6px">
                {list.map((x) => (
                  <label key={x.id} className="row gap8 u-padding-6px-8px u-border-radius-r-input u-cursor-pointer">
                    <Checkbox checked={owners.has(x.id)} onChange={(on) => setOwners((s) => { const n = new Set(s); if (on) n.add(x.id); else n.delete(x.id); return n; })} />
                    <span className="col grow u-min-width-0"><span className="ellipsis u-font-weight-fw-strong">{x.name}</span><span className="t-meta muted ellipsis">{x.sub}</span></span>
                    {!x.configured && <Pill text="未配置" kind="neutral" />}
                  </label>
                ))}
              </div>
            </div>
            <div className="col gap12 grow u-min-width-0">
              <div className="row gap8 wrap">
                <span className="t-label">套用方案</span>
                <SelectField<string> minWidth={200} placeholder={presets.filter((p) => p.kind === kind).length ? "选择已保存的方案" : "还没有保存过方案"} value=""
                  options={presets.filter((p) => p.kind === kind).map((p) => [p.id, p.name] as [string, string])}
                  onChange={(id) => { const p = presets.find((x) => x.id === id); if (p) setPlan({ ...p.plan }); }} />
                <span className="spacer" />
                <TextField value={presetName} onChange={setPresetName} placeholder="方案名称，例如：远澜品牌默认" width={220} />
                <Button size="small" disabled={!presetName.trim() || !Object.keys(plan).length} onClick={savePreset}>保存为方案</Button>
              </div>
              <div className="row gap10 wrap u-padding-8px-12px u-border-radius-r-control u-background-surface-sunken">
                <span className="t-meta u-font-weight-fw-strong">{picked.size ? `已勾选 ${picked.size} 个文件类型` : "勾选条目后可以一次设定"}</span>
                <SelectField<string> minWidth={170} disabled={!picked.size} placeholder="批量设为…" value="__none"
                  options={[...NEED_OPTIONS, ["keep", "本次不改"]]}
                  onChange={(c) => { setPlan((p) => { const n = { ...p }; for (const id of picked) { if (c !== "keep") n[id] = c as Custody; else delete n[id]; } return n; }); setPicked(new Set()); }} />
                <span className="spacer" />
                <span className="t-meta muted num">{refs.length ? `${refs.length} 个对象 × ${Object.keys(plan).length} 个文件类型，共改 ${changes.length} 处` : "先在左边选对象"}</span>
              </div>
              <div className="card flush scroll u-max-height-470px">
                <table className="table">
                  <thead><tr>
                    <th className="u-width-36px"><Checkbox checked={!!types.length && picked.size === types.length} onChange={(on) => setPicked(new Set(on ? types : []))} ariaLabel="勾选全部文件类型" /></th>
                    <th>文件类型</th><th>现在</th><th className="u-width-200px">改为</th>
                  </tr></thead>
                  <tbody>
                    {types.map((id) => {
                      const cur = currentOf(id), name = store.docType(id)?.name ?? id;
                      return (
                        <tr key={id}>
                          <td><Checkbox checked={picked.has(id)} onChange={(on) => setPicked((s) => { const n = new Set(s); if (on) n.add(id); else n.delete(id); return n; })} ariaLabel={`勾选 ${name}`} /></td>
                          <td><span className="col"><span className="u-font-weight-fw-strong">{name}</span><span className="t-meta muted">{store.docType(id)?.category}</span></span></td>
                          <td><span className="t-meta muted">{cur}</span></td>
                          <td><SelectField<string> minWidth={180} value={plan[id] ?? ""} ariaLabel={`${name}：是否需要`}
                            options={[["", "本次不改"], ...NEED_OPTIONS]}
                            onChange={(c) => setPlan((p) => { const n = { ...p }; if (c) n[id] = c as Custody; else delete n[id]; return n; })} /></td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}
      </SheetScaffold>
    </Modal>
  );
}

function ChangePreview({ changes }: { changes: { owner: NodeRef; typeID: string; from: Custody; to: Custody }[] }) {
  const { store } = useApp();
  const byOwner = new Map<string, typeof changes>();
  for (const c of changes) byOwner.set(refKey(c.owner), [...(byOwner.get(refKey(c.owner)) ?? []), c]);
  return (
    <div className="col gap12">
      <Note tone="info">将写入以下修改，之后可撤销。不会移动或删除文件。</Note>
      {[...byOwner.entries()].map(([k, list]) => (
        <div key={k} className="card u-padding-16px u-gap-6px">
          <span className="t-row">{store.nameOf(list[0].owner)}</span>
          {list.map((c) => <span key={c.typeID} className="row gap8 t-meta"><span className="grow">{store.docType(c.typeID)?.name}</span><span className="muted">{custodyLabel[c.from]}</span><Icon name="arrow.right" size={11} /><b>{custodyLabel[c.to]}</b></span>)}
        </div>
      ))}
    </div>
  );
}

export { archiveItemName };

/**
 * rc.8（P1-3）：设置这家公司需要哪些材料（一次改多项）。沿用 5.6 的“需要 / 不适用”：
 * 取消勾选 = 不适用或不归我保管（例如由中介保管），不算缺件；完整的法域清单仍在“常备文件”里可查看。
 */
export function CompanyNeedsSheet({ companyID, onClose }: { companyID: string; onClose: () => void }) {
  const { store } = useApp();
  const c = store.company(companyID);
  const items = c ? store.archive(c) : [];
  const [need, setNeed] = useState<Set<string>>(() => new Set(items.filter((i) => i.custody !== "na").map((i) => i.typeID)));
  if (!c) return null;
  const save = () => {
    const owner = ref("company", c.id);
    const off = items.filter((i) => !need.has(i.typeID) && i.custody !== "na").map((i) => i.typeID);
    const on = items.filter((i) => need.has(i.typeID) && i.custody === "na").map((i) => i.typeID);
    if (off.length) store.setCustody([owner], off, "na");
    if (on.length) store.setCustody([owner], on, null);
    onClose();
  };
  const count = items.filter((i) => need.has(i.typeID)).length;
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="这家公司需要哪些材料" subtitle={c.name} width={560} onCloseButton={onClose}
        leading={<span className="t-meta muted">需要 {count} 项，其余不算缺件</span>}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" onClick={save}>保存</Button></>}>
        <div className="col gap12">
          <span className="t-meta muted">取消勾选 = 不适用或不归我保管（例如原件在代理那里），不算缺件；完整的法域清单仍可在“常备文件”里查看。</span>
          <div className="col panel-soft needs-list">
            {items.map((i) => { const on = need.has(i.typeID); return (
              <label key={i.typeID} className="row gap10 needs-row">
                <Checkbox checked={on} onChange={(v) => setNeed((s) => { const n = new Set(s); if (v) n.add(i.typeID); else n.delete(i.typeID); return n; })} ariaLabel={archiveItemName(i)} />
                <span className={`grow ellipsis t-row ${on ? "" : "muted"}`}>{archiveItemName(i)}</span>
                {on ? (hasFile(i.state) ? <Pill text="已上传" kind="valid" /> : <span className="t-meta amber-text">还没有</span>) : <span className="t-meta faint">不适用或不归我保管</span>}
              </label>); })}
          </div>
        </div>
      </SheetScaffold>
    </Modal>
  );
}
