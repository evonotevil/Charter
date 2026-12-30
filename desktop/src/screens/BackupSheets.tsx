// beta.25：加密备份的导出窗口和输入密码窗口（Figma「备份加密」①②）
import { secretPlace } from "../ui/keys";
import { useEffect, useState } from "react";
import { useApp } from "../state/hooks";
import { platform } from "../platform/platform";
import { Icon } from "../ui/Icon";
import { Button, Checkbox, ConfirmSheet, Modal, Note, Segmented, SheetScaffold } from "../ui/kit";
import { SGroup, SRow } from "./Settings";
import { type AutoBackupFreq, type AutoBackupPrefs, canKeepPassword, readAutoPrefs, runAutoBackup, saveAutoPassword, writeAutoPrefs } from "../services/autoBackup";
import { BACKUP_EXT, BackupPasswordError, type BackupInfo, type OpenedBackup, exportBackup, readBackup, restoreBackup, diffBackup, type BackupDiff } from "../services/backup";

/** 0 弱 / 1 一般 / 2 强 */
export function passwordStrength(pw: string): 0 | 1 | 2 {
  if (pw.length < 8) return 0;
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^a-zA-Z\d]/].filter((r) => r.test(pw)).length + (/[^\x00-\x7f]/.test(pw) ? 1 : 0);
  return pw.length >= 12 && kinds >= 2 ? 2 : kinds >= 2 || pw.length >= 12 ? 1 : 0;
}

function PasswordField({ label, value, onChange, error, autoFocus, onEnter, children }: { label: string; value: string; onChange: (v: string) => void; error?: string; autoFocus?: boolean; onEnter?: () => void; children?: React.ReactNode }) {
  const [show, setShow] = useState(false);
  return <label className="col gap6 bk-field"><span className="t-label muted">{label}</span>
    <span className="bk-pw"><input className={`field ${error ? "invalid" : ""}`} type={show ? "text" : "password"} value={value} autoFocus={autoFocus} autoComplete="new-password" aria-label={label} aria-invalid={!!error}
      onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && onEnter) { e.preventDefault(); onEnter(); } }} />
      <button type="button" className="bk-eye" aria-label={show ? "隐藏密码" : "显示密码"} onClick={() => setShow(!show)}><Icon name={show ? "eye.slash" : "eye"} size={16} /></button></span>
    {children}
    {error && <span className="t-meta red-text" role="alert">{error}</span>}</label>;
}

export function ExportBackupSheet({ onClose }: { onClose: () => void }) {
  const { store } = useApp();
  const p = platform();
  const d = store.data;
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [ack, setAck] = useState(false);
  const [tried, setTried] = useState(false), [busy, setBusy] = useState(false), [askPlain, setAskPlain] = useState(false);
  const [done, setDone] = useState<{ path: string; info: BackupInfo; encrypted: boolean } | null>(null);
  const strength = passwordStrength(pw);
  const errPw = pw.length < 8 ? "至少 8 位" : undefined;
  const errPw2 = pw2 !== pw ? "两次输入的密码不一样" : undefined;
  const errAck = !ack ? "勾选后才能导出" : undefined;
  const run = async (encrypted: boolean) => {
    const ext = encrypted ? BACKUP_EXT : "zip";
    const name = `Charter 备份 · ${store.today} · ${d.companies.length} 家公司.${ext}`;
    const t = await p.saveDialog({ defaultName: name, extensions: [ext], title: "导出备份" });
    if (!t) return;
    setBusy(true);
    try { const info = await exportBackup(store, t, undefined, encrypted ? pw : undefined); setDone({ path: t, info, encrypted }); }
    catch (e) { store.setError(`导出备份失败：${e instanceof Error ? e.message : String(e)}。`); }
    finally { setBusy(false); }
  };
  const submit = () => { setTried(true); if (!errPw && !errPw2 && !errAck) void run(true); };
  const fileName = done?.path.split(/[\\/]/).pop();
  return <Modal onClose={busy ? () => {} : onClose}>
    <SheetScaffold className="bk-sheet" title="导出备份" width={560} onCloseButton={busy ? undefined : onClose}
      subtitle={`${d.companies.length} 家公司 · ${d.people.length} 位人员 · ${d.documents.length} 份文件`}
      leading={!done && !busy ? <Button kind="quiet" onClick={() => setAskPlain(true)}>不加密导出…</Button> : undefined}
      trailing={done ? <><Button onClick={() => void p.reveal(done.path)}>在{p.os === "windows" ? "资源管理器" : "访达"}中显示</Button><Button kind="primary" onClick={onClose}>完成</Button></>
        : <><Button onClick={onClose} disabled={busy}>取消</Button><Button kind="primary" icon="lock" disabled={busy} onClick={submit}>{busy ? "正在加密并打包…" : "导出加密备份"}</Button></>}>
      {done ? <div className="success-bar" role="status"><span className="success-bar-ic"><Icon name="checkmark" size={16} /></span>
          <div className="col gap2"><b className="success-bar-title">{done.encrypted ? "已导出加密备份！" : "已导出备份"}</b><span className="t-meta">{fileName}</span></div></div>
        : <div className="col gap16">
          <Note icon="lock.shield">备份会加密。没有密码，任何人（包括你自己）都打不开它。</Note>
          <PasswordField label="备份密码" value={pw} onChange={setPw} autoFocus onEnter={submit} error={tried ? errPw : undefined}>
            <span className={`bk-strength s${pw ? strength : -1}`} aria-live="polite"><i /><i /><i /><span className="t-meta muted">{pw ? `强度：${["弱", "一般", "强"][strength]}` : "至少 8 位，建议用一句好记的话"}</span></span>
          </PasswordField>
          <PasswordField label="再输一次" value={pw2} onChange={setPw2} onEnter={submit} error={tried ? errPw2 : undefined} />
          <div className="col gap6"><Checkbox checked={ack} onChange={setAck}>我已把密码记在安全的地方，忘记密码就无法恢复</Checkbox>
            {tried && errAck && <span className="t-meta red-text" role="alert">{errAck}</span>}</div>
        </div>}
    </SheetScaffold>
    {askPlain && <ConfirmSheet title="不加密导出？" message="备份里有护照、身份证等扫描件。不加密的备份谁拿到都能直接打开，发错人或丢了 U 盘就会泄露。"
      confirmTitle="仍然不加密" onClose={() => setAskPlain(false)} onConfirm={() => { setAskPlain(false); void run(false); }} />}
  </Modal>;
}

/** 选中加密备份后输入密码；解锁成功交给 onOpened。 */
export function UnlockBackupSheet({ path, onClose, onOpened }: { path: string; onClose: () => void; onOpened: (o: OpenedBackup) => void }) {
  const { store } = useApp();
  const [pw, setPw] = useState(""), [err, setErr] = useState<string>(), [busy, setBusy] = useState(false);
  const go = async () => {
    if (!pw) { setErr("请输入备份密码"); return; }
    setBusy(true); setErr(undefined);
    try { onOpened(await readBackup(path, pw)); }
    catch (e) { if (e instanceof BackupPasswordError) setErr(e.message); else { onClose(); store.setError(e instanceof Error ? e.message : String(e)); } }
    finally { setBusy(false); }
  };
  return <Modal onClose={onClose}>
    <SheetScaffold className="bk-sheet" title="打开备份" subtitle={path.split(/[\\/]/).pop()} width={480} onCloseButton={onClose}
      trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" icon="lock" disabled={busy} onClick={() => void go()}>{busy ? "正在解锁…" : "解锁"}</Button></>}>
      <div className="col gap10">
        <PasswordField label="备份密码" value={pw} onChange={(v) => { setPw(v); setErr(undefined); }} autoFocus onEnter={() => void go()} error={err} />
        <span className="t-meta muted">忘了密码？加密备份无法找回，可以改用其他备份。</span>
      </div>
    </SheetScaffold>
  </Modal>;
}

/** beta.31（Figma「备份加密」②）：恢复前先看差异；归档文件有损坏时列出来，只恢复完好的部分 */
export function RestorePreviewSheet({ opened, fileName, onClose }: { opened: OpenedBackup; fileName: string; onClose: () => void }) {
  const { store } = useApp();
  const [diff, setDiff] = useState<BackupDiff | null>(null);
  useEffect(() => { let live = true; void diffBackup(store, opened).then((d) => { if (live) setDiff(d); }); return () => { live = false; }; }, [store, opened]);
  const i = opened.info, when = new Date(i.exportedAt);
  const list = (xs: string[]) => xs.slice(0, 5).join("、") + (xs.length > 5 ? ` 等 ${xs.length} 家` : "");
  const lines = [`备份里：${i.companies} 家公司、${i.people} 个人员、${i.files} 个归档文件`, `当前：${store.data.companies.length} 家公司、${store.data.people.length} 个人员、${store.data.documents.length} 份文件`];
  if (!diff) lines.push("正在比对差异…");
  else {
    if (diff.backupOnly.length) lines.push(`只在备份里（恢复后会出现）：${list(diff.backupOnly)}`);
    if (diff.currentOnly.length) lines.push(`只在当前（恢复后会消失）：${list(diff.currentOnly)}`);
    lines.push(diff.changed ? `两边都有但内容不同：${diff.changed} 条记录，以备份为准` : "两边都有的记录内容一致");
  }
  const bad = opened.damaged;
  if (bad.length) lines.push(`${bad.length} 个归档文件已损坏，不会恢复：${bad.slice(0, 3).map((n) => n.split("/").pop()).join("、")}${bad.length > 3 ? " 等" : ""}`);
  return <ConfirmSheet title="用这份备份替换当前档案？"
    message={`来自“${fileName}”，导出于 ${isNaN(+when) ? i.exportedAt : when.toLocaleString("zh-CN")}。当前档案会先自动保存一份快照。`}
    details={lines} warn={bad.length > 0} confirmTitle={bad.length ? "只恢复完好的部分" : "恢复"}
    onClose={onClose} onConfirm={() => { onClose(); void restoreBackup(store, opened); }} />;
}

/** beta.31（Figma「备份加密」③）：自动备份设置。每台电脑各自保存，密码放系统钥匙串。 */
export function AutoBackupGroup() {
  const { store } = useApp();
  const p = platform();
  const [prefs, setPrefs] = useState<AutoBackupPrefs>(readAutoPrefs);
  const [askPw, setAskPw] = useState(false), [busy, setBusy] = useState(false);
  const save = (next: AutoBackupPrefs) => { setPrefs(next); writeAutoPrefs(next); };
  const pickDir = async () => { const d = await p.pickFolder({ title: "选择自动备份位置", defaultPath: prefs.dir || undefined }); if (d) save({ ...prefs, dir: d }); return d; };
  const setFreq = async (freq: AutoBackupFreq) => {
    if (freq !== "off" && !prefs.dir) { const d = await pickDir(); if (!d) return; save({ ...readAutoPrefs(), freq }); return; }
    save({ ...prefs, freq });
  };
  const last = prefs.lastAt ? new Date(prefs.lastAt).toLocaleString("zh-CN") : null;
  const footer = prefs.freq === "off" ? "关闭时只在你手动导出时备份。" :
    prefs.lastError ? `上次自动备份失败：${prefs.lastError}` : last ? `上次自动备份：${last}。保留最近 ${prefs.keep} 份，更早的会删掉。` : `打开 Charter 后会自动备份，保留最近 ${prefs.keep} 份。`;
  return <SGroup footer={footer}>
    <SRow title="自动备份" detail="定期把全部档案备份到你选的位置，可以选外接硬盘或同步盘以外的文件夹。">
      <Segmented ariaLabel="自动备份频率" value={prefs.freq} onChange={(v) => void setFreq(v)} options={[["off", "关"], ["daily", "每天"], ["weekly", "每周"]]} />
    </SRow>
    {prefs.freq !== "off" && <>
      <SRow title="位置" detail={prefs.dir || "还没选"}>
        <Button size="small" onClick={() => void pickDir()}>更改…</Button>
      </SRow>
      <SRow title="保留份数" detail="超出的旧备份会自动删掉。">
        <Segmented ariaLabel="保留份数" value={prefs.keep} onChange={(v) => save({ ...prefs, keep: v })} options={[[3, "3"], [7, "7"], [14, "14"], [30, "30"]]} />
      </SRow>
      {canKeepPassword() && <SRow title="加密" detail={prefs.encrypted ? `已加密，密码${secretPlace()}。` : "不加密的备份谁拿到都能打开。"}>
        {prefs.encrypted ? <Button size="small" onClick={async () => { await saveAutoPassword(null); save({ ...prefs, encrypted: false }); }}>关闭加密</Button>
          : <Button size="small" icon="lock" onClick={() => setAskPw(true)}>设置密码…</Button>}
      </SRow>}
      <SRow title="立即备份一次">
        <Button size="small" disabled={busy || store.isLoading || store.loadFailed} onClick={async () => {
          setBusy(true);
          try { await runAutoBackup(store, { force: true }); store.showToast("已备份"); } catch (e) { store.setError(`自动备份失败：${e instanceof Error ? e.message : String(e)}`); }
          finally { setBusy(false); setPrefs(readAutoPrefs()); }
        }}>{busy ? "正在备份…" : "立即备份"}</Button>
      </SRow>
    </>}
    {askPw && <AutoPasswordSheet onClose={() => setAskPw(false)} onSaved={() => { setAskPw(false); save({ ...readAutoPrefs(), encrypted: true }); }} />}
  </SGroup>;
}

function AutoPasswordSheet({ onClose, onSaved }: { onClose: () => void; onSaved: () => void }) {
  const { store } = useApp();
  const [pw, setPw] = useState(""), [pw2, setPw2] = useState(""), [ack, setAck] = useState(false), [tried, setTried] = useState(false);
  const errPw = pw.length < 8 ? "至少 8 位" : undefined, errPw2 = pw2 !== pw ? "两次输入的密码不一样" : undefined, errAck = !ack ? "勾选后才能保存" : undefined;
  const submit = async () => {
    setTried(true); if (errPw || errPw2 || errAck) return;
    try { await saveAutoPassword(pw); onSaved(); } catch (e) { store.setError(e instanceof Error ? e.message : String(e)); }
  };
  return <Modal onClose={onClose}>
    <SheetScaffold className="bk-sheet" title="自动备份密码" width={480} onCloseButton={onClose}
      trailing={<><Button onClick={onClose}>取消</Button><Button kind="primary" icon="lock" onClick={() => void submit()}>保存</Button></>}>
      <div className="col gap16">
        <Note icon="lock.shield">密码{secretPlace()}，自动备份时使用。在别的电脑上恢复时需要手动输入。</Note>
        <PasswordField label="密码" value={pw} onChange={setPw} autoFocus onEnter={() => void submit()} error={tried ? errPw : undefined} />
        <PasswordField label="再输一次" value={pw2} onChange={setPw2} onEnter={() => void submit()} error={tried ? errPw2 : undefined} />
        <div className="col gap6"><Checkbox checked={ack} onChange={setAck}>我已把密码记在安全的地方，忘记密码就无法恢复</Checkbox>
          {tried && errAck && <span className="t-meta red-text" role="alert">{errAck}</span>}</div>
      </div>
    </SheetScaffold>
  </Modal>;
}
