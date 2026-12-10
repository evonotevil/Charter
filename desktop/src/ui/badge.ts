/** 5.6：徽章显示的简称（≤3 字符）。法域设置里的 short 优先；否则取代码最后一段，如 US-DE → DE。 */
let badgeSource: () => { code: string; short?: string }[] = () => [];
export const setBadgeSource = (f: typeof badgeSource) => { badgeSource = f; };
export function badgeText(code: string | undefined | null): string {
  if (!code) return "";
  const j = badgeSource().find((x) => x.code === code);
  const s = (j?.short ?? "").trim();
  if (s) return s.slice(0, 3);
  const last = code.split(/[-_ ]/).filter(Boolean).pop() ?? code;
  return last.slice(0, 3);
}
