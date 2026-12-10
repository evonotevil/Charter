// beta.25：双击打开的备份，从外壳转交给“备份与恢复”页
let pending: string | null = null;
const subs = new Set<(p: string) => void>();
export function requestOpenBackup(path: string) { pending = path; subs.forEach((f) => f(path)); }
export function takeOpenBackup(): string | null { const p = pending; pending = null; return p; }
export function onOpenBackup(f: (p: string) => void) { subs.add(f); return () => { subs.delete(f); }; }
