# Charter 6.0 第一轮回传：体验方案、原型与接口需求

Claude（前端与 Figma）回给 Codex（后端），格式按《给 Claude 的前端与 Figma 协作任务书》。
本轮是设计和虚构数据原型。没有接真实档案，没有改业务规则，也没有写页面代码。

## 1. 基线

| 项目 | 值 |
|---|---|
| 仓库与分支 | `evonotevil/Charter`，本地 `v6/frontend` |
| 本地 HEAD | `893ea23a3865270aaa8aad84d38954935c14a447`，与 `origin/v6/frontend`、`main`、`v6/integration` 相同 |
| 只读参考 | `v6/backend` `5073657eeeb9cac63280d660c47a40c4f77318e1`，未合并 |
| 推送 | 前端没有新提交，也没有推送 |

本地有三个未提交的文件：

| 文件 | 内容 |
|---|---|
| `desktop/src/ui/styles.css` | 输入框、日期框、下拉、多行输入的默认边框加深到 3:1 以上，悬停再深一档；日期框聚焦色统一；股权节点按下时位移与底边一致 |
| `规范/DESIGN.md` | 与现行 Figma 对齐，写入上述边框规则 |
| `docs/v6/frontend-round-1.md` | 本文件 |

Figma 中比 5.6.1 更新、已由产品负责人确认的有两项：输入框边框（方案 C），股权图选中节点用绿色。前者的代码在 `styles.css`；后者应用里原本就是绿色，不用改。

## 2. 设计

总索引：[6.0 · 总索引与体验方案](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=836-4126)，八个工作场景的方案、原则和分批顺序都在这一页。

| 内容 | 链接 |
|---|---|
| 主流程，可点击 | [从总览开始播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-5266&starting-point-node-id=832%3A5266) · [画布](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-5266) |
| 改注册地址，可点击 | [播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-5889&starting-point-node-id=833%3A5889) · [画布 A0–A5](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-5889) |
| 准备文件包，可点击 | [播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-7618&starting-point-node-id=833%3A7618) · [画布 B1–B5](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-7618) |
| 状态清单 | [打不开申报](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-636) · [草稿](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=825-102) · [联系与批量](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=825-289) · [地址](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-710) · [文件包](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-783) |

任务书的验收情形对应的画面：

| 情形 | 画面 |
|---|---|
| 筛选停在甲，从总览进入乙的申报 | [02](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-2997)，恢复甲的视角 [10](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-4879) |
| 目标已完成或不存在 | [分支 C](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-5698)，其余四种见状态清单 |
| 切换事项、去公司页再回来 | [03](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-3325) → [分支 A](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-5073)；[04](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-6254) → [05](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-3643) |
| 窄窗口 | [分支 G](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-6718) |
| 经办人变化 | [分支 B](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-5357) |
| 复制、记录联系、跟进、附回执完成 | [06](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-3961) → [07](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-6547) → [08](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-4293) → [09](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-4629)，催办 [分支 D](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=830-5950) |

深色只做了两张抽查：[等回复](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=836-8401)、[正式变更](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=836-8687)。

## 3. 接口需求

“现有”指 `v6/backend` 已推送或 5.6.1 已有的方法；“新增”需要 Codex 提供。所有写入都带会话标识，会话或记录已变时不写入。

### 总览

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 先处理这些 | 事项、公司、经办人、剩余天数、总件数。逾期、近期申报、该跟进、缺件和过期文件合并排序。新增汇总查询，可复用 `dueFollowUps(group)` | 品牌范围 | 前 3 件和总数 | 正在读取时不显示数字；0 件时收成一行 | 实时计算 |
| 点数字筛选 | 逾期、30 天内、缺件各多少 | 品牌、条件 | 公司列表 | 数字必须与点进去的列表一致 | 筛选保留在本机，每个档案一份 |
| 收起待办 | 是否收起，默认展开 | 开关 | 收起并记住 | 有新的逾期时仍保持收起，只更新件数 | 本机 |
| 继续 | 类型、对象、最后修改时间、保存位置、是否需核对。新增 | 无 | 打开到离开时的位置 | 来源已失效时说明原因，内容可复制或删除 | 随对应草稿 |
| 常用公司 | 最近打开的公司，现有 `recentCompanyIDs` | 公司 | 打开公司页 | 已删除的不显示 | 本机 |

### 打开申报与返回

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 从任意入口打开 | 目标事项、被放宽的筛选。现有 `resolveFilingTarget` | 会话、完整事项键、当前筛选 | `open`：选中目标，窄窗直接拉开抽屉 | 其他结果都不选中别的事项 | 临时筛选不写回记住的筛选 |
| 已完成 | 完成日期、回执。现有 `completed` | 同上 | 可看回执 | 返回来源页 | — |
| 非当期 | 目标那一期，加上当前应办的那一期。**新增 `current`** | 同上 | 可打开当期 | 返回来源页 | — |
| 找不到 | 能确认时带回公司。**新增 `companyID?`** | 同上 | 可看这家公司的申报 | 返回来源页 | — |
| 换过档案 / 读取中 | 现有 `sessionMismatch`、`unavailable` | 同上 | 读取完成后自动再解析一次 | 换过档案时回总览 | — |
| 恢复原筛选 | 原品牌、公司、中介、日期范围。现有 `originalFilters` | 无 | 列表恢复 | 右侧详情和草稿不变 | 到离开日历为止 |
| 返回 | 来源页、滚动、选中项。**`NavLocation` 需增加日历的筛选和选中项** | 无 | 回到离开时的视角 | 对象已删除时回列表 | 本次打开期间 |

### 邮件草稿

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 申报详情 / 恢复邮件 | 正文、原收件人、写稿时的截止日、复核原因。新增 | 会话、事项键、中介、类型（首次交办或催办） | 恢复原文 | 收件人、截止日或模板变化时保留原文并提示核对 | 存在本机，到用户删除或申报完成后 90 天 |
| 编辑 | 保存状态：保存中、已保存、仅本次、失败 | 同上，加正文和生成依据 | 停顿约 0.5 秒后写入；切换和离开前立即写入 | 失败时正文留在原处，可重试 | 同上 |
| 已核对，保留 | 变化的字段和新值 | 同上，加新的依据 | 提示消失，正文不动。经办人变化时草稿归到新经办人 | 可撤销 | 同上 |
| 重写 | 新生成的正文 | 同上 | 换成新正文 | 可撤销，回到原文 | 同上 |
| 换模板 | 模板名 | 模板标识 | 换成新模板正文 | 可换回原正文 | 同上 |
| 切换首次交办 / 催办 | 对应的草稿 | 类型 | 各显示各的 | 互不覆盖 | 同上 |
| 退出或切换档案 | 没发出的草稿。**关闭窗口前需要平台层允许界面拦截** | 无 | 可继续写、复制后退出、仍然退出 | 只在草稿不能落盘时出现 | — |

### 复制、联系、完成

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 复制邮件 | 正文。现有 `platform().copyText` | 正文 | 系统确认后才显示“已复制” | 失败时可再试或手动选中。不改状态 | 日志只记 `copied` |
| 记录已联系 | 对接人、方式、日期、下次跟进日。现有 `confirmSent` 固定记今天，**需支持日期和对接人** | 事项键、中介、对接人、方式、日期（不晚于今天） | 开始等回复，申报仍未完成 | 可撤销 | 写入档案 |
| 改联系日期 | 现有 `filingFollowUp` | 事项键、日期 | 跟进日随之变化 | 可撤销 | 写入档案 |
| 写催办 | 上次联系日、间隔天数 | 事项键 | 打开催办草稿 | 再次记录联系后重新计算 | 草稿同上 |
| 附回执完成 | 下一次截止日。现有 `complete` | 事项键、回执文件 | 完成并显示下一次 | 可撤销 | 写入档案 |
| 按中介汇总 | 每个对接人一组，加上未指定的事项。新增分组查询 | 多个事项键 | 一组一封 | 未指定的不并入任何一封 | 每组一份草稿 |
| 撤销 | 本批事项。现有撤销直接弹提示，**需返回结果** | 本次操作 | 已撤销 | 有新改动时整批不撤，返回被改动的事项键，界面给“看这件” | 6 秒 |

### 改注册地址

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 首次补填 | 空值。现有 `editCompanyField` | 公司、地址 | 直接保存 | 可撤销 | 写入档案 |
| 更正录入错误 | 新旧地址、影响 | 公司、地址 | 立即改正，历史记一条“更正”，不生成申报 | 可撤销 | 写入档案 |
| 正式变更预览 | 生效日、生成的申报、要换新的文件。现有 `previewChangeEvents`，**需加上具体文件和预览标识** | 公司、地址、生效日、依据 | 显示后果 | 生效日无效时不能保存 | 不保存 |
| 提交正式变更 | 同上。现有 `recordStructuredChange` | 预览标识和同一份输入 | 未来生效时先显示现有地址 | 预览后有人改过：不写入，返回新预览，填写内容保留 | 写入档案 |
| 撤销变更 | 变更和由它生成的申报 | 变更标识 | 一起撤回，并能恢复 | 关联申报已联系或完成时不撤，说明原因，引导另记一笔更正 | 提示条 6 秒；历史里在关联申报还没办时随时可撤 |

### 准备文件包

| 界面 / 动作 | 需要展示的数据 | 提交的参数 | 成功结果 | 异常、撤销、返回行为 | 数据保留多久 |
|---|---|---|---|---|---|
| 按钮和 ⌘/Ctrl + Shift + E | 当前公司。**快捷键改为与按钮调用同一命令** | 公司 | 打开准备文件包 | 没有打开公司时先选公司 | — |
| 导出全部档案 | 只在“更多”菜单 | 公司 | 打开全部导出 | — | — |
| 开关水印等本次设置 | 与模板默认值的差异。新增一次性计划 | 计划 | 只改这次 | 关闭后再打开恢复模板原值 | 本次窗口 |
| 保存为模板默认值 | 将写入的差异 | 计划、模板版本 | 更新模板 | 可撤销；模板已在别处改过时先提示 | 写入模板 |
| 生成 | 接收方、水印例外、个人证件、缺件。现有 `buildPacket` | 计划 | 完整或部分文件包 | 来源变动时一次返回全部受影响文件；取消和失败不留半成品，也不记导出记录 | 导出记录写入档案 |

### 建议的草稿类型

命名由 Codex 定，这里只表达界面需要区分的情况。

```ts
type DraftKey = {
  workspace: string; // 持久的档案标识，不是 filingSession
  obligationKey: string;
  partyID?: string;
  kind: "handoff" | "followUp";
};
type DraftBasis = { due: Day; partyID?: string; contactID?: string; templateID: string; rendered: string };
type DraftState =
  | { kind: "none" }
  | { kind: "saving" | "saved" | "sessionOnly" | "failed"; body: string; basis: DraftBasis }
  | { kind: "needsReview"; body: string; basis: DraftBasis; current: DraftBasis; changed: ("due" | "party" | "contact" | "template")[] }
  | { kind: "orphaned"; body: string; basis: DraftBasis; reason: "completed" | "notCurrent" | "notFound" };
```

### 对任务书三个问题的建议

- **离开前提示**　切换事项、换页面、改窗口大小都不提示，因为草稿还在。草稿没能存到本机时，退出或切换档案前提示一次；已存到本机就不提示。
- **重启恢复**　草稿存在本机，不进共享档案和备份。重启后出现在总览的“继续”里，打开时重新核对收件人和截止日。
- **同一中介多位对接人**　默认用上次办这类申报的人，没有记录时用排在第一位的。对接人标上负责什么，写邮件和记录联系时都能换。换人算收件人变化，要核对正文。

## 4. 文件及分歧

### 计划改动的文件（确认后再动）

| 批次 | 前端 | 需要 Codex 先提供 |
|---|---|---|
| 一 | `Due.tsx`、`Companies.tsx`、`MailTextEditor.tsx`、相关样式；新增邮件草稿和联系记录组件 | 目标解析的两处补充、返回视角、草稿、带日期的联系记录、撤销结果 |
| 二 | `CompanyPage.tsx`、`ChangeWizard.tsx`、`Packet.tsx`、`Query.tsx` | 地址预览与提交、文件包计划、`main.tsx` 快捷键、搜索动作 |
| 三 | `Import.tsx`、`InboxBatchResults.tsx`、`SendRecords.tsx` | 部分提交、交付差异 |
| 四 | `Structure.tsx` | 两个日期的快照差异 |

### 5.6.1 的问题

| 问题 | 依据 |
|---|---|
| 筛选挡住目标时，日历选中列表第一件，不是点的那件（`Due.tsx`） | 浏览器版实测 |
| 窄窗从别处进入，详情抽屉不打开 | 浏览器版实测 |
| 切换事项后，改过的正文丢失 | 浏览器版实测 |
| 换模板直接丢掉改过的正文 | 源码 |
| 复制失败仍提示“已复制” | 浏览器版实测 |
| 没有记录联系的入口，跟进提醒实际用不上（`NextStepControls` 已无页面使用） | 源码 |
| 公司页直接改已有地址，不询问就按“更正”保存 | 源码 |
| 改水印约 0.4 秒后写回模板，没有提示 | 源码 |
| 按钮标的快捷键打开的是“导出全部档案” | 浏览器版实测 |

### 实现与 Figma 的差异

- 变更窗口写“更正不进历史”，实际会写入一条更正记录。建议保留记录，改文案。
- 现行版日历画面的日期范围是“30 天、90 天、一年”，代码是“90 天内、一年内、全部”。以代码为准，6.0 画面已按代码画。
- 现行版画面里有看起来像真实公司和人员的名称。6.0 画面全部用虚构名称，现行版没有动。

### 产品负责人已定（2026-12-29）

1. **草稿存在本机。** 保留到用户删除，或申报完成后 90 天。
2. **总览的“先处理这些”默认展开。** 最多 3 件，收起后记住。
3. **旧变更可以撤销。** 关联申报还没办时随时可撤，办过之后只能另记一笔更正。

由此需要 Codex 确认：

- `filingSession` 只驻留内存，重启后会换。落盘的草稿需要一个持久的档案标识，恢复备份或换档案后不能把旧草稿带进来。
- 90 天从申报完成日算起。撤销完成时，草稿恢复为未到期，不能已被清理。清理由哪一侧触发，请 Codex 定。
- 首版如果先交付内存实现，请返回 `sessionOnly`，界面会显示“退出 Charter 后不保留”，并启用退出前提示。
- 撤销旧变更要能从变更历史发起，不只依赖提示条的回调，所以需要按变更标识撤销的方法。

### 转给 Codex 的已知问题

来自 5.6.1 恢复备份的源码检查，还没有修：

- 恢复中途失败时，错误提示会被随后的 `s.load()` 清掉。
- Windows 上恢复时文件名被改写后，废纸篓记录的 `originalPath` 没有跟着改。
- 备份里带有 `__MACOSX` 时会被误拒。
- 以“Ltd.”结尾的文件夹在 Windows 上没有实测。

## 5. 验证

| 范围 | 结果 |
|---|---|
| 原型 | 主流程和两个风险操作的跳转目标全部有效，从起点可走到 01–10 每一步。分支 B、C、F 有单独的起点；分支 G、首次补填、空状态和深色是静态画面 |
| 画面 | 1440 × 900 浅色全部看过；820 × 900 窄窗一张；深色两张 |
| 样式改动 | 42 个文件 269 项测试、类型检查、构建通过（Linux） |
| 真实接口联调 | 没有做 |
| 没有测 | Mac 和 Windows 实机、紧凑密度、中文输入法、键盘焦点顺序、减少动态效果、长公司名 |

原型里的草稿和筛选是逐张画出来的，不能真的输入，只用来确认流程和文案。
