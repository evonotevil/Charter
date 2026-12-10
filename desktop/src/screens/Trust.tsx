// 4.4 可信台账：录入股权/任职（新发生 / 补录、三种日期、依据）、内联新建公司、出处行、缺依据清单。
// beta.20：去掉手动“核实”，有依据文件即视为有据（旧数据里的 verified 保留但不再显示）。

import type React from "react";
import { useMemo, useRef, useState, type ReactNode } from "react";
import { useApp } from "../state/hooks";
import type { Store } from "../state/store";
import * as D from "../domain/day";
import type { Day } from "../domain/day";
import { type Appointment, type Company, type Document, type Evidence, type Holding, type NodeRef, type Provenance, ref, refKey, sameRef } from "../domain/models";
import { percentLabel } from "../domain/engine";
import { type RoleCategory, roleByID, roleCategoryLabel, roleLabel, rolesFor } from "../domain/roles";
import { Button, Checkbox, JurisdictionBadge, DateField, EmptyStateView, Modal, PageHeader, Pill, ChoiceMark, Popover, PopoverRow, Segmented, SelectField, SheetScaffold } from "../ui/kit";
import { badgeText, delight } from "../ui/kit";
import { Icon } from "../ui/Icon";
import { companyTint } from "../ui/uistyle";

// MARK: - 出处文字

export function provenanceText(p: Provenance & { from?: Day }): string {
  // 5.6：“截至”读起来像已离任，改为“依据日期”，且只在有值时出现。
  const asOf = p.asOf && p.asOf !== p.from ? `依据日期 ${D.list(p.asOf)}` : "";
  if (p.from) return [`就任 ${D.list(p.from)}`, asOf].filter(Boolean).join(" · ");
  return p.asOf ? `生效日期未知 · 最晚自 ${D.list(p.asOf)}` : "生效日期未知";
}

const docLabel = (store: Store, e?: Evidence) => {
  if (!e) return "";
  const d = store.data.documents.find((x) => x.id === e.documentID);
  const name = d ? (store.docType(d.typeID)?.name ?? d.originalFileName) : "已删除的文件";
  return `${name}${d?.issueDate ? ` ${D.year(d.issueDate)}` : ""}${e.page ? ` · 第 ${e.page} 页` : ""}`;
};

const evidenceOption = (store: Store, d: Document): [string, string] =>
  [d.id, `${store.docType(d.typeID)?.name ?? d.originalFileName}${d.issueDate ? ` · ${D.list(d.issueDate)}` : ""}`];

/** 某家公司（及其股东、董事本人）名下可作依据的文件。 */
function evidenceOptions(store: Store, companyID: string, extra: NodeRef[] = []) {
  const owners = [ref("company", companyID), ...extra];
  const docs = owners.flatMap((o) => store.ownedDocuments(o));
  return docs.map((d) => evidenceOption(store, d));
}

// MARK: - 依据状态标签（可点）

export function VerifyChip({ kind, item, companyID }: { kind: "holding" | "appointment"; item: Holding | Appointment; companyID: string }) {
  const { store } = useApp();
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  // 关联了依据就是“有依据”；没有依据只显示灰色“无依据”，不报警。
  const v = store.hasEvidence(item); // rc.11：只看关联的文件是否仍在档案里；旧版核实标记、失效编号都不算
  const broken = !!item.evidence && !v;
  return (
    <>
      <button ref={anchor} className={`v4-chip btnlike trust-chip ${v ? "ok" : "none"}`} onClick={() => setOpen((o) => !o)} aria-label={v ? "有依据，点按修改" : "无依据，点按关联依据"}>
        {v ? <><Icon name="checkmark" size={9} strokeWidth={3} />有依据</> : "无依据"}<Icon name="chevron.down" size={8} />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => { setOpen(false); setPicking(false); }} align="end">
        {picking ? <EvidenceForm store={store} companyID={companyID} kind={kind} initial={item.evidence} extra={kind === "holding" ? [(item as Holding).holder] : [ref("person", (item as Appointment).personID)]}
          onDone={(e) => { setOpen(false); setPicking(false); if (e) store.setProvenance(kind, item.id, { evidence: e, verified: true }, "关联依据"); }} />
          : <div className="col u-min-width-220px u-padding-4px">
            {broken && <span className="t-meta amber-text u-display-block u-padding-6px-10px u-max-width-240px">原来关联的文件已不存在，请重新选择。</span>}
            <PopoverRow title={v ? "换一份依据…" : "关联依据…"} icon="paperclip" onClick={() => setPicking(true)} />
            {item.evidence && <PopoverRow title="去掉依据" icon="xmark" onClick={() => { setOpen(false); store.setProvenance(kind, item.id, { evidence: null as any }, "去掉依据"); }} />}
          </div>}
      </Popover>
    </>
  );
}

/** rc.8（P1-2）：关联依据必须主动选择文件。不预选；股东优先推荐成员 / 股东名册，任职优先推荐董事名册（只标“推荐”，不选中）。 */
const recommendedFor = (kind: "holding" | "appointment", category: string) =>
  kind === "holding" ? /成员|股东|member/i.test(category) : /董事|高管|秘书|director|officer/i.test(category);
function EvidenceForm({ store, companyID, kind, initial, extra, onDone }: { store: Store; companyID: string; kind: "holding" | "appointment"; initial?: Evidence; extra?: NodeRef[]; onDone: (e?: Evidence) => void }) {
  const docs = [ref("company", companyID), ...(extra ?? [])].flatMap((o) => store.ownedDocuments(o));
  const rec = (d: Document) => recommendedFor(kind, store.docType(d.typeID)?.category ?? "");
  const sorted = [...docs.filter(rec), ...docs.filter((d) => !rec(d))];
  const [docID, setDocID] = useState(initial?.documentID && docs.some((d) => d.id === initial.documentID) ? initial.documentID : ""); // rc.11：失效的编号不预选
  const [page, setPage] = useState(initial?.page ?? "");
  const [note, setNote] = useState(initial?.note ?? "");
  if (!docs.length) return <div className="col gap8 u-width-280px u-padding-10px"><b>还没有可用的文件</b><span className="t-meta muted">先把股东名册、周年申报等归档到这家公司，再回来关联。</span><Button size="small" onClick={() => onDone()}>好</Button></div>;
  return (
    <div className="col gap10 evidence-form">
      <b>选择依据文件</b>
      <div className="col evidence-list" role="radiogroup" aria-label="依据文件">
        {sorted.map((d) => { const on = d.id === docID; const [, label] = evidenceOption(store, d); return (
          <button key={d.id} type="button" role="radio" aria-checked={on} className={`row gap10 evidence-opt ${on ? "on" : ""}`} onClick={() => setDocID(d.id)}>
            <ChoiceMark on={on} />
            <span className="grow ellipsis t-row u-text-align-left">{label}</span>{rec(d) && <Pill text="推荐" kind="neutral" />}
          </button>); })}
      </div>
      <div className="row gap8"><input className="field u-width-80px" value={page} onChange={(e) => setPage(e.target.value)} placeholder="页码" aria-label="页码" />
        <input className="field grow" value={note} onChange={(e) => setNote(e.target.value)} placeholder="备注（可选）" aria-label="备注" /></div>
      <div className="row gap8 u-justify-content-flex-end"><Button size="small" onClick={() => onDone()}>取消</Button>
        <Button size="small" kind="primary" disabled={!docID} onClick={() => onDone({ documentID: docID, ...(page.trim() ? { page: page.trim() } : {}), ...(note.trim() ? { note: note.trim() } : {}) })}>关联</Button></div>
    </div>
  );
}

/** 股权、任职行的第二行：日期 + 依据。 */
export function ProvenanceLine({ p, onOpenDoc }: { p: Provenance & { from?: Day }; onOpenDoc?: () => void }) {
  const { store } = useApp();
  return (
    <div className="row gap8 t-meta muted trust-line u-flex-wrap-wrap">
      <span>{provenanceText(p)}</span>
      {p.evidence && <button className="v4-link u-color-ink" onClick={onOpenDoc ?? (() => { const d = store.data.documents.find((x) => x.id === p.evidence!.documentID); if (d) void store.openDocument(d); })}>
        <Icon name="doc.text" size={11} /> {docLabel(store, p.evidence)}</button>}
    </div>
  );
}

// MARK: - 录入表单

type HolderChoice = { kind: "existing"; ref: NodeRef } | { kind: "newPerson"; name: string } | { kind: "newCompany"; name: string } | null;

export function EntrySheet({ company: c, mode, onClose }: { company: Company; mode: "holding" | "appointment"; onClose: () => void }) {
  const { store } = useApp();
  const holding = mode === "holding";
  const [q, setQ] = useState("");
  const [holder, setHolder] = useState<HolderChoice>(null);
  const [pct, setPct] = useState(String(Math.max(0, 100 - store.directShareholders(c.id).reduce((a, h) => a + h.percent, 0)) || 100));
  const [nominee, setNominee] = useState(false);
  const [roleID, setRoleID] = useState<string>(holding ? "" : (rolesFor(c.jurisdiction, c.entityForm, "manager")[0]?.id ?? "common.director"));
  const [title, setTitle] = useState("");
  const [unknown, setUnknown] = useState(true);
  const [effective, setEffective] = useState<Day | undefined>(undefined);
  const [asOf, setAsOf] = useState<Day | undefined>(undefined);
  const [natureTouched, setNatureTouched] = useState(false);
  const [backfillChoice, setBackfill] = useState(true);
  const backfill = natureTouched ? backfillChoice : store.defaultBackfill(unknown ? undefined : effective);
  const [docID, setDocID] = useState("");
  const [page, setPage] = useState("");
  const [verified, setVerified] = useState(false);
  // 内联新建公司
  const [jur, setJur] = useState("");
  const [form, setForm] = useState("");
  const [groupID, setGroupID] = useState("");
  const extra = holder?.kind === "existing" ? [holder.ref] : [];
  const evOpts = evidenceOptions(store, c.id, extra);
  const ql = q.trim().toLowerCase();
  const [nameOpen, setNameOpen] = useState(true);
  const matches = useMemo(() => holder ? [] : holding ? [
    ...store.data.companies.filter((x) => x.id !== c.id && x.name.toLowerCase().includes(ql)).slice(0, ql ? 5 : 4).map((x) => ({ r: ref("company", x.id), name: x.name, code: x.jurisdiction })),
    ...store.data.people.filter((x) => (x.name + " " + x.aliases.join(" ")).toLowerCase().includes(ql)).slice(0, 4).map((x) => ({ r: ref("person", x.id), name: x.name, code: [...x.name][0] })),
  ] : store.data.people.filter((x) => (x.name + " " + x.aliases.join(" ")).toLowerCase().includes(ql)).slice(0, ql ? 6 : 8).map((x) => ({ r: ref("person", x.id), name: x.name, code: [...x.name][0] })), [ql, holder, holding]);
  const suggestion = holder?.kind === "newCompany" ? store.suggestJurisdiction(holder.name) : null;
  const jurisdictions = store.data.library.jurisdictions;
  const forms = store.jurisdiction(jur)?.entityForms ?? [];
  const holderName = holder?.kind === "existing" ? store.nameOf(holder.ref) : holder?.name ?? q.trim();
  const p = parseFloat(pct);
  const ownerRoles = rolesFor(c.jurisdiction, c.entityForm, "owner").filter((r) => r.id !== "common.shareholder");
  const officerRoles = [...rolesFor(c.jurisdiction, c.entityForm, "manager"), ...rolesFor(c.jurisdiction, c.entityForm, "representative")];
  const role = roleByID(roleID);
  const evidence: Evidence | undefined = docID ? { documentID: docID, ...(page.trim() ? { page: page.trim() } : {}) } : undefined;
  const isVerified = !!evidence;

  const problems: string[] = [];
  if (!holderName) problems.push(holding ? "选择或输入股东" : "输入姓名");
  if (holding && !(p > 0 && p <= 100)) problems.push("比例在 0–100 之间");
  if (holder?.kind === "newCompany" && !jur) problems.push("选择新公司的法域");
  if (!holding && !role && !title.trim()) problems.push("选择职务");

  const summary = (() => {
    const who = holderName || "（未选）";
    const what = holding ? `${who} ${role ? role.name + " " : "持有 "}${p > 0 ? percentLabel(p) : "?"}` : `${who} 任${title.trim() || role?.name || "?"}`;
    const when = unknown || !effective ? (asOf ? `生效日期未知，最晚自 ${D.list(asOf)}` : "生效日期未知") : `自 ${D.list(effective)} 生效${asOf ? `，资料截至 ${D.list(asOf)}` : ""}`;
    const ev = evidence ? `依据${docLabel(store, evidence)}` : "暂时没有依据";
    return { what, when, ev, nature: backfill ? "补录 · 不生成提醒" : "新变更 · 按规则生成提醒" };
  })();

  const save = () => {
    if (problems.length) return;
    const common = { companyID: c.id, backfill, effectiveOn: unknown ? undefined : effective, asOf, evidence, verified: isVerified };
    const ok = holding
      ? store.recordHolding({ ...common, percent: p, isNominee: nominee, roleID: roleID || undefined,
        holder: holder?.kind === "existing" ? holder : holder?.kind === "newCompany" ? { kind: "newCompany", entity: { name: holder.name, jurisdiction: jur, entityForm: form || undefined, groupID: groupID || undefined } } : { kind: "newPerson", name: holderName } })
      : store.recordAppointment({ ...common, personID: holder?.kind === "existing" ? holder.ref.id : undefined, personName: holderName, title: title.trim() || role?.name || "", roleID: roleID || undefined });
    if (ok) onClose();
  };

  const row = (label: string, children: ReactNode, hint?: string) => (
    <div className="entry-row"><span className="entry-label">{label}</span><div className="col gap6 grow u-min-width-0">{children}{hint && <span className="t-meta muted">{hint}</span>}</div></div>
  );

  return (
    <Modal onClose={onClose}>
      <SheetScaffold title={holding ? "添加股东" : "添加董事或高管"} context={<><JurisdictionBadge code={c.jurisdiction} size={22} /><span>{c.name}</span></>} width={640} height={760} onSubmit={save}
        leading={problems.length ? <span className="t-meta muted">还差：{problems.join("、")}</span> : <span className="entry-foot-summary"><b>{summary.what}</b><span className="t-meta muted">{[summary.nature, summary.when, summary.ev].join(" · ")}</span></span>}
        trailing={<><Button kind="quiet" onClick={onClose}>取消</Button><Button kind="primary" disabled={problems.length > 0} onClick={save}>{holder?.kind === "newCompany" ? "新建并保存" : "保存"}</Button></>}>
        <div className="col entry">
          {row(holding ? "股东" : "姓名", <>
            {holder ? (
              <div className="field-chip">
                {holder.kind === "existing" ? <span className="v4-code" style={holder.ref.kind === "person" ? { borderRadius: "50%" } : companyTint(store, holder.ref.id)}>{badgeText(holder.ref.kind === "company" ? store.company(holder.ref.id)?.jurisdiction : [...holderName][0])}</span>
                  : <span className="v4-code dark" style={holder.kind === "newPerson" ? { borderRadius: "50%" } : undefined}>+</span>}
                <b className="grow ellipsis">{holderName}</b>
                <span className="t-meta muted">{holder.kind === "existing" ? (holder.ref.kind === "company" ? store.jurisdictionName(store.company(holder.ref.id)?.jurisdiction ?? "") + " · 已有" : "已有的人") : holder.kind === "newPerson" ? "新建个人" : "新建公司"}</span>
                <button className="v4-x" aria-label="重新选择" onClick={() => { setHolder(null); setJur(""); setForm(""); setGroupID(""); }}><Icon name="xmark" size={10} /></button>
              </div>
            ) : <>
              <input className="field" autoFocus value={q} onChange={(e) => { setQ(e.target.value); setNameOpen(true); }} onFocus={() => setNameOpen(true)} onMouseDown={() => setNameOpen(true)} onBlur={() => setTimeout(() => setNameOpen(false), 150)}
                onKeyDown={(e) => { if (e.key === "Escape" && nameOpen) { e.stopPropagation(); setNameOpen(false); } }}
                placeholder={holding ? "选择或输入公司、人名" : "选择已有的人，或输入新名字"} aria-label={holding ? "股东" : "姓名"} aria-expanded={nameOpen} />
              {nameOpen && (ql || matches.length > 0) && <div className="v4-menu">
                {!ql && <span className="v4-menu-label">{holding ? "已有的公司和人" : "已有的人"}</span>}
                {matches.map((o) => <button key={o.r.kind + o.r.id} className="v4-opt" onClick={() => setHolder({ kind: "existing", ref: o.r })}>
                  <span className="v4-code" style={o.r.kind === "person" ? { borderRadius: "50%" } : companyTint(store, o.r.id)}>{o.code}</span><span className="grow ellipsis">{o.name}</span></button>)}
                {ql && <button className="v4-opt" onClick={() => setHolder({ kind: "newPerson", name: q.trim() })}><span className="v4-code dark u-border-radius-50pct">+</span><span className="grow ellipsis u-font-weight-fw-strong">新建个人“{q.trim()}”</span></button>}
                {holding && ql && <button className="v4-opt" onClick={() => setHolder({ kind: "newCompany", name: q.trim() })}><span className="v4-code dark">+</span><span className="grow ellipsis u-font-weight-fw-strong">新建公司“{q.trim()}”</span><span className="t-meta muted">要选法域</span></button>}
              </div>}
            </>}
            {holder?.kind === "newCompany" && (
              <div className="newco">
                <div className="newco-grid">
                  <div className="col gap6"><span className="entry-mini">法域 · 必选</span>
                    <div className={jur ? "" : "req-wrap"}><SelectField options={jurisdictions.map((j) => [j.code, `${j.code} ${j.name}`] as [string, string])} value={jur} placeholder="选择法域" onChange={(v) => { setJur(v); setForm(""); }} minWidth={240} /></div>
                  </div>
                  <div className="col gap6"><span className="entry-mini">实体类型</span>
                    <SelectField options={forms.map((f) => [f, f] as [string, string])} value={form} placeholder={jur ? "可以之后再填" : "先选法域"} disabled={!jur} onChange={setForm} minWidth={240} /></div>
                </div>
                {suggestion && !jur && <span className="row gap6 t-meta muted u-white-space-nowrap">建议：<button className="v4-chip btnlike" onClick={() => setJur(suggestion.code)}>{store.jurisdictionName(suggestion.code)}</button>{suggestion.why}，点一下才算选</span>}
                {suggestion && jur === suggestion.code && <span className="t-meta muted">按名称建议{store.jurisdictionName(jur)}，已由你确认</span>}
                <div className="col gap6"><span className="entry-mini">品牌归属</span>
                  <div className="row gap6 wrap">
                    {[...store.data.groups].sort((a, b) => a.name.localeCompare(b.name)).map((g) => (
                      <button key={g.id} className={`v4-chip btnlike ${groupID === g.id ? "picked" : ""}`} aria-pressed={groupID === g.id} onClick={() => setGroupID(g.id)}
                        >
                        <span className="v4-dot" style={{ background: store.brandColor(g) }} />{g.name}</button>
                    ))}
                    <button className={`v4-chip btnlike ${groupID === "" ? "picked" : ""}`} aria-pressed={groupID === ""} onClick={() => setGroupID("")}>暂不分组</button>
                  </div>
                </div>
                <span className="t-meta muted">这家新公司自己的股东先不填，会显示“股东待补”。</span>
                <div className="newco-preview"><span className="t-meta muted u-width-44px">将新建</span>
                  <span className="v4-code" style={groupID ? companyTintFor(store, groupID) : undefined}>{jur || "?"}</span>
                  <span className="col grow u-min-width-0"><b className="ellipsis">{holder.name}</b>
                    <span className="t-meta muted">{[jur ? store.jurisdictionName(jur) : "法域未选", form || "公司类型未填", groupID ? store.group(groupID)?.name : "未归入品牌", "股东待补"].join(" · ")}</span></span></div>
              </div>
            )}
          </>)}
          {holding ? row("比例", <div className="row gap12">
            <span className="row gap6"><input className="field num u-width-90px u-text-align-right" value={pct} onChange={(e) => setPct(e.target.value.replace(/[^\d.]/g, ""))} aria-label="持股比例" /><span className="muted">%</span></span>
            <Checkbox checked={nominee} onChange={setNominee}>代持</Checkbox>
            {ownerRoles.length > 0 && <SelectField options={[["", "股东"] as [string, string], ...ownerRoles.map((r) => [r.id, roleLabel(r)] as [string, string])]} value={roleID} onChange={setRoleID} minWidth={150} />}
          </div>, ownerRoles.length ? "合同会社、LLC 等用本地的所有者名称（社員、Member）。" : undefined)
            : row("职务", <div className="row gap8">
              <SelectField options={officerRoles.map((r) => [r.id, roleLabel(r)] as [string, string])} value={roleID} onChange={setRoleID} minWidth={240} />
              <input className="field grow" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="自定义职务名（可选）" aria-label="自定义职务" />
            </div>)}
          {row("这是", <Segmented options={[[false, "新发生的变更"], [true, "补录已有事实"]] as [boolean, string][]} value={backfill} onChange={(v) => { setNatureTouched(true); setBackfill(v); }} />,
            backfill ? "补录不会生成提醒。" : undefined)}
          {row("生效日期", <div className="row gap12">
            {unknown ? <span className="field muted u-width-170px u-display-inline-flex u-align-items-center">未知</span> : <DateField value={effective} onChange={setEffective} />}
            <Checkbox checked={unknown} onChange={(v) => { setUnknown(v); if (!v && !effective) setEffective(store.today); }}>不知道生效日期</Checkbox>
          </div>)}
          {row("资料截至", <div className="row"><DateField value={asOf} onChange={setAsOf} placeholder="可留空" /></div>)}
          {row("依据", <>
            {evOpts.length ? <SelectField options={[["", "暂时没有依据"] as [string, string], ...evOpts]} value={docID} onChange={(v) => { setDocID(v); setVerified(!!v); }} minWidth={420} />
              : <span className="t-meta muted u-padding-top-11px">这家公司还没有归档文件，可以先保存，之后再关联。</span>}
            {docID && <input className="field u-width-140px" value={page} onChange={(e) => setPage(e.target.value)} placeholder="页码（可选）" aria-label="页码" />}
          </>)}
          {/* beta.21（Figma R4·A）：“将记录”摘要移到底栏左侧，和保存按钮在同一视线 */}
        </div>
      </SheetScaffold>
    </Modal>
  );
}

function companyTintFor(store: Store, groupID: string) {
  const g = store.group(groupID);
  return g ? ({ "--g": store.brandColor(g) } as React.CSSProperties) : undefined;
}

// MARK: - 缺依据清单

export function VerifyView() {
  const { store, router } = useApp();
  const [mode, setMode] = useState<"company" | "missing">("company");
  const all = store.unverified;
  const evidenceFiles = useMemo(() => {
    const owners = new Set<string>();
    const byID = new Map<string, Document>();
    for (const d of store.data.documents) {
      if (d.supersededBy) continue;
      owners.add(refKey(d.owner));
      byID.set(d.id, d);
    }
    return { owners, byID };
  }, [store.data.documents]);
  const companyOf = (x: (typeof all)[number]) => x.item.companyID;
  const total = store.data.holdings.filter((h) => !h.to).length + store.data.appointments.filter((a) => !a.to).length;
  const migrated = all.filter((x) => x.item.migrated).length;
  const missing = all.filter((x) => !store.hasEvidence(x.item)).length;
  const groups = new Map<string, typeof all>();
  for (const x of mode === "missing" ? all.filter((y) => !store.hasEvidence(y.item)) : all) {
    const k = companyOf(x); if (!groups.has(k)) groups.set(k, []); groups.get(k)!.push(x);
  }
  const order = [...groups.keys()].sort((a, b) => (store.company(a)?.name ?? "").localeCompare(store.company(b)?.name ?? ""));
  return (
    <div className="col grow scroll u-min-height-0 u-padding-0-page-edge-32px">
      <PageHeader title="缺依据" subtitle={`${all.length} 条股权和任职还没附依据文件`} stats={[
        { label: "缺依据", value: all.length, unit: "条", tone: all.length ? "warn" : undefined },
        { label: "有依据", value: Math.max(0, total - all.length), unit: "条" },
        ...(migrated ? [{ label: "其中从 4.3 迁移", value: migrated, unit: "条", tone: "accent" as const }] : []),
      ]}>
      </PageHeader>
      {migrated > 0 && <span className="t-meta muted u-margin-10px-2px-0">其中 {migrated} 条是 4.3 迁移来的旧记录，附上依据文件后就会从这里移走。</span>}
      {!order.length ? <EmptyStateView symbol="checkmark.seal" art="stamp" title={delight(["全部有依据", "每一条都站得住", "依据齐了"])} message="每条股权和任职都关联了依据文件。" /> : (
        <div className="col u-gap-12px u-margin-top-16px">
          {order.map((cid) => {
            const c = store.company(cid);
            if (!c) return null;
            const g = store.brandOf(cid);
            return (
              <section key={cid} className="surface col u-padding-16px-20px u-gap-2px">
                <div className="row gap10 u-margin-bottom-6px">
                  <span className="v4-code" style={companyTint(store, cid)}>{badgeText(c.jurisdiction)}</span>
                  <button className="v4-link u-font-weight-fw-strong u-font-size-fs-subtitle" onClick={() => router.openCompany(cid)}>{c.name}</button>
                  {g && <span className="v4-chip"><span className="v4-dot" style={{ background: store.brandColor(g) }} />{g.name}</span>}
                  <span className="spacer" /><span className="t-meta muted">{groups.get(cid)!.length} 条</span>
                </div>
                {groups.get(cid)!.map((x) => <VerifyRow key={x.item.id} x={x} company={c} evidenceFiles={evidenceFiles} />)}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

function VerifyRow({ x, company, evidenceFiles }: { x: { kind: "holding" | "appointment"; item: Holding | Appointment }; company: Company; evidenceFiles: { owners: Set<string>; byID: Map<string, Document> } }) {
  const { store } = useApp();
  const isH = x.kind === "holding";
  const h = x.item as Holding, a = x.item as Appointment;
  const role = roleByID(x.item.roleID);
  const who = isH ? store.nameOf(h.holder) : store.person(a.personID)?.name ?? "";
  const what = isH ? `${role ? role.name + " · " : ""}${percentLabel(h.percent)}` : `${role ? roleCategoryLabel[role.category] : a.title}`;
  const owner = ref("company", company.id);
  const related = isH ? h.holder : ref("person", a.personID);
  const hasOptions = evidenceFiles.owners.has(refKey(owner)) || evidenceFiles.owners.has(refKey(related));
  const prompt: [string, string] = ["", "选择依据文件"];
  const [docID, setDocID] = useState(x.item.evidence?.documentID ?? "");
  const [page, setPage] = useState(x.item.evidence?.page ?? "");
  const current = evidenceFiles.byID.get(docID);
  const eligible = current && (sameRef(current.owner, owner) || sameRef(current.owner, related));
  return (
    <div className="row gap12 verify-row">
      <span className="v4-chip u-width-80px u-justify-content-center u-flex-none">{isH ? (role?.name ?? "股东") : (role?.name ?? a.title)}</span>
      <span className="col u-width-240px u-flex-none u-min-width-0"><b className="ellipsis">{who}</b><span className="t-meta muted ellipsis">{what} · {provenanceText(x.item)}</span></span>
      {hasOptions ? <SelectField options={eligible ? [prompt, evidenceOption(store, current)] : [prompt]}
        optionsWhenOpen={() => [prompt, ...evidenceOptions(store, company.id, [related])]} value={docID} onChange={setDocID} minWidth={260} maxWidth={320} />
        : <span className="t-meta muted">没有可用文件，先归档</span>}
      {docID && <input className="field u-width-70px" value={page} onChange={(e) => setPage(e.target.value)} placeholder="页码" aria-label="页码" />}
      <span className="spacer" />
      <Button size="small" kind={docID ? "primary" : "secondary"} disabled={!docID} icon="checkmark"
        onClick={() => store.setProvenance(x.kind, x.item.id, { evidence: { documentID: docID, ...(page.trim() ? { page: page.trim() } : {}) }, verified: true }, "关联依据")}>关联依据</Button>
    </div>
  );
}

export const roleCategoryOf = (roleID?: string): RoleCategory | undefined => roleByID(roleID)?.category;
