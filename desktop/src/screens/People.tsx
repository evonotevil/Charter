import { cmdKey } from "../ui/keys";
import * as D from "../domain/day";
// 人员与中介：人员页签（任职、持股、代持、个人文件；新建、编辑、合并、删除）和中介页签。

import { companyTint } from "../ui/uistyle";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { type Appointment, type Person, isActiveOn, newPerson, ref, sameRef } from "../domain/models";
import { indirectPortfolio, percentLabel } from "../domain/engine";
import { useApp } from "../state/hooks";
import { platform } from "../platform/platform";
import { Icon } from "../ui/Icon";
import { ActionMenu, item, divider, hasActiveModal, Avatar, Button, Card, CountBadge, EmptyStateView, FieldRow, FormGroup, JurisdictionBadge, ListField, Metrics, Modal, Pill, SelectField, SheetScaffold, TextField, PageHeader, Tabs } from "../ui/kit";
import { shortcutLabel } from "../ui/kit";
import { AgentsView } from "./Agents";
import { PersonFiles } from "./PersonFiles";
import { ChangeRowMenu } from "./Companies";
import "./people557.css";

export function PeopleView() {
  const { store, router } = useApp();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const list = useMemo(() => filterPeople(store.data.people, q), [store.data.people, q]);
  const firstRequest = useRef(router.newPersonRequest);
  const selected = list.find((p) => p.id === router.selectedPersonID);
  useEffect(() => {
    const nextID = selected?.id ?? list[0]?.id ?? null;
    if (router.selectedPersonID !== nextID) router.set("selectedPersonID", nextID);
  }, [list, router, router.selectedPersonID, selected?.id]);
  useEffect(() => { if (router.newPersonRequest !== firstRequest.current) { firstRequest.current = router.newPersonRequest; setCreating(true); } }, [router.newPersonRequest]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if (hasActiveModal()) return;
      if (cmdKey(e) && e.key.toLowerCase() === "f") { e.preventDefault(); search.current?.focus(); return; }
      if (router.sheet || (e.target as HTMLElement)?.closest("input, textarea")) return;
      if ((e.key !== "ArrowUp" && e.key !== "ArrowDown") || !list.length) return;
      e.preventDefault();
      const cur = list.findIndex((p) => p.id === router.selectedPersonID);
      const start = cur < 0 ? (e.key === "ArrowDown" ? -1 : list.length) : cur;
      router.set("selectedPersonID", list[Math.min(Math.max(start + (e.key === "ArrowDown" ? 1 : -1), 0), list.length - 1)].id);
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  });
  const agents = router.section === "agents" || router.section === "parties";
  return (
    <div className="page people-page-shell"><div className="page-inner people-page">
      <PageHeader title="人员与中介" subtitle="谁在哪家公司任职、持股多少；哪家中介负责什么。">
        {!agents && <Button kind="primary" icon="plus" title={`新建人员（${shortcutLabel("N")}）`} onClick={() => setCreating(true)}>新建人员</Button>}
      </PageHeader>
      <Tabs<"p" | "a"> value={agents ? "a" : "p"} onChange={(v) => router.go(v === "a" ? "agents" : "people")}
        tabs={[["p", "人员", store.data.people.length], ["a", "中介", store.data.parties.length]]} />
      {agents ? <AgentsView /> : (
        <div className="people-split">
          <Card flush className="people-list-card">
            <div className="people-list-head">
              <label className="search" title={`搜索人员（${shortcutLabel("F")}）`}><Icon name="magnifyingglass" size={14} />
                <input ref={search} className="field" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索姓名或别名" title={`搜索（${shortcutLabel("F")}）`} /></label>
            </div>
            <div className="col scroll people-list-scroll">
              {list.map((p) => <PersonRow key={p.id} p={p} />)}
              {!list.length && <span className="muted u-padding-16px u-text-align-center">{q ? `没有找到“${query}”` : "还没有人员"}</span>}
            </div>
          </Card>
          <div className="col people-detail-scroll">
            {selected ? <PersonDetail key={selected.id} person={selected} /> : (
              <Card><EmptyStateView symbol="person.crop.rectangle.stack" title="选择人员" message="查看此人的任职、持股、代持情况和个人文件。" /></Card>
            )}
          </div>
        </div>
      )}
      {creating && <NewPersonSheet onClose={() => setCreating(false)} onCreate={(p) => { setQuery(""); router.set("selectedPersonID", p.id); }} />}
    </div></div>
  );
}

export function filterPeople(people: Person[], query: string) {
  const q = query.trim().toLowerCase();
  return people.filter((p) => !q || [p.name, ...p.aliases].join(" ").toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

function PersonRow({ p }: { p: Person }) {
  const { store, router } = useApp();
  const on = router.selectedPersonID === p.id;
  const r = ref("person", p.id);
  const roles = new Set(store.data.appointments.filter((a) => a.personID === p.id && isActiveOn(a, store.today)).map((a) => a.companyID)).size;
  const held = store.data.holdings.filter((h) => sameRef(h.holder, r) && isActiveOn(h, store.today));
  const caption = [roles ? `任职 ${roles} 家` : null, held.length ? `持股 ${held.length} 家` : null, held.some((h) => h.isNominee) ? "名义股东" : null].filter(Boolean).join("，");
  const anchor = store.anchorCompanyName(p.id);
  return (
    <button className={`v4-item ${on ? "on" : ""} u-flex-none`} onClick={() => router.set("selectedPersonID", p.id)} aria-current={on || undefined}>
      <Avatar name={p.name} size={34} dashed={held.some((h) => h.isNominee)} />
      <span className="col grow u-gap-1px u-min-width-0">
        <span className="t-row ellipsis">{p.name}</span>
        <span className="ellipsis t-meta muted">{anchor ? `${caption ? caption + "，" : ""}${anchor}` : "未关联"}</span>
      </span>
    </button>
  );
}

function NewPersonSheet({ onClose, onCreate }: { onClose: () => void; onCreate: (p: Person) => void }) {
  const { store } = useApp();
  const [name, setName] = useState("");
  const [attempted, setAttempted] = useState(false);
  const t = name.trim();
  const dupes = store.possibleDuplicates(t);
  const create = () => {
    setAttempted(true);
    if (!t) return;
    const p = store.createPerson(t);
    onCreate(p);
    store.showToast(`已新建人员 ${p.name}`);
    onClose();
  };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="新建人员" subtitle="先填姓名，任职和持股在公司档案里添加。" width={460} onSubmit={create}
        leading={dupes[0] && <Button onClick={() => { onCreate(dupes[0]); onClose(); }}>使用 {dupes[0].name}</Button>}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" onClick={create}>{dupes.length ? "仍然新建" : "新建"}</Button></>}>
        <FormGroup>
          <FieldRow label="姓名" error={attempted && !t ? "请填写姓名" : null}
            hint={dupes.length ? `已有名字或别名一致的人员：${dupes.map((p) => store.personLabel(p)).join("；")}。如果是同一人，请直接使用；不同的人再新建。` : undefined}>
            <TextField value={name} onChange={setName} placeholder="例如：张三" autoFocus invalid={attempted && !t} />
          </FieldRow>
        </FormGroup>
      </SheetScaffold>
    </Modal>
  );
}

const titlesOf = (roles: Appointment[]) => [...new Set(roles.map((r) => r.title))].join("、");
const period = (from?: string, to?: string) => (from && to ? `${D.list(from)} 至 ${D.list(to)}` : from ? `${D.list(from)} 起` : to ? `至 ${D.list(to)}` : undefined);
const missingSentence = (names: string[]) => (names.length === 1 ? `没有${names[0]}。` : `没有${names.slice(0, -1).join("、")}和${names[names.length - 1]}。`);

function PersonDetail({ person }: { person: Person }) {
  const { store, router } = useApp();
  const [editing, setEditing] = useState(false);
  const [merging, setMerging] = useState(false);
  const r = ref("person", person.id);
  const today = store.today;
  const current = store.data.appointments.filter((a) => a.personID === person.id && isActiveOn(a, today));
  const past = store.data.appointments.filter((a) => a.personID === person.id && !isActiveOn(a, today)).sort((a, b) => ((b.to ?? b.from ?? today) > (a.to ?? a.from ?? today) ? 1 : -1));
  const direct = store.data.holdings.filter((h) => sameRef(h.holder, r) && isActiveOn(h, today));
  const heldForMe = store.data.holdings.filter((h) => h.isNominee && sameRef(h.beneficialOwner, r) && isActiveOn(h, today));
  const owned = indirectPortfolio(r, store.data.companies, store.data.holdings, today); // rc.8（P1-4）：只列经其他公司持有的部分
  const byCompany = new Map<string, Appointment[]>();
  for (const a of current) byCompany.set(a.companyID, [...(byCompany.get(a.companyID) ?? []), a]);
  const companyIDs = [...byCompany.keys()].sort((a, b) => store.nameOf(ref("company", a)).localeCompare(store.nameOf(ref("company", b)), "zh"));
  const blockers = store.deletionBlockers(person.id);
  const missing = [companyIDs.length ? null : "现任职务", direct.length ? null : "直接持股", owned.length ? null : "穿透后持股", heldForMe.length ? null : "由他人代持记录", past.length ? null : "曾任职务"].filter(Boolean) as string[];
  const nominee = direct.some((h) => h.isNominee);
  // beta.19 StickyHeader · Person：资料卡滚出右栏后，顶部浮起一张紧凑卡（头像 + 姓名 + 编辑），与公司页吸顶同一套样式
  const headSentinel = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = headSentinel.current; if (!el) return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < (e.rootBounds?.top ?? 0) + 1), { threshold: 0 });
    io.observe(el); return () => io.disconnect();
  }, [person.id]);
  const stickyHost = useRef<HTMLDivElement>(null);
  useEffect(() => { const el = stickyHost.current; if (!el) return; if (stuck) el.removeAttribute("inert"); else el.setAttribute("inert", ""); }, [stuck]);
  const twins = [person.name, ...person.aliases].flatMap((n) => store.possibleDuplicates(n, person.id)).filter((p, i, a) => a.findIndex((x) => x.id === p.id) === i);
  const section = (title: string, count: number, children: ReactNode) => (
    <Card title={<span className="row gap8"><h2 className="t-card">{title}</h2><CountBadge count={count} tone="neutral" /></span>}><div className="col">{children}</div></Card>
  );
  const line = (id: string, trailing: string, detail?: string, warn = false, numeric = false, extra?: ReactNode) => (
    <div key={id + trailing + (detail ?? "")} className="row gap12">
      <button className="row gap10 hover-band grow u-padding-8px u-margin-0-8px u-border-radius-r-row u-text-align-left u-min-width-0" onClick={() => { router.companyTab = 0; router.openCompany(id); }}>
        <JurisdictionBadge code={store.company(id)?.jurisdiction ?? "?"} size={30} tint={companyTint(store, id)} />
        <span className="col grow u-gap-1px u-min-width-0">
          <span className="ellipsis u-font-size-fs-body u-font-weight-fw-regular">{store.company(id)?.name ?? "未知公司"}</span>
          {detail && <span className="num u-font-size-fs-small" style={{ color: warn ? "var(--amber-text)" : "var(--muted)" }}>{detail}</span>}
        </span>
        {/* 5.3.6：比例列固定 64 右对齐；职务列固定宽度左对齐，过长省略 */}
        <span className={`${numeric ? "num" : "ellipsis"} u-font-size-fs-body u-font-weight-fw-strong u-flex-none`} title={numeric ? undefined : trailing} style={{ width: numeric ? 64 : "clamp(80px, 30%, 180px)", textAlign: numeric ? "right" : "left" }}>{trailing}</span>
      </button>
      {extra}
    </div>
  );
  return (
    <div className="col gap20 appear">
      <div className={`person-sticky-host ${stuck ? "is-stuck" : ""}`} ref={stickyHost} aria-hidden={!stuck || undefined}>
        <div className="person-sticky" role="region" aria-label={`${person.name}（固定页头）`}>
          <Avatar name={person.name} size={28} dashed={nominee} />
          <span className="t-sheet ellipsis grow">{person.name}</span>
          {nominee && <Pill text="名义股东" kind="warn" />}
          <Button size="small" onClick={() => setEditing(true)}>编辑</Button>
        </div>
      </div>
      <Card>
        <div className="col gap16">
          <div className="row gap16 wrap">
            <Avatar name={person.name} size={56} dashed={nominee} />
            <div className="col gap6 grow u-min-width-200px">
              <h2 className="t-headline selectable">{person.name}</h2>
              {(person.aliases.length > 0 || nominee) && <div className="row gap6 wrap">{person.aliases.map((a) => <Pill key={a} text={a} />)}{nominee && <Pill text="名义股东" kind="warn" />}</div>}
              {person.notes && <span className="t-body muted">{person.notes}</span>}
            </div>
            <div className="row gap8">
              <Button onClick={() => setEditing(true)}>编辑</Button>
              <ActionMenu icon="ellipsis" ariaLabel="更多" align="end" showsChevron={false} entries={[
                item("复制摘要", "doc.on.doc", () => { void platform().copyText(store.personSummary(person)); store.showToast("人员摘要已复制。"); }),
                item("合并到另一个人…", "person.2", () => setMerging(true)),
                divider,
                item("删除", "trash", () => {
                  if (blockers.length) { store.showToast(`不能删除：${blockers.join("，")}。先处理这些记录，或合并到另一个人。`); return; }
                  const next = store.data.people.find((p) => p.id !== person.id)?.id ?? null; store.deletePerson(person.id); router.set("selectedPersonID", next);
                }),
              ]} />
            </div>
          </div>
          {twins.length > 0 && <div className="row gap12 amber-text">
            <Icon name="person.2" /><span className="t-meta grow">可能与 {twins.map((p) => store.personLabel(p)).join("、")} 是同一人（名字或别名一致）。</span>
            <Button size="small" onClick={() => setMerging(true)}>合并到…</Button>
          </div>}
          {blockers.length > 0 && <span id="why-del" className="sr-only">不可删除：{blockers.join("，")}。先处理这些记录，或用“合并到…”并入另一个人。</span>}
        </div>
      </Card>
      <div ref={headSentinel} className="stick-sentinel person-head-sentinel" aria-hidden="true" />
        {companyIDs.length > 0 && section("现任职务", companyIDs.length, companyIDs.map((cid) => {
          const roles = byCompany.get(cid)!;
          const from = roles.map((x) => x.from).filter(Boolean).sort()[0];
          return line(cid, titlesOf(roles), from ? `自 ${D.list(from)}` : undefined, false, false, <ChangeRowMenu companyID={cid} appointmentID={roles[0].id} />);
        }))}
        {direct.length > 0 && section("直接持股", direct.length, direct.map((h) => line(h.companyID, percentLabel(h.percent),
          h.isNominee ? `名义股东，代${h.beneficialOwner ? store.nameOf(h.beneficialOwner) : "他人"}持有` : undefined, h.isNominee, true, <ChangeRowMenu companyID={h.companyID} holdingID={h.id} />)))}
        {owned.length > 0 && section("间接持有（经其他公司）", owned.length, owned.map((x) => line(x.company.id, percentLabel(x.indirect), [x.direct > 0.0001 ? `合计（含直接）${percentLabel(x.total)}` : "", x.viaNominee ? "含代持部分" : ""].filter(Boolean).join(" · ") || undefined, false, true)))}
        {heldForMe.length > 0 && section("由他人代持", heldForMe.length, heldForMe.map((h) => line(h.companyID, percentLabel(h.percent), `由 ${store.nameOf(h.holder)} 代为持有`, true, true)))}
      {/* beta.10：顺序＝现任职务 → 持股（直接、穿透、代持一组）→ 个人文件 → 曾任职务 */}
      <PersonFiles person={person} />
        {past.length > 0 && section("曾任职务", past.length, past.map((a) => line(a.companyID, a.title, period(a.from, a.to))))}
      {editing && <EditPersonSheet person={person} onClose={() => setEditing(false)} />}
      {merging && <MergePersonSheet person={person} onClose={() => setMerging(false)} />}
    </div>
  );
}

function EditPersonSheet({ person, onClose }: { person: Person; onClose: () => void }) {
  const { store } = useApp();
  const [d, setD] = useState<Person>({ ...person });
  const name = d.name.trim();
  const save = () => { if (!name) return; store.upsertPerson({ ...d, name }); store.showToast(`已保存 ${name}`); onClose(); };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title="编辑人员" subtitle="别名用于搜索，也能帮助区分同名的人。" width={520} onSubmit={save}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" disabled={!name} onClick={save}>保存</Button></>}>
        <FormGroup>
          <FieldRow label="姓名" error={!name ? "姓名不能为空" : null}><TextField value={d.name} onChange={(v) => setD({ ...d, name: v })} placeholder="姓名" invalid={!name} autoFocus /></FieldRow>
          <FieldRow label="别名" hint="多个别名用逗号分隔"><ListField values={d.aliases} onChange={(aliases) => setD({ ...d, aliases })} placeholder="例如：Zhang San" /></FieldRow>
          <FieldRow label="邮箱"><TextField value={d.email} onChange={(email) => setD({ ...d, email })} placeholder="可选" /></FieldRow>
          <FieldRow label="备注"><TextField multiline rows={2} value={d.notes} onChange={(notes) => setD({ ...d, notes })} placeholder="可选" /></FieldRow>
        </FormGroup>
      </SheetScaffold>
    </Modal>
  );
}

function MergePersonSheet({ person, onClose }: { person: Person; onClose: () => void }) {
  const { store, router } = useApp();
  const others = store.data.people.filter((p) => p.id !== person.id).sort((a, b) => a.name.localeCompare(b.name, "zh"));
  const [target, setTarget] = useState(() => [person.name, ...person.aliases].flatMap((n) => store.possibleDuplicates(n, person.id))[0]?.id ?? "");
  const label = store.person(target) ? `“${store.person(target)!.name}”` : "所选人员";
  const details = [...store.mergeEffects(person.id).map((x) => `${x}改到${label}名下`), `“${person.name}”记为${label}的别名`, `删除“${person.name}”这条重复记录`];
  const merge = () => { if (!target) return; onClose(); store.mergePerson(person.id, target); router.set("selectedPersonID", target); };
  return (
    <Modal onClose={onClose}>
      <SheetScaffold title={`把“${person.name}”合并到…`} subtitle="任职、持股、代持关系、文件和品牌顶层都会改到所选人员名下，然后删除这条重复记录。" width={540} onSubmit={merge}
        trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" disabled={!target} onClick={merge}>合并</Button></>}>
        <div className="col u-gap-18px">
          <FormGroup>
            <FieldRow label="合并到" hint={others.length ? "括号里是现任职务和持股，用来区分同名的人。" : "还没有其他人员可以合并。"}>
              <SelectField options={others.map((p) => [p.id, `${p.name}（${store.personHint(p.id)}）`] as [string, string])} value={target} onChange={setTarget} minWidth={260} />
            </FieldRow>
          </FormGroup>
          <div className="col gap8">
            <span className="t-meta muted u-font-weight-fw-strong u-padding-left-4px">合并后</span>
            <div className="col gap6 u-padding-12px u-border-radius-r-control u-background-band">
              {details.map((x) => <span key={x} className="row baseline gap8"><span className="u-width-4px u-height-4px u-border-radius-2px u-background-muted u-flex-none u-transform-translateY-2px" />{x}</span>)}
            </div>
          </div>
        </div>
      </SheetScaffold>
    </Modal>
  );
}

void newPerson;
