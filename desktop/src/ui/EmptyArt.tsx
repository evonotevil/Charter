// 5.6.0（Figma 规范 22 插画）：四件办公用品，扁平 + 厚底边，只用颜色 token
export type EmptyArtName = "folder" | "stamp" | "tray" | "magnifier";

const base = { fill: "var(--surface)", stroke: "var(--line-strong)", strokeWidth: 3, strokeLinejoin: "round" as const, strokeLinecap: "round" as const };

export function EmptyArt({ name }: { name: EmptyArtName }) {
  return <svg className="empty-art" width="120" height="96" viewBox="0 0 120 96" aria-hidden="true">
    <ellipse cx="60" cy="88" rx="40" ry="5" fill="var(--surface-sunken)" />
    {name === "folder" && <g>
      <path {...base} d="M18 26h30l7 8h47v44a4 4 0 0 1-4 4H22a4 4 0 0 1-4-4z" fill="var(--sel-bg)" />
      <rect {...base} x="30" y="20" width="52" height="40" rx="3" />
      <path d="M38 32h28M38 40h36M38 48h20" stroke="var(--line)" strokeWidth="3" strokeLinecap="round" />
      <path {...base} d="M14 44h92l-6 34a4 4 0 0 1-4 4H24a4 4 0 0 1-4-4z" fill="var(--green-soft)" />
    </g>}
    {name === "stamp" && <g>
      <rect {...base} x="26" y="66" width="68" height="14" rx="4" fill="var(--green-soft)" />
      <path {...base} d="M36 66v-6a6 6 0 0 1 6-6h36a6 6 0 0 1 6 6v6z" />
      <path {...base} d="M52 54V38h16v16z" />
      <circle {...base} cx="60" cy="26" r="14" fill="var(--green)" />
      <path d="M53 26l5 5 9-10" stroke="var(--surface)" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </g>}
    {name === "tray" && <g>
      <rect {...base} x="40" y="14" width="40" height="36" rx="3" transform="rotate(-8 60 32)" />
      <path d="M48 26h20M48 34h24" stroke="var(--line)" strokeWidth="3" strokeLinecap="round" transform="rotate(-8 60 32)" />
      <path {...base} d="M16 50h24l6 10h28l6-10h24v26a4 4 0 0 1-4 4H20a4 4 0 0 1-4-4z" fill="var(--sel-bg)" />
      <path d="M60 4v14m-6-6 6 6 6-6" stroke="var(--green)" strokeWidth="3.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </g>}
    {name === "magnifier" && <g>
      <rect {...base} x="20" y="16" width="52" height="64" rx="4" />
      <path d="M30 30h32M30 40h26M30 50h30M30 60h18" stroke="var(--line)" strokeWidth="3" strokeLinecap="round" />
      <path {...base} d="M84 66l14 14" strokeWidth="8" stroke="var(--line-strong)" />
      <circle {...base} cx="74" cy="54" r="16" fill="var(--green-soft)" />
    </g>}
  </svg>;
}
