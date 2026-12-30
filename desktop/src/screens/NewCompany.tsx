// Charter 4 新建公司：一张表填完。股东选已有的公司或人，没有就就地新建；年审日期按法域规则自动排出。

import { cmdKey } from "../ui/keys";
import { PercentField } from "./Editors";
import { useEffect, useMemo, useRef, useState } from "react";
import { platform } from "../platform/platform";
import { processInbox, updateInbox } from "../state/lifecycle";
import { useApp } from "../state/hooks";
import * as D from "../domain/day";
import { type NodeRef, effectiveRule, ref, ruleApplies, sameRef } from "../domain/models";
import { dueDates } from "../domain/engine";
import { Icon } from "../ui/Icon";
import { Avatar, Button, ConfirmSheet, DateField, JurisdictionBadge, Modal, Popover, PopoverRow, Segmented, SelectField, SheetScaffold, StepBar } from "../ui/kit";
import { OnboardProgress, OnboardUploadBody, onboardDone, onboardItems } from "./OnboardUpload";
import { badgeText } from "../ui/kit";
import { companyTint } from "../ui/uistyle";
import "./newCompany.css";
import { rolesFor } from "../domain/roles";
import { JurisdictionForm } from "./Settings";

type Holder = { kind: "existing"; ref: NodeRef } | { kind: "newCompany"; name: string; jurisdiction: string; entityForm?: string } | { kind: "newPerson"; name: string } | null;

type ExtraHolder = { ref?: NodeRef; name: string; percent: number };
/** 已有股东时新建法人股东：追加而不是替换。新公司成为主行（要选法域），原主行带着比例移到附加行。 */
export function addNewCompanyHolder(st: { holder: Holder; percent: number; extras: ExtraHolder[] }, name: string, nameOf: (r: NodeRef) => string): { holder: Holder; percent: number; extras: ExtraHolder[] } {
  const used = (st.holder ? st.percent : 0) + st.extras.reduce((a, x) => a + x.percent, 0);
  const left = Math.max(0, Math.round((100 - used) * 100) / 100);
  const fresh: Holder = { kind: "newCompany", name, jurisdiction: "" };
  if (!st.holder) return { holder: fresh, percent: 100, extras: st.extras };
  const h = st.holder;
  if (h.kind === "newCompany") return st; // 一次只新建一家法人股东
  const moved: ExtraHolder = h.kind === "existing" ? { ref: h.ref, name: nameOf(h.ref), percent: st.percent } : { name: h.name, percent: st.percent };
  return { holder: fresh, percent: left, extras: [moved, ...st.extras] };
}

export function pendingCompanyPeopleInputs(shareholder: string, director: string) {
  return { shareholder: !!shareholder.trim(), director: !!director.trim() };
}

/** rc.8（P1-1）：关系起始日。未知 = 不写日期；自成立起 = 用成立日；指定 = 用户填的日期。 */
type StartMode = "unknown" | "incorporation" | "date";
/** rc.8（P2-1）：新建公司草稿。已填内容时 Esc / ✕ / 取消 关闭会存下，下次打开恢复；建立公司或点“清空”时删除。存在本机。 */
type NewCompanyDraft = { name: string; jur: string; form: string; brand?: string; holder: Holder; extras: { ref?: NodeRef; name: string; percent: number }[]; percent: string;
  dirs: string[]; roles: Record<string, string[]>; inc?: D.Day; reg: string; partyChoice: string | null; dirStart: StartMode; dirDate?: D.Day; holdStart: StartMode; holdDate?: D.Day; savedAt: string };
const DRAFT_KEY = "newCompanyDraft";
const readDraft = (): NewCompanyDraft | null => { try { const v = JSON.parse(platform().prefGet(DRAFT_KEY) ?? "null"); return v && typeof v === "object" ? v : null; } catch { return null; } };
const writeDraft = (d: NewCompanyDraft | null) => { try { platform().prefSet(DRAFT_KEY, d ? JSON.stringify(d) : ""); } catch { /* 草稿只是便利功能 */ } };

export function NewCompanySheet({ onClose, groupID, prefill, onCreated }: { onClose: () => void; groupID?: string;
  /** rc.8（P2-2）：按待整理里的一份文件新建公司——带入识别出的公司名 / 法域；建好后回调（归档这份文件），不读写草稿 */
  prefill?: { name?: string; jurisdiction?: string }; onCreated?: (companyID: string) => void }) {
  const { store, router } = useApp();
  const jurs = store.data.library.jurisdictions;
  const [restored, setRestored] = useState<NewCompanyDraft | null>(() => (prefill ? null : readDraft()));
  const d0 = restored;
  const [name, setName] = useState(d0?.name ?? prefill?.name ?? "");
  // 4.4：法域没有默认值，必须明确选；名称后缀只给建议。
  const [jur, setJur] = useState(d0?.jur ?? prefill?.jurisdiction ?? "");
  const [form, setForm] = useState(d0?.form ?? "");
  const [initialGroup] = useState(() => groupID ?? (store.data.groups.length === 1 ? store.data.groups[0].id : undefined));
  const [brand, setBrand] = useState<string | undefined>(d0 ? d0.brand : initialGroup);
  const [holder, setHolder] = useState<Holder>(d0?.holder ?? null);
  const [extras, setExtras] = useState<{ ref?: NodeRef; name: string; percent: number }[]>(d0?.extras ?? []);
  const [percent, setPercent] = useState(d0?.percent ?? "100");
  const [q, setQ] = useState("");
  const [dirs, setDirs] = useState<string[]>(d0?.dirs ?? []);
  const [roles, setRoles] = useState<Record<string, string[]>>(d0?.roles ?? {});
  const [addingJ, setAddingJ] = useState(false);
  const [dq, setDq] = useState("");
  const [inc, setInc] = useState<D.Day | undefined>(d0?.inc);
  const incorporationInput = useRef<HTMLInputElement>(null);
  const [reg, setReg] = useState(d0?.reg ?? "");
  const [dirStart, setDirStart] = useState<StartMode>(d0?.dirStart ?? "unknown");
  const [dirDate, setDirDate] = useState<D.Day | undefined>(d0?.dirDate);
  const [holdStart, setHoldStart] = useState<StartMode>(d0?.holdStart ?? "unknown");
  const [holdDate, setHoldDate] = useState<D.Day | undefined>(d0?.holdDate);
  const suggestedParty = useMemo(() => {
    const count = new Map<string, number>();
    for (const c of store.data.companies) if (c.jurisdiction === jur && c.defaultPartyID) count.set(c.defaultPartyID, (count.get(c.defaultPartyID) ?? 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  }, [jur, store.data.companies]);
  const [partyChoice, setPartyChoice] = useState<string | null>(d0?.partyChoice ?? null);
  const partyID = partyChoice ?? suggestedParty ?? "";
  const [tried, setTried] = useState(false);
  const [createdID, setCreatedID] = useState<string>();
  const qRef = useRef<HTMLInputElement>(null);
  const directorRef = useRef<HTMLInputElement>(null);

  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmSearch, setConfirmSearch] = useState(false);
  const openSearch = () => router.open({ kind: "quickSearch" });
  const requestSearch = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || !cmdKey(event) || event.key.toLowerCase() !== "k") return;
    event.preventDefault();
    if (dirty) {
      setConfirmSearch(true);
    } else {
      openSearch();
    }
  };
  const dirty = !!(name || jur || form || reg || inc || holder || q || dq || dirs.length || percent !== "100" || brand !== initialGroup || partyChoice !== null || dirStart !== "unknown" || holdStart !== "unknown");
  const closeKeepingDraft = () => {
    if (!createdID && !prefill) writeDraft(dirty ? { name, jur, form, brand, holder, extras, percent, dirs, roles, inc, reg, partyChoice, dirStart, dirDate, holdStart, holdDate, savedAt: new Date().toISOString() } : null);
    onClose();
  };
  const clearDraft = () => {
    writeDraft(null); setRestored(null);
    setName(""); setJur(""); setForm(""); setBrand(initialGroup); setHolder(null); setExtras([]); setPercent("100"); setQ(""); setDirs([]); setRoles({}); setDq(""); setInc(undefined); setReg(""); setPartyChoice(null);
    setDirStart("unknown"); setDirDate(undefined); setHoldStart("unknown"); setHoldDate(undefined); setTried(false);
  };
  const startFrom = (m: StartMode, date: D.Day | undefined, incDay: D.Day | undefined) => (m === "incorporation" ? incDay : m === "date" ? date : undefined);
  const entityForms = store.jurisdiction(jur)?.entityForms ?? [];
  const entityForm = form || entityForms[0] || "";
  const changeJurisdiction = (code: string) => {
    setJur(code);
    setForm("");
  };
  const pendingPeople2 = [...(holder?.kind === "newPerson" ? [holder.name.trim()] : []), ...extras.filter((x) => !x.ref).map((x) => x.name.trim())].filter(Boolean);
  const holderName = holder?.kind === "existing" ? store.nameOf(holder.ref) : holder ? holder.name : "";

  const dues = useMemo(() => {
    if (!jur) return [];
    const draft = { ...store.newCompanyDraft("", jur), entityForm, incorporationDate: inc };
    return store.data.library.rules.filter((r) => ruleApplies(r, draft) && r.schedule.kind !== "event" && r.schedule.kind !== "documentExpiry")
      .map((r) => ({ r, day: dueDates(effectiveRule(r, draft), draft, [], store.today, D.addDays(store.today, 400))[0] }))
      .filter((x) => x.day).sort((a, b) => (a.day! < b.day! ? -1 : 1));
  }, [jur, inc, entityForm, store, store.today, store.data.library.rules]);

  const nameError = tried && !name.trim() ? "填写注册名" : null;
  const jurError = tried && !jur ? "选择法域" : null;
  const holderJurError = tried && holder?.kind === "newCompany" && !holder.jurisdiction ? "选择股东公司的法域" : null;
  const suggest = store.suggestJurisdiction(name);
  const hSuggest = holder?.kind === "newCompany" ? store.suggestJurisdiction(holder.name) : null;
  const totalNow = Math.round(((Number(percent) || 0) + extras.reduce((a, x) => a + x.percent, 0)) * 100) / 100;
  const leftNow = Math.round((100 - totalNow) * 100) / 100;
  const pct = Number(percent);
  const percentError = tried && holder && !(pct > 0 && pct <= 100);
  const pendingPeople = pendingCompanyPeopleInputs(q, dq);
  const pendingShareholder = !holder && pendingPeople.shareholder;
  const shareholderInputError = tried && pendingShareholder;
  const directorInputError = tried && pendingPeople.director;
  const existingHolder = holder?.kind === "existing" ? holder.ref : null;
  const groups = store.data.groups.filter((g) => {
    if (g.id === brand) return true;
    if (!existingHolder || (inc && inc > store.today)) return false;
    return g.tops.some((top) => sameRef(top, existingHolder)) ||
      (existingHolder.kind === "company" && store.rowsOf(g).some((row) => row.companyID === existingHolder.id && !row.unconnected));
  });
  const roleNames = useMemo(() => { const base = ["董事", "总裁", "公司秘书", "财务主管", "授权代表"]; const fromJ = jur ? [...rolesFor(jur, entityForm, "manager"), ...rolesFor(jur, entityForm, "representative")].map((r) => r.name) : []; return [...new Set([...fromJ, ...base])].slice(0, 8); }, [jur, entityForm]);
  const submit = () => {
    setTried(true);
    if (!name.trim() || !jur) return;
    // ⌘/Ctrl+Enter may submit before the focused date field has blurred.
    const enteredDate = (incorporationInput.current?.value ?? inc ?? "").trim();
    const incorporationDate = D.parseDay(enteredDate) ?? undefined;
    if (enteredDate && !incorporationDate) {
      incorporationInput.current?.focus();
      return;
    }
    if (holder?.kind === "newCompany" && !holder.jurisdiction) return;
    if (holder && (!(pct > 0 && pct <= 100) || totalNow > 100.005)) return;
    if (pendingShareholder || pendingPeople.director) {
      requestAnimationFrame(() => {
        const input = pendingShareholder ? qRef.current : directorRef.current;
        input?.scrollIntoView({ block: "center" });
        input?.focus({ preventScroll: true });
      });
      return;
    }
    const c = store.createCompanyFull({ name, jurisdiction: jur, entityForm, groupID: brand, partyID: partyID || undefined, percent: pct || 100, holder, extraHolders: extras.map((x) => ({ ref: x.ref, newPersonName: x.ref ? undefined : x.name, percent: x.percent })), directors: dirs, roles, incorporationDate, registrationNumber: reg.trim(),
      directorsFrom: startFrom(dirStart, dirDate, incorporationDate), holdersFrom: startFrom(holdStart, holdDate, incorporationDate) });
    if (!prefill) writeDraft(null);
    onCreated?.(c.id);
    // 5.6：建好后进入这家公司；同一个窗口滑到第二步上传常备文件。
    router.openCompany(c.id);
    if (onboardItems(store, c).length) setCreatedID(c.id); else onClose();
    const hasFilings = store.openObligations.some((o) => o.company.id === c.id);
    store.showToast(`已建立 ${c.name}${hasFilings ? "，申报日期已排好" : ""}。`, () => store.undo());
  };

  const created = createdID ? store.data.companies.find((x) => x.id === createdID) : undefined;
  const wizardSteps = ["公司信息", "常备文件"];
  const showSteps = !!created || (!!jur && store.templateItems(jur).length > 0);
  if (created) return (
    <Modal onClose={closeKeepingDraft}>
      <SheetScaffold className="company-create-sheet" onCloseButton={closeKeepingDraft} title="新建公司" subtitle={created.name} width={880} height={820} fixedHeight
        headerTrailing={<StepBar steps={wizardSteps} current={1} />}
        leading={<OnboardProgress c={created} />}
        trailing={<>{!store.data.documents.some((d) => d.owner.kind === "company" && d.owner.id === created.id) &&
            <Button onClick={() => { store.undo(); setCreatedID(undefined); }} title="撤销这次建立，回到上一步修改；填写的内容都保留">上一步</Button>}
          <Button kind="primary" onClick={onClose}>{onboardDone(store, created) ? "完成" : "稍后继续"}</Button></>}>
        <div className="wiz-step"><OnboardUploadBody c={created} /></div>
      </SheetScaffold>
    </Modal>
  );
  return (
    <Modal onClose={closeKeepingDraft}>
      <SheetScaffold className="company-create-sheet" onCloseButton={closeKeepingDraft} title="新建公司" subtitle="填写注册名并选择法域，其余资料可稍后补全。"
        width={880} height={820} fixedHeight onSubmit={submit} onKeyDown={requestSearch} headerTrailing={showSteps ? <StepBar steps={wizardSteps} current={0} /> : undefined}
        leading={jur ? <span className="t-meta muted" title={dues.map(({ r, day }) => `${r.name}　${day ? D.long(day) : ""}`).join("\n")}>建好后会带出 {store.templateItems(jur).length} 份常备文件、{dues.length} 项申报</span> : undefined}
        trailing={<><Button onClick={closeKeepingDraft}>取消</Button><Button kind="primary" onClick={submit}>{showSteps ? "建立公司，下一步" : "建立公司"}</Button></>}>
        {restored && <div className="row gap10 nc-draft-note" role="status"><span className="grow">已恢复上次未填完的内容（{new Date(restored.savedAt).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}）</span>
          <Button size="small" kind="quiet" onClick={clearDraft}>清空</Button></div>}
        <div className="company-create-layout">
          <section className="company-create-section company-registration" aria-label="公司登记">
            <h2 className="t-section">公司登记</h2>
            <label className="v4-field">注册名 · 必填
              <input className="field" autoFocus aria-label="注册名" value={name} onChange={(e) => setName(e.target.value)}
                placeholder="填写公司注册名" aria-invalid={!!nameError} />
              {nameError && <span className="danger-text t-meta" role="alert">{nameError}</span>}
            </label>
            <div className="company-field-pair">
              <div className="v4-field">法域 · 必选
                <SelectField minWidth={0} ariaLabel="法域" indicator="chevron.down" placeholder="选择法域"
                  value={jur} onChange={changeJurisdiction} options={jurs.map((j) => [j.code, `${j.code} ${j.name}`])} />
                <span><Button size="small" kind="quiet" icon="plus" onClick={() => setAddingJ(true)}>新建法域</Button></span>
                {!jur && suggest && <span className="t-meta muted">建议 <button className="link" onClick={() => changeJurisdiction(suggest.code)}>{store.jurisdictionName(suggest.code)}</button>（{suggest.why}）</span>}
                {jurError && <span className="danger-text t-meta" role="alert">{jurError}</span>}
              </div>
              <div className="v4-field">实体类型
                <SelectField minWidth={0} ariaLabel="实体类型" indicator="chevron.down" disabled={!entityForms.length}
                  placeholder={jur ? "可稍后补" : "请先选择法域"} value={entityForm} onChange={setForm}
                  options={entityForms.map((f) => [f, f])} />
              </div>
            </div>
            <div className="company-field-pair">
              <div className="v4-field">成立日期<DateField minWidth={0} value={inc} onChange={setInc} inputRef={incorporationInput} ariaLabel="成立日期" /></div>
              <label className="v4-field">注册编号<input className="field" value={reg} onChange={(e) => setReg(e.target.value)} placeholder="可稍后补" /></label>
            </div>
          </section>
          <section className="company-create-section company-people" aria-label="归属与人员">
            <h2 className="t-section">归属与人员</h2>
            <div className="company-field-pair">
              <div className="v4-field">品牌
                <SelectField minWidth={0} ariaLabel="品牌" indicator="chevron.down" value={brand ?? ""} onChange={(id) => setBrand(id || undefined)}
                  options={[["", "自动归组"], ...store.data.groups.map((g): [string, string] => [g.id, g.name])]} />
                {!brand && <span className="t-meta muted">有股东时按股东归属</span>}
              </div>
              <div className="v4-field">默认中介
                <SelectField minWidth={0} ariaLabel="默认中介" indicator="chevron.down" value={partyID} onChange={setPartyChoice}
                  options={[["", "暂不指定"], ...store.data.parties.map((p): [string, string] => [p.id, p.name])]} />
                {suggestedParty && partyID === suggestedParty && <span className="t-meta muted">根据同法域公司推荐</span>}
              </div>
            </div>
            <div className="v4-field">股东
              <div className="nc-holder-search"><EntityCombo inputRef={qRef} value={q} onChange={setQ} kinds={["person", "company"]} ariaLabel="股东" placeholder={holder ? (leftNow > 0 ? `添加股东（剩余 ${leftNow}%）` : "添加股东") : "选择或新建个人、公司"} invalid={!!shareholderInputError}
                    onPick={(r) => { if (!holder) setHolder({ kind: "existing", ref: r }); else setExtras((l) => [...l, { ref: r, name: store.nameOf(r), percent: Math.max(0, leftNow) }]); setQ(""); }}
                    extra={(t) => [
                      ...(holder?.kind === "newCompany" ? [] : [{ key: "nc", label: `新建公司“${t}”`, sub: "要选法域", lead: <span className="v4-code dark">+</span>, run: () => {
                        // beta.10：已有股东时追加，不替换。原股东连同比例移到下方，新公司占剩余比例。
                        const next = addNewCompanyHolder({ holder, percent: Number(percent) || 0, extras }, t, store.nameOf.bind(store));
                        setHolder(next.holder); setPercent(String(next.percent)); setExtras(next.extras); setQ(""); } }]),
                      { key: "np", label: `新建个人“${t}”`, lead: <span className="v4-code dark u-border-radius-50pct">+</span>, run: () => { if (!holder) setHolder({ kind: "newPerson", name: t }); else setExtras((l) => [...l, { name: t, percent: Math.max(0, leftNow) }]); setQ(""); } },
                    ]} /></div>
              {holder && <div className="nc-people">
                <div className="nc-person-row nc-pop">
                  <span className="v4-code">{badgeText(holder.kind === "existing" && holder.ref.kind === "company" ? store.company(holder.ref.id)?.jurisdiction : holder.kind === "newCompany" ? (holder.jurisdiction || "?") : [...holderName][0])}</span>
                  <span className="grow ellipsis u-font-weight-fw-strong">{holderName}{holder.kind !== "existing" ? "（新建）" : ""}</span>
                  <PercentField invalid={!!percentError} value={parseFloat(percent) || 0} onChange={(n) => setPercent(String(n))} />
                  <button type="button" className="icon-btn-quiet" aria-label="移除股东" onClick={() => { if (extras.length) { const [f, ...rest] = extras; setHolder(f.ref ? { kind: "existing", ref: f.ref } : { kind: "newPerson", name: f.name }); setPercent(String(f.percent)); setExtras(rest); } else { setHolder(null); setQ(""); } }}><Icon name="xmark" size={11} /></button>
                </div>
                {extras.map((x, i) => (
                  <div key={i} className="nc-person-row nc-pop">
                    <span className="v4-code">{x.ref?.kind === "company" ? badgeText(store.company(x.ref.id)?.jurisdiction) : [...x.name][0]}</span>
                    <span className="grow ellipsis u-font-weight-fw-strong">{x.name}{x.ref ? "" : "（新建）"}{!x.percent && <span className="t-meta amber-text u-font-weight-fw-regular">　0% 不会记为股东</span>}</span>
                    <PercentField value={x.percent} onChange={(n) => setExtras((l) => l.map((y, k) => k === i ? { ...y, percent: n } : y))} />
                    <button type="button" className="icon-btn-quiet" aria-label="移除股东" onClick={() => setExtras((l) => l.filter((_, k) => k !== i))}><Icon name="xmark" size={11} /></button>
                  </div>))}
              </div>}
              {holder && <span className={`t-meta nc-total ${totalNow > 100.005 ? "danger-text" : leftNow > 0 ? "muted" : "muted"}`} key={totalNow}>合计 {totalNow}%{totalNow > 100.005 ? "，超过 100%，请调整" : leftNow > 0 ? `，还剩 ${leftNow}% 未分配` : ""}</span>}
              {!holder && <span className="t-meta muted">可留空，建档后标为“股东待补”。</span>}
              {holder && <StartDateRow label="持股起始日" mode={holdStart} onMode={setHoldStart} date={holdDate} onDate={setHoldDate} inc={inc} />}
              {shareholderInputError && <span className="t-meta danger-text" role="alert">请从候选中选择股东，选择“新建”，或清空后留空。</span>}
              {percentError && <span className="t-meta danger-text" role="alert">持股比例须大于 0，且不能超过 100%。</span>}
              {holder?.kind === "newCompany" && (
                <div className="newco">
                  <div className="newco-grid">
                    <div className="col gap6"><span className="entry-mini">股东公司的法域 · 必选</span>
                      <div className={holder.jurisdiction ? "" : "req-wrap"}><SelectField<string> minWidth={0} placeholder="选择法域" value={holder.jurisdiction}
                        onChange={(v) => setHolder({ ...holder, jurisdiction: v, entityForm: undefined })} options={jurs.map((j) => [j.code, `${j.code} ${j.name}`] as [string, string])} /></div>
                      {!holder.jurisdiction && hSuggest && <span className="row gap6 t-meta muted">建议：<button className="v4-chip btnlike" onClick={() => setHolder({ ...holder, jurisdiction: hSuggest.code })}>{store.jurisdictionName(hSuggest.code)}</button></span>}
                      {holderJurError && <span className="danger-text t-meta">{holderJurError}</span>}
                    </div>
                    <div className="col gap6"><span className="entry-mini">实体类型</span>
                      <SelectField<string> minWidth={0} placeholder={holder.jurisdiction ? "可以之后再填" : "先选法域"} disabled={!holder.jurisdiction} value={holder.entityForm ?? ""}
                        onChange={(v) => setHolder({ ...holder, entityForm: v })} options={(store.jurisdiction(holder.jurisdiction)?.entityForms ?? []).map((f) => [f, f] as [string, string])} />
                    </div>
                  </div>
                  <span className="t-meta muted">股东公司不分组、它自己的股东暂不填，会显示“股东待补”。</span>
                </div>
              )}
            </div>
            <div className="v4-field">董事
              <div className="v4-tags company-directors">
                <Icon name="magnifyingglass" size={15} className="muted" />
                {dirs.map((d, i) => <span key={d + i} className="v4-chip">{d}<button aria-label={`移除 ${d}`} onClick={() => setDirs(dirs.filter((_, j) => j !== i))}><Icon name="xmark" size={9} /></button></span>)}
                <EntityCombo bare inputRef={directorRef} value={dq} onChange={setDq} kinds={["person"]} ariaLabel="添加董事" placeholder={dirs.length ? "" : "选择或新建人员"} invalid={!!directorInputError}
                  exclude={dirs} onPick={(r) => { setDirs([...dirs, store.nameOf(r)]); setDq(""); }}
                  extra={(t) => dirs.includes(t) ? [] : [
                    ...pendingPeople2.filter((n) => n.includes(t) && !dirs.includes(n)).map((n) => ({ key: "pp" + n, label: n, sub: "刚新建的股东", lead: <span className="v4-code u-border-radius-50pct">{[...n][0]}</span>, run: () => { setDirs([...dirs, n]); setDq(""); } })),
                    ...(pendingPeople2.includes(t) ? [] : [{ key: "nd", label: `新建董事“${t}”`, lead: <span className="v4-code dark u-border-radius-50pct">+</span>, run: () => { setDirs([...dirs, t]); setDq(""); } }])]}
                  onBackspaceEmpty={() => dirs.length && setDirs(dirs.slice(0, -1))} />
              </div>
              {directorInputError && <span className="t-meta danger-text" role="alert">请从候选中选择董事，或选择“新建董事”。</span>}
              {dirs.length > 0 && <div className="nc-people">
                {dirs.map((d, i) => <RolePickRow key={d + i} name={d} options={roleNames} value={roles[d] ?? ["董事"]}
                  onChange={(next) => setRoles((m) => ({ ...m, [d]: next }))} onRemove={() => setDirs(dirs.filter((_, j) => j !== i))} />)}
              </div>}
              {dirs.length > 0 && <StartDateRow label="就任日" mode={dirStart} onMode={setDirStart} date={dirDate} onDate={setDirDate} inc={inc} />}
            </div>
          </section>
        </div>
      </SheetScaffold>
      {confirmSearch && <ConfirmSheet title="离开新建公司并搜索？" message="离开后，这次填写的公司资料会被丢弃。"
        cancelTitle="继续填写" confirmTitle="放弃草稿并搜索" destructive focusCancel
        onClose={() => setConfirmSearch(false)} onConfirm={openSearch} />}
      {addingJ && <JurisdictionForm onClose={() => setAddingJ(false)} onAdded={(code) => changeJurisdiction(code)} />}
    </Modal>
  );
}

// MARK: - 5.3.3 选人或公司的输入框：点进就列出已有的，打字过滤（忽略大小写和空格、匹配别名），最后一行是“新建”

function EntityCombo({ value, onChange, kinds, onPick, extra, placeholder, ariaLabel, inputRef, bare, invalid, exclude = [], onBackspaceEmpty }: {
  value: string; onChange: (v: string) => void; kinds: ("person" | "company")[]; onPick: (r: NodeRef) => void;
  extra: (text: string) => { key: string; label: string; sub?: string; lead?: React.ReactNode; run: () => void }[];
  placeholder: string; ariaLabel: string; inputRef?: React.RefObject<HTMLInputElement>; bare?: boolean; invalid?: boolean; exclude?: string[]; onBackspaceEmpty?: () => void;
}) {
  const { store } = useApp();
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const anchor = useRef<HTMLDivElement>(null);
  const norm = (x: string) => x.toLowerCase().replace(/\s+/g, "");
  const t = value.trim(), nq = norm(t);
  const people = kinds.includes("person") ? store.data.people.filter((p) => !exclude.includes(p.name) && (!nq || norm(p.name + p.aliases.join("")).includes(nq))).sort((a, b) => a.name.localeCompare(b.name, "zh")) : [];
  const companies = kinds.includes("company") ? store.data.companies.filter((c) => !nq || norm(c.name + c.aliases.join("") + c.jurisdiction).includes(nq)).sort((a, b) => a.name.localeCompare(b.name, "zh")) : [];
  const exact = [...people.map((p) => p.name), ...companies.map((c) => c.name)].some((n) => norm(n) === nq);
  const extras = t && !exact ? extra(t) : [];
  const rows: { key: string; run: () => void }[] = [
    ...people.map((p) => ({ key: "p" + p.id, run: () => onPick(ref("person", p.id)) })),
    ...companies.map((c) => ({ key: "c" + c.id, run: () => onPick(ref("company", c.id)) })),
    ...extras.map((x) => ({ key: x.key, run: x.run })),
  ];
  useEffect(() => setHi(0), [value]);
  const go = (i: number) => { rows[i]?.run(); setOpen(false); };
  let i = -1;
  const opt = (key: string, lead: React.ReactNode, label: string, sub?: string) => { i++; const n = i; return (
    <button key={key} type="button" role="option" aria-selected={n === hi} className={`sel-opt ${n === hi ? "hi" : ""}`} onMouseDown={(e) => e.preventDefault()} onMouseMove={() => setHi(n)} onClick={() => go(n)}>
      <span className="sel-lead">{lead}</span><span className="col grow u-min-width-0"><span className="ellipsis">{label}</span>{sub && <span className="t-meta muted ellipsis">{sub}</span>}</span>
    </button>); };
  return (
    <div className={bare ? "company-combo bare" : "company-combo"} ref={anchor}>
      {!bare && <Icon name="magnifyingglass" size={15} className="company-search-icon" />}
      <input ref={inputRef} className={bare ? undefined : "field"} value={value} placeholder={placeholder} aria-label={ariaLabel} aria-invalid={invalid || undefined} role="combobox" aria-expanded={open}
        style={bare ? { width: "100%" } : undefined}
        onFocus={() => setOpen(true)} onClick={() => setOpen(true)} onBlur={() => setOpen(false)} onChange={(e) => { onChange(e.target.value); setOpen(true); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") { e.preventDefault(); setOpen(true); setHi((h) => Math.min(rows.length - 1, h + 1)); }
          else if (e.key === "ArrowUp") { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if ((e.key === "Enter" || ((e.key === "," || e.key === "，") && bare)) && open && rows.length) { e.preventDefault(); go(Math.min(hi, rows.length - 1)); }
          else if (e.key === "Escape") setOpen(false);
          else if (e.key === "Backspace" && !value) onBackspaceEmpty?.();
        }} />
      <Popover anchor={anchor} open={open && rows.length > 0} onClose={() => setOpen(false)} style={{ width: anchor.current?.offsetWidth }}>
        <div className="col sel-list u-max-height-248px" role="listbox">
          {people.length > 0 && <span className="sel-group">人员<span className="num"> {people.length}</span></span>}
          {people.map((p) => opt("p" + p.id, <Avatar name={p.name} size={22} />, p.name, store.personHint(p.id)))}
          {companies.length > 0 && <span className="sel-group">公司<span className="num"> {companies.length}</span></span>}
          {companies.map((c) => opt("c" + c.id, <JurisdictionBadge code={c.jurisdiction} size={22} tint={companyTint(store, c.id)} />, c.name, store.jurisdictionName(c.jurisdiction)))}
          {extras.length > 0 && <span className="sel-group">新建</span>}
          {extras.map((x) => opt(x.key, x.lead, x.label, x.sub))}
        </div>
      </Popover>
    </div>
  );
}

/** 5.6 beta.4（18A）：每人一行，右侧是职务多选下拉。 */
function RolePickRow({ name, options, value, onChange, onRemove }: { name: string; options: string[]; value: string[]; onChange: (v: string[]) => void; onRemove: () => void }) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  return (
    <div className="nc-person-row">
      <Avatar name={name} size={28} />
      <span className="grow ellipsis u-font-weight-fw-strong">{name}</span>
      <button ref={ref} type="button" className="nc-role-select" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <span className="ellipsis">{value.join("、")}</span><Icon name="chevron.down" size={11} />
      </button>
      <Popover anchor={ref as any} open={open} onClose={() => setOpen(false)} align="end" minWidth={220} ariaLabel={`${name} 的职务`}>
        {options.map((r) => { const on = value.includes(r); return <PopoverRow key={r} title={r} checked={on}
          onClick={() => { const next = on ? value.filter((x) => x !== r) : [...value, r]; if (next.length) onChange(next); }} />; })}
      </Popover>
      <button type="button" className="icon-btn-quiet" aria-label={`移除 ${name}`} onClick={onRemove}><Icon name="xmark" size={11} /></button>
    </div>
  );
}


/** rc.8（P1-1）：关系起始日。默认“未知”；“自公司成立起”需要先填成立日期。 */
function StartDateRow({ label, mode, onMode, date, onDate, inc }: { label: string; mode: StartMode; onMode: (m: StartMode) => void; date?: D.Day; onDate: (d?: D.Day) => void; inc?: D.Day }) {
  const eff = mode === "incorporation" && !inc ? "unknown" : mode;
  return <div className="col gap6 nc-start">
    <div className="row gap10 u-flex-wrap-wrap"><span className="entry-mini">{label}</span>
      <Segmented ariaLabel={label} radio value={eff} onChange={onMode} options={[["unknown", "未知"], ["incorporation", "自公司成立起"], ["date", "指定日期"]]} />
      {eff === "date" && <DateField value={date} onChange={onDate} ariaLabel={label} />}</div>
    <span className="t-meta muted">{eff === "unknown" ? (mode === "incorporation" ? "先填成立日期，才能选“自公司成立起”。" : "未知时公司页显示“—”，可稍后补；不会自动填成立日。") : eff === "incorporation" ? `按成立日 ${D.long(inc!)} 记录。` : ""}</span>
  </div>;
}


/** rc.8（P2-2）：从待整理“选公司”进来：按这份文件新建公司，建好后把文件归到这家公司并归档。 */
export function NewCompanyFromInbox({ inboxID, onClose }: { inboxID: string; onClose: () => void }) {
  const { store } = useApp();
  const item = store.data.inbox.find((x) => x.id === inboxID);
  const guess = item?.companyNameGuess?.trim();
  const jur = guess ? store.suggestJurisdiction(guess)?.code : undefined;
  return <NewCompanySheet onClose={onClose} prefill={{ name: guess, jurisdiction: jur }} onCreated={(cid) => {
    if (!item) return;
    updateInbox(store, [item.id], { owner: ref("company", cid) });
    void processInbox(store, [item.id]).then((r) => { if (r.archived.length) store.showToast(`已建立公司并归档“${item.fileName}”。`); });
  }} />;
}
