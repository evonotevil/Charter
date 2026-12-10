// 5.5：公司页“文件”标签下的文件包发送记录。设计稿：Figma“5.5 · 文件包水印”H。

import { useEffect, useState } from "react";
import type { Company } from "../domain/models";
import * as D from "../domain/day";
import { useApp } from "../state/hooks";
import { platform } from "../platform/platform";
import { ActionMenu, Button, Card, Pill, item } from "../ui/kit";

export function SendRecords({ c }: { c: Company }) {
  const { store, router } = useApp();
  const rows = store.data.sends.filter((r) => r.companyID === c.id);
  const [exists, setExists] = useState<Record<string, boolean>>({});
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    void Promise.all(rows.map(async (r) => [r.id, (await platform().stat(r.path)).exists] as const)).then((x) => live && setExists(Object.fromEntries(x)));
    return () => { live = false; };
  }, [rows.map((r) => r.id).join()]);
  if (!rows.length) return null;
  const shown = all ? rows : rows.slice(0, 5);
  return <Card title="文件包导出记录" action={rows.length > 5 ? <Button kind="quiet" size="small" onClick={() => setAll(!all)}>{all ? "收起" : `全部 ${rows.length} 条`}</Button> : undefined} flush>
    {shown.map((r, i) => {
      const gone = exists[r.id] === false;
      const canRedo = store.data.library.packets.some((p) => p.id === r.packetID);
      return <div key={r.id}>
        {i > 0 && <div className="hairline u-margin-left-20px" />}
        {/* beta.20 RowActions（Figma R5·A）：两行——标题 + 日期/份数，下面一组同款胶囊；只露“打开”，其余进 … */}
        <div className="row gap16 u-padding-14px-20px">
          <div className="col grow u-gap-6px u-min-width-0">
            <div className="row gap8 u-min-width-0"><span className="t-row ellipsis">{r.packetName}{r.recipient ? ` · 给 ${r.recipient}` : ""}</span>
              <span className="t-meta muted num u-flex-none">{D.long(r.day)} · {r.files} 份文件</span></div>
            <div className="row gap6 wrap">
              {r.sentOn ? <Pill text={`已发送 · ${D.short(r.sentOn)}`} kind="valid" /> : <Pill text="未标记发送" kind="neutral" />}
              {r.watermarkText ? <span data-tip={`水印：${r.watermarkText}${r.watermarked < r.files ? `（${r.watermarked} 份加水印）` : ""}`}><Pill text={`水印 · ${r.watermarkText.length > 14 ? r.watermarkText.slice(0, 14) + "…" : r.watermarkText}`} kind="neutral" /></span> : <Pill text="无水印" kind="neutral" />}
              {r.missing > 0 && <Pill text={`缺 ${r.missing} 项`} kind="warn" />}
            </div>
          </div>
          <Button size="small" disabled={gone} title={gone ? "在文件夹中找不到，可能已移动或删除" : undefined} onClick={() => void platform().reveal(r.path)}>打开</Button>
          <ActionMenu icon="ellipsis" ariaLabel={`${r.packetName} 的更多操作`} size="small" kind="quiet" showsChevron={false} align="end" entries={[
            item(canRedo ? "按同样设置再导出" : "按同样设置再导出（模板已删除）", "arrow.clockwise", () => {
              // 只用于这一次导出，不改用途的默认设置
              router.open({ kind: "packetFor", companyID: c.id, purposeID: r.packetID, recipient: r.recipient,
                preset: { wm: r.watermark ? { ...structuredClone(r.watermark), enabled: true } : undefined, stripMeta: r.stripMeta ?? !!r.watermark?.stripMeta } });
            }, { disabled: !canRedo }),
            ...(!r.sentOn ? [item("标为已发送", "paperplane", () => store.markPacketSent(r.id))] : []),
          ]} />
        </div>
      </div>;
    })}
  </Card>;
}
