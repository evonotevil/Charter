// beta.10 记一次变更：左边按分组列出具体动作，右边是这个动作的表单和“保存后会”。
// 标题、表单、预览、提交按钮始终指向同一个动作；切换动作时如果已经填了内容，先确认再丢弃。
// 生效日期在未来的公司资料变更不会立刻改公司，到生效日才写入。

import { useMemo, useRef, useState } from "react";
import * as D from "../domain/day";
import { type ChangeKind, type CompanyStatus, type Evidence, type NodeRef, type PendingField, companyStatusLabel, companyStatuses, documentLabel, newPerson, ref, uuid } from "../domain/models";
import { percentLabel } from "../domain/engine";
import { guessRole, roleByID, rolesFor } from "../domain/roles";
import { useApp } from "../state/hooks";
import { Icon } from "../ui/Icon";
import { Button, ConfirmSheet, DateField, JurisdictionBadge, Modal, Note, Pill, Segmented, SelectField, SheetScaffold, TextField } from "../ui/kit";
import "./changeWizard.css";

type TypeID = "officers" | "agentReg" | "shares" | "name" | "address" | "fiscal" | "agent" | "status";
type TypeDef = { id: TypeID; title: string; verb: string; icon: string; kind: ChangeKind; field?: PendingField };
const groups: { title: string; types: TypeDef[] }[] = [
  { title: "人员", types: [
    { id: "officers", title: "任免董事、高管或秘书", verb: "任免", icon: "person.2", kind: "directorChange" },
    { id: "agentReg", title: "更换公司秘书或授权代表", verb: "更换", icon: "arrow.triangle.2.circlepath", kind: "directorChange" },
  ] },
  { title: "股权", types: [
    { id: "shares", title: "调整持股", verb: "持股", icon: "chart.pie", kind: "shareholderChange" },
  ] },
  { title: "公司资料", types: [
    { id: "name", title: "变更公司名称", verb: "名称", icon: "textformat", kind: "nameChange", field: "name" },
    { id: "address", title: "变更注册地址", verb: "地址", icon: "mappin", kind: "addressChange", field: "registeredAddress" },
    { id: "fiscal", title: "变更财年结束日", verb: "财年", icon: "calendar", kind: "other", field: "fiscalYearEnd" },
    { id: "agent", title: "更换默认中介", verb: "中介", icon: "briefcase", kind: "other", field: "defaultPartyID" },
  ] },
  { title: "公司状态", types: [
    { id: "status", title: "变更公司状态", verb: "状态", icon: "power", kind: "statusChange", field: "status" },
  ] },
];
const allTypes = groups.flatMap((g) => g.types);
// beta.24：“还没选”属于指引，不是错误——灰字；没有可替换的人时给中性提示 + 改用“任免”
const PICK_REP = "先在左栏选要被替换的公司秘书或授权代表。";
const NO_REPS = "这家公司还没有公司秘书或授权代表，没有可替换的人。";
const isHint = (b?: string) => b === PICK_REP || b === NO_REPS;
const saveLabel: Record<TypeID, string> = { officers: "保存变更", agentReg: "保存变更", shares: "保存变更", name: "保存变更", address: "保存变更", fiscal: "保存变更", agent: "保存变更", status: "保存变更" };

type Joiner = { key: string; personID: string; newName: string; title: string };
export type ShareRow = { key: string; holder: NodeRef | null; newName: string; before: number; after: number; holdingID?: string };

/** 持股变更的唯一口径：合计、校验、预览、保存都用这里给出的有效行。 */
export function evaluateShareRows(rows: ShareRow[], nameOf: (r: ShareRow) => string) {
  const errors: string[] = [];
  const effective = rows.filter((r) => {
    if (r.holdingID) return true; // 原有股东：比例改成 0 表示全部转出
    const named = !!nameOf(r);
    if (!named && r.after > 0) { errors.push("新股东行填了比例但没有名字"); return false; }
    return named && r.after > 0;
  });
  const total = Math.round(effective.reduce((s, r) => s + (Number(r.after) || 0), 0) * 100) / 100;
  const changed = effective.filter((r) => r.before !== r.after);
  if (effective.every((r) => !r.after)) errors.push("变更后没有任何股东，至少要有一位");
  else if (Math.abs(total - 100) > 0.001) errors.push(`合计 ${percentLabel(total)}，需要等于 100%`);
  return { effective, changed, total, errors, ok: !errors.length && changed.length > 0 };
}

export function ChangeWizard({ companyID, initialType, appointmentID, onClose }: { companyID: string; initialType?: TypeID; appointmentID?: string; onClose: () => void }) {
  const { store } = useApp();
  const c = store.company(companyID);
  const [type, setType] = useState<TypeID>(initialType ?? "officers");
  const [pendingType, setPendingType] = useState<TypeID | null>(null);
  // rc.11（P2）：记住右侧表单里最后编辑的输入框；“继续填写”后焦点回到那里（没编辑过才回到变更类型）
  const lastField = useRef<HTMLElement | null>(null);
  const backToDraft = () => requestAnimationFrame(() => {
    const el = lastField.current;
    if (el && el.isConnected) el.focus(); else document.querySelector<HTMLElement>(`.cw2-nav [data-type="${type}"]`)?.focus();
  });
  const [askDiscard, setAskDiscard] = useState(false);
  const [date, setDate] = useState<D.Day>(store.today);
  const [dateOK, setDateOK] = useState(true);
  const [mode, setMode] = useState<"formal" | "correction">("formal");
  const allOfficers = store.officers(companyID);
  // beta.15：“更换公司秘书或授权代表”只列秘书与代表类职务，且必须有继任人
  const isRep = (a: { roleID?: string; title: string }) => (roleByID(a.roleID) ?? guessRole(a.title, c?.jurisdiction ?? "", c?.entityForm ?? ""))?.category === "representative" || /秘书|授权代表|指定代表|secretary|authori[sz]ed|representative/i.test(a.title);
  const repTitles = c ? rolesFor(c.jurisdiction, c.entityForm ?? "", "representative").map((r) => r.name) : ["公司秘书", "授权代表"];
  const holdings = store.directShareholders(companyID);
  const initShares = (): ShareRow[] => holdings.map((h) => ({ key: h.id, holder: h.holder, newName: "", before: h.percent, after: h.percent, holdingID: h.id }));
  const [leaving, setLeaving] = useState<Set<string>>(() => new Set(appointmentID ? [appointmentID] : []));
  const [joiners, setJoiners] = useState<Joiner[]>([]);
  const [shares, setShares] = useState<ShareRow[]>(initShares);
  const [newName, setNewName] = useState(c?.name ?? "");
  const [address, setAddress] = useState(c?.registeredAddress ?? "");
  const [fiscal, setFiscal] = useState(c?.fiscalYearEnd ?? "12-31");
  const [partyID, setPartyID] = useState(c?.defaultPartyID ?? "");
  const [status, setStatus] = useState<CompanyStatus>(c?.status ?? "active");
  const [evidenceID, setEvidenceID] = useState("");
  const def = allTypes.find((t) => t.id === type)!;
  const events = useMemo(() => store.previewChangeEvents(def.kind, companyID, date), [def, companyID, date, store.data]);
  if (!c) return null;

  const officers = type === "agentReg" ? allOfficers.filter(isRep) : allOfficers;
  const docs = store.ownedDocuments(ref("company", companyID));
  const personName = (j: Joiner) => j.personID ? store.person(j.personID)?.name ?? "" : j.newName.trim();
  const holderName = (r: ShareRow) => r.holder ? store.nameOf(r.holder) : r.newName.trim();
  const shareEval = evaluateShareRows(shares, holderName);
  const future = date > store.today;

  const details: string[] = (() => {
    switch (type) {
      case "officers": case "agentReg": return [
        ...officers.filter((a) => leaving.has(a.id)).map((a) => `${store.person(a.personID)?.name ?? ""} 离任${a.title}`),
        ...joiners.filter((j) => personName(j) && j.title.trim()).map((j) => `${personName(j)} 就任${j.title.trim()}`)];
      case "shares": return shareEval.changed.map((r) => `${holderName(r)} ${r.holdingID ? percentLabel(r.before) : "0%"} → ${percentLabel(r.after)}`);
      case "name": return newName.trim() && newName.trim() !== c.name ? [`公司名称 ${c.name} → ${newName.trim()}`] : [];
      case "address": return address.trim() && address.trim() !== c.registeredAddress ? [`注册地址改为 ${address.trim()}`] : [];
      case "fiscal": return /^\d{2}-\d{2}$/.test(fiscal) && fiscal !== c.fiscalYearEnd ? [`财年结束日 ${c.fiscalYearEnd} → ${fiscal}`] : [];
      case "agent": return partyID !== (c.defaultPartyID ?? "") ? [`默认中介改为 ${store.party(partyID)?.name ?? "未指定"}`] : [];
      case "status": return status !== c.status ? [`状态 ${companyStatusLabel[c.status]} → ${companyStatusLabel[status]}`] : [];
    }
  })();
  const isField = !!def.field;
  const correction = mode === "correction";
  const halfJoiner = (type === "officers" || type === "agentReg") && joiners.some((j) => !personName(j) || !j.title.trim());
  const completeJoiners = joiners.filter((j) => personName(j) && j.title.trim());
  const repProblem = type !== "agentReg" ? undefined
    : !officers.length ? NO_REPS
    : !officers.some((a) => leaving.has(a.id)) ? PICK_REP
    : !completeJoiners.length ? "更换需要填写继任人。只录离任请改用“任免董事、高管或秘书”。"
    : completeJoiners.some((j) => !isRep({ title: j.title })) ? "继任职务必须是公司秘书或授权代表类。"
    : undefined;
  const blocker = correction && !isField ? "人员和持股的更正请在公司页对应那一行直接编辑。"
    : !correction && !dateOK ? "生效日期不是有效日期，改正后才能保存。"
    : type === "shares" ? shareEval.errors[0]
    : halfJoiner ? "就任那一行还没填完整（名字和职务），填完或移除后再保存。"
    : repProblem;
  const canSave = details.length > 0 && !blocker;

  const resetForms = () => {
    setLeaving(new Set()); setJoiners([]); setShares(initShares()); setNewName(c.name); setAddress(c.registeredAddress ?? "");
    setFiscal(c.fiscalYearEnd ?? "12-31"); setPartyID(c.defaultPartyID ?? ""); setStatus(c.status); setEvidenceID("");
  };
  // beta.15：取消、✕、Esc 与切换动作统一：填过内容先确认再丢弃
  const dirty = details.length > 0 || joiners.length > 0 || !!evidenceID;
  const requestClose = () => { if (dirty) setAskDiscard(true); else onClose(); };
  const pick = (t: TypeID) => {
    if (t === type) return;
    if (details.length || joiners.length) { setPendingType(t); return; }
    resetForms(); setType(t);
  };
  const fieldKey = { name: "name", address: "registeredAddress", fiscal: "fiscalYearEnd", agent: "defaultPartyID", status: "status" } as const;
  const fieldLabel = { name: "公司名称", address: "注册地址", fiscal: "财年结束日", agent: "默认中介", status: "公司状态" } as const;

  const save = () => {
    if (!canSave) return;
    if (correction && isField) {
      const t = type as keyof typeof fieldKey;
      const value: any = t === "name" ? newName.trim() : t === "address" ? address.trim() : t === "fiscal" ? fiscal : t === "agent" ? (partyID || undefined) : status;
      store.editCompanyField(c, fieldKey[t], value, fieldLabel[t]);
      onClose(); return;
    }
    const ev: Evidence | undefined = evidenceID ? { documentID: evidenceID } : undefined;
    const prov = ev ? { evidence: ev, verified: true } : { verified: false }; // rc.7（P0）：始终写明，避免重启后被当成旧数据迁移
    const value: unknown = type === "name" ? newName.trim() : type === "address" ? address.trim() : type === "fiscal" ? fiscal : type === "agent" ? partyID : status;
    const pending = def.field && future ? { field: def.field, value } : undefined;
    store.recordStructuredChange(companyID, def.kind, date, details.join("；"), (d) => {
      switch (type) {
        case "officers": case "agentReg":
          for (const a of d.appointments) if (leaving.has(a.id) && officers.some((o) => o.id === a.id)) { a.to = date; if (ev) a.evidence = a.evidence ?? ev; }
          for (const j of joiners) {
            if (!personName(j) || !j.title.trim()) continue;
            let pid = j.personID;
            if (!pid) { const p = newPerson(j.newName.trim()); d.people.push(p as any); pid = p.id; }
            d.appointments.push({ id: uuid(), personID: pid, companyID, title: j.title.trim(), from: date, recordedOn: store.today, ...prov } as any);
          }
          break;
        case "shares":
          for (const r of shareEval.changed) {
            if (r.holdingID) { const h = d.holdings.find((x) => x.id === r.holdingID); if (h) h.to = date; }
            if (r.after > 0) {
              let holder = r.holder;
              if (!holder) { const p = newPerson(r.newName.trim()); d.people.push(p as any); holder = ref("person", p.id); }
              const old = holdings.find((h) => h.id === r.holdingID);
              d.holdings.push({ id: uuid(), holder, companyID, percent: Number(r.after), shares: "", shareClass: old?.shareClass ?? "", isNominee: old?.isNominee ?? false, from: date, recordedOn: store.today, ...prov } as any);
            }
          }
          break;
        default: {
          if (pending) break; // 未来生效：到日期才写入公司
          const x = d.companies.find((y) => y.id === companyID)!;
          if (type === "name") { if (!x.formerNames.includes(x.name)) x.formerNames.push(x.name); x.name = newName.trim(); }
          else if (type === "address") x.registeredAddress = address.trim();
          else if (type === "fiscal") x.fiscalYearEnd = fiscal as any;
          else if (type === "agent") x.defaultPartyID = partyID || undefined;
          else if (type === "status") x.status = status;
        }
      }
    }, ev, pending);
    onClose();
  };

  const peopleOptions: [string, string][] = [["", "新人员（输入名字）"], ...store.data.people.map((p) => [p.id, p.name] as [string, string])];
  const holderOptions: [string, string][] = [["", "新人员（输入名字）"], ...store.data.people.map((p) => [`person:${p.id}`, p.name] as [string, string]), ...store.data.companies.filter((x) => x.id !== companyID).map((x) => [`company:${x.id}`, x.name] as [string, string])];
  const affected = store.affectedCategories(def.kind);

  const form = (
    <div className="col gap16">
      {(type === "officers" || type === "agentReg") && <div className="cw-board">
        <div className="cw-col">
          <span className="t-label muted">现在</span>
          {officers.map((a) => { const on = leaving.has(a.id); return (
            <div key={a.id} className={`cw-person ${on ? "leaving" : ""}`}>
              <span className="col grow u-min-width-0"><b className="ellipsis">{store.person(a.personID)?.name}</b><span className="t-small muted">{a.title}{a.from ? ` · 自 ${D.long(a.from)}` : ""}</span></span>
              <Button size="small" onClick={() => setLeaving((s) => { const n = new Set(s); if (on) n.delete(a.id); else n.add(a.id); return n; })}>{on ? "撤销离任" : "设为离任"}</Button>
            </div>); })}
          {!officers.length && <span className="t-meta muted">{type === "agentReg" ? "这家公司没有公司秘书或授权代表。要新增，请用“任免董事、高管或秘书”。" : "还没有董事或高管。"}</span>}
          {type === "agentReg" && <button className="link t-meta u-align-self-flex-start" onClick={() => pick("officers")}>只录离任？改用“任免”</button>}
        </div>
        <span className="cw-arrow" aria-hidden><Icon name="arrow.right" size={18} /></span>
        <div className="cw-col">
          <span className="t-label muted">变更后</span>
          {officers.map((a) => <div key={a.id} className="cw-person static"><span className="col grow u-min-width-0"><b className="ellipsis">{store.person(a.personID)?.name}</b><span className="t-small muted">{a.title}</span></span>{leaving.has(a.id) ? <Pill text="离任" kind="bad" /> : <Pill text="不变" />}</div>)}
          {joiners.map((j, i) => (
            <div key={j.key} className="cw-person new col gap6">
              <SelectField minWidth={0} value={j.personID} onChange={(v) => setJoiners((l) => l.map((x, k) => k === i ? { ...x, personID: v } : x))} options={peopleOptions} ariaLabel="就任的人" />
              {!j.personID && <TextField value={j.newName} onChange={(v) => setJoiners((l) => l.map((x, k) => k === i ? { ...x, newName: v } : x))} placeholder="新人员名字" />}
              <div className="row gap6">{type === "agentReg"
                ? <SelectField minWidth={0} value={j.title} onChange={(v) => setJoiners((l) => l.map((x, k) => k === i ? { ...x, title: v } : x))} options={repTitles.map((t) => [t, t] as [string, string])} ariaLabel="继任职务" />
                : <TextField value={j.title} onChange={(v) => setJoiners((l) => l.map((x, k) => k === i ? { ...x, title: v } : x))} placeholder="董事" />}
                <button className="link t-meta" onClick={() => setJoiners((l) => l.filter((_, k) => k !== i))}>移除</button></div>
            </div>))}
          <button className="link t-meta u-align-self-flex-start" onClick={() => setJoiners((l) => [...l, { key: uuid(), personID: "", newName: "", title: type === "agentReg" ? repTitles[0] ?? "公司秘书" : "董事" }])}>{type === "agentReg" ? "+ 填写继任人" : "+ 就任一人"}</button>
        </div>
      </div>}
      {type === "shares" && <div className="col gap8">
        <div className="cw-share head"><span>股东</span><span>现在</span><span>变更后</span><span /></div>
        {shares.map((r, i) => (
          <div key={r.key} className="cw-share">
            {r.holdingID ? <b className="ellipsis">{holderName(r)}</b> : <span className="col gap6"><SelectField minWidth={0} value={r.holder ? `${r.holder.kind}:${r.holder.id}` : ""} ariaLabel="新股东" onChange={(v) => setShares((l) => l.map((x, k) => k === i ? { ...x, holder: v ? { kind: v.split(":")[0] as "person" | "company", id: v.split(":")[1] } : null } : x))} options={holderOptions} />
              {!r.holder && <TextField value={r.newName} onChange={(v) => setShares((l) => l.map((x, k) => k === i ? { ...x, newName: v } : x))} placeholder="新股东名字" invalid={!r.newName.trim() && r.after > 0} />}</span>}
            <span className="muted num">{r.holdingID ? percentLabel(r.before) : "—"}</span>
            <span className="pct-field"><TextField value={String(r.after)} onChange={(v) => setShares((l) => l.map((x, k) => k === i ? { ...x, after: Number(v.replace(/[^\d.]/g, "")) || 0 } : x))} width={96} ariaLabel="变更后比例" /><span className="pct-suffix" aria-hidden>%</span></span>
            {!r.holdingID ? <button className="link t-meta" onClick={() => setShares((l) => l.filter((_, k) => k !== i))}>移除</button> : <span />}
          </div>))}
        <button className="link t-meta u-align-self-flex-start" onClick={() => setShares((l) => [...l, { key: uuid(), holder: null, newName: "", before: 0, after: 0 }])}>+ 新股东</button>
        <span className={`t-meta ${blocker && !isHint(blocker) ? "red-text" : "muted"}`} role={blocker && !isHint(blocker) ? "alert" : undefined}>{blocker ?? `合计 ${percentLabel(shareEval.total)}`}</span>
      </div>}
      {type === "name" && <label className="col gap6"><span className="t-label muted">新名称（原名 {c.name} 会保留为曾用名）</span><TextField value={newName} onChange={setNewName} /></label>}
      {type === "address" && <div className="col gap6"><span className="t-label">{correction ? "正确的地址" : "新地址"}</span><TextField value={address} onChange={setAddress} multiline rows={2} /></div>}
      {type === "fiscal" && <label className="col gap6"><span className="t-label muted">新的财年结束日（MM-DD）</span><TextField value={fiscal} onChange={setFiscal} width={120} invalid={!/^\d{2}-\d{2}$/.test(fiscal)} /></label>}
      {type === "agent" && <label className="col gap6"><span className="t-label muted">默认中介</span><SelectField minWidth={280} value={partyID} onChange={setPartyID} options={[["", "未指定"], ...store.data.parties.map((p) => [p.id, p.name] as [string, string])]} /></label>}
      {type === "status" && <label className="col gap6"><span className="t-label muted">新状态</span><SelectField minWidth={240} value={status} onChange={setStatus} options={companyStatuses.map((x) => [x, companyStatusLabel[x]] as [CompanyStatus, string])} />
        {(status === "dissolved" || status === "redomiciled") && <span className="t-meta muted">之后不再生成新的申报事项；资料和文件都保留。</span>}</label>}
      {!correction && <div className="cw-meta-row"><label className="col gap6 cw3-date"><span className="t-label">生效日期</span>
        <span className="row gap10 u-align-items-flex-start u-flex-wrap-wrap"><DateField value={date} onChange={(v) => v && setDate(v)} allowsClear={false} onValidity={setDateOK} ariaLabel="生效日期" />
          {future && dateOK && <span className="t-meta muted u-padding-top-8px">未来生效：到 {D.long(date)} 才会改到公司资料上。</span>}</span>
        {!dateOK && <span className="t-meta red-text" role="alert">这不是有效日期（例如 2026-02-30 不存在），改正后才能保存。</span>}</label>
      <label className="col gap6"><span className="t-label muted">依据</span>
        <SelectField minWidth={0} value={evidenceID} onChange={setEvidenceID} options={[["", "暂不关联"], ...docs.map((x) => [x.id, `${documentLabel(x, store.docType(x.typeID)?.name)}${x.issueDate ? ` · ${D.list(x.issueDate)}` : ""}`] as [string, string])]} /></label></div>}
      {blocker === NO_REPS ? <Note action={<Button kind="secondary" size="small" onClick={() => pick("officers")}>改用“任免”</Button>}>{NO_REPS}</Note>
        : blocker && dateOK && !isHint(blocker) && type !== "shares" && <span className="t-meta red-text" role="alert">{blocker}</span>}
    </div>
  );

  const current: [string, string][] = (() => {
    switch (type) {
      case "officers": case "agentReg": return [["现任", officers.length ? `${officers.length} 项任职` : "还没有董事或高管"]];
      case "shares": return [["直接股东", holdings.length ? holdings.map((h) => `${store.nameOf(h.holder)} ${percentLabel(h.percent)}`).join("、") : "还没有股东"]];
      case "name": return [["当前名称", c.name]];
      case "address": return [["当前注册地址", c.registeredAddress || "未填写"]];
      case "fiscal": return [["当前财年结束日", c.fiscalYearEnd ?? "未填写"]];
      case "agent": return [["当前默认中介", store.party(c.defaultPartyID ?? "")?.name ?? "未指定"]];
      case "status": return [["当前状态", companyStatusLabel[c.status]]];
    }
  })();
  const objectCard = <div className="cw3-object">{current.map(([k, v]) => <span key={k} className="col u-min-width-0"><span className="t-small muted">{k}</span><b className="cw3-object-v">{v}</b></span>)}</div>;

  const preview = (
    <aside className="cw-preview" aria-live="polite">
      <b className="t-subtitle">保存后会</b>
      {correction ? <div className="col cw-timeline">
        <div className="cw-step"><span className="cw-step-ic"><Icon name="checkmark" size={15} /></span><span className="col"><b>直接改正公司资料</b><span className="t-small muted">{details.length ? details.join("；") : "改好左边的内容后，这里显示改正结果。"}</span></span></div>
        <div className="cw-step"><span className="cw-step-ic"><Icon name="calendar.badge.clock" size={15} /></span><span className="col"><b>不写入变更历史，不生成申报</b><span className="t-small muted">只是录错了才用更正；真实发生的变更请选“记录正式变更”。</span></span></div>
      </div> : details.length ? <div className="col cw-timeline">
        <div className="cw-step"><span className="cw-step-ic"><Icon name="clock.arrow.circlepath" size={15} /></span><span className="col"><b>写入变更历史{future ? `（${date} 生效）` : ""}</b><span className="t-small muted">{details.join("；")}</span></span></div>
        {def.field && future && <div className="cw-step"><span className="cw-step-ic"><Icon name="calendar" size={15} /></span><span className="col"><b>到生效日才改公司资料</b><span className="t-small muted">在那之前公司页仍显示现状，并提示即将变更。</span></span></div>}
        <div className="cw-step"><span className="cw-step-ic"><Icon name="calendar.badge.clock" size={15} /></span><span className="col"><b>{events.length ? `生成 ${events.length} 件申报` : "不生成申报"}</b>
          <span className="t-small muted">{events.length ? events.map((e) => `${e.name} · ${D.long(e.due)}前`).join("；") : `${store.jurisdictionName(c.jurisdiction)}没有对应的申报规则。`}</span></span></div>
        {affected.length > 0 && <div className="cw-step"><span className="cw-step-ic"><Icon name="doc.text" size={15} /></span><span className="col"><b>标记相关文件需要更新</b><span className="t-small muted">{affected.join("、")}</span></span></div>}
      </div> : <span className="t-small muted">{blocker ?? "左边每改一项，这里会列出写入的历史、生成的申报和需要更新的文件。"}</span>}
    </aside>
  );

  // beta.26 方案 A：左栏固定、主区单独滚动、右侧常驻“保存后会”；底栏写明还差什么
  const missing = canSave ? null : !details.length ? (type === "officers" ? "至少改动一项（设为离任，或就任一人）" : type === "agentReg" ? "选要被替换的人，并填写继任人" : type === "shares" ? "至少改动一位股东的比例" : "先填写新的内容") : blocker && isHint(blocker) ? blocker.replace(/。$/, "") : blocker;
  return (
    <Modal onClose={requestClose}>
      <SheetScaffold className="change-wizard" title="记一次变更" context={<><JurisdictionBadge code={c.jurisdiction} size={22} /><span>{c.name}</span></>} width={1120} height={820} fixedHeight
        onCloseButton={requestClose}
        headerTrailing={<Segmented ariaLabel="记录方式" radio value={mode} onChange={setMode} options={[["formal", "记一笔变更"], ["correction", "改正录错"]]} />}
        leading={missing ? <span className="t-small cw-missing">还差：{missing}</span> : <span className="t-small muted">{correction ? "更正不进历史、不生成申报。" : "保存后可撤销。"}</span>}
        trailing={<><Button onClick={requestClose}>取消</Button><Button kind="primary" disabled={!canSave} onClick={save}>{correction ? "保存更正" : saveLabel[type]}</Button></>}>
        <div className="cw2 cwA">
          {/* rc.7（P2-3）：标准单选组。整组一个 Tab 停靠点（选中项）；方向键在组内切换并选中，有未保存输入时照常走草稿保护 */}
          <nav className="cw2-nav" aria-label="变更类型" role="radiogroup" onKeyDown={(e) => {
            const order = groups.flatMap((g) => g.types.map((t) => t.id));
            const step = e.key === "ArrowDown" || e.key === "ArrowRight" ? 1 : e.key === "ArrowUp" || e.key === "ArrowLeft" ? -1 : e.key === "Home" ? "first" : e.key === "End" ? "last" : 0;
            if (!step) return;
            e.preventDefault();
            const cur = order.indexOf((document.activeElement as HTMLElement | null)?.dataset.type as TypeID ?? type);
            const next = step === "first" ? order[0] : step === "last" ? order[order.length - 1] : order[(cur + (step as number) + order.length) % order.length];
            // rc.10（P2）：有草稿时先确认，焦点留在当前选中项；确认切换后再移到新类型
            if (!(details.length || joiners.length)) e.currentTarget.querySelector<HTMLElement>(`[data-type="${next}"]`)?.focus();
            pick(next);
          }}>
            {groups.map((g) => <div key={g.title} className="cw2-group" role="group" aria-label={g.title}>
              <span className="cw2-group-title" aria-hidden="true">{g.title}</span>
              {g.types.map((t) => <button key={t.id} type="button" role="radio" data-type={t.id} aria-checked={type === t.id} tabIndex={type === t.id ? 0 : -1} className={`cw2-action ${type === t.id ? "on" : ""}`} onClick={() => pick(t.id)}>
                <Icon name={t.icon} size={16} /><span>{t.title}</span></button>)}
            </div>)}
          </nav>
          <section className="cw2-main cw3-main cwA-main" key={type} onFocusCapture={(e) => { const t = e.target as HTMLElement; if (t.matches("input, textarea, select, [role=combobox]")) lastField.current = t; }}>
            <h3 className="cw2-title">{def.title}</h3>
            {!(type === "officers" || type === "agentReg" || type === "shares") && objectCard}
            {form}
          </section>
          <aside className="cwA-side">{preview}</aside>
        </div>
      </SheetScaffold>
      {askDiscard && <ConfirmSheet title="放弃这次变更？" message={`“${def.title}”里已经填写的内容不会保存。`} cancelTitle="继续填写" confirmTitle="放弃并关闭" destructive focusCancel
        onClose={() => { setAskDiscard(false); backToDraft(); }} onConfirm={() => { setAskDiscard(false); onClose(); }} />}
      {pendingType && <ConfirmSheet title={`切换到“${allTypes.find((t) => t.id === pendingType)!.title}”？`} message={`“${def.title}”里已经填写的内容会被丢弃。`}
        cancelTitle="继续填写" confirmTitle="丢弃并切换" destructive focusCancel
        onClose={() => { setPendingType(null); backToDraft(); }}
        onConfirm={() => { const t = pendingType; lastField.current = null; resetForms(); setType(t); setPendingType(null); requestAnimationFrame(() => document.querySelector<HTMLElement>(`.cw2-nav [data-type="${t}"]`)?.focus()); }} />}
    </Modal>
  );
}

export const changeTypeForKind = (kind: ChangeKind | undefined): TypeID | undefined =>
  kind === "directorChange" ? "officers" : kind === "shareholderChange" ? "shares" : kind === "addressChange" ? "address" : kind === "nameChange" ? "name" : kind === "statusChange" ? "status" : undefined;
