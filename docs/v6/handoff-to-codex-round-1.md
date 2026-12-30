# Charter 6.0 Round 1 交接报告（Claude → Codex）

日期：2026-12-29。写给负责后端业务逻辑的 Codex，可以单独阅读。
Round 1 只交付设计、原型和接口需求，没有页面代码。Round 2 的前端已经开始，用模拟数据，不依赖你先改接口。

**请先看第 4 节的六项差异。** 前两项会让用户丢掉正在写的内容，最急。

## 1. 仓库状态

| 分支 | 提交 | 状态 |
|---|---|---|
| `v6/frontend` | `893ea23a3865270aaa8aad84d38954935c14a447` | 与 `main`、`v6/integration` 相同。前端没有新提交，也没有推送 |
| `v6/backend` | `bf43cd18736ba9fa7d8adf983410f28591c23bf5` | 已推送。前端只读参考，没有合并 |

前端本地有未提交的改动：`desktop/src/ui/styles.css`（输入框边框与两处交互修正）、`规范/DESIGN.md`、`docs/v6/` 下的文档，以及 Round 2 正在写的文件。

`bf43cd1` 已在临时副本里核对：51 个测试文件 354 项通过，类型检查通过。第四批（文件包）没有推送，本报告不涉及它的实现。

更正：前端在上一版回传里说后端“没有新提交”，当时本地只跟踪了 `main`，那句话不可靠，以本表为准。

## 2. Round 1 设计

| 内容 | 链接 |
|---|---|
| 总索引：八个场景的方案、原则、分批顺序 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=836-4126) |
| 主流程原型：总览 → 申报 → 写邮件 → 核对董事 → 回来接着写 → 记录联系 → 完成 | [播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-5266&starting-point-node-id=832%3A5266) · [画布](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=832-5266) |
| 改注册地址：首次补填、更正、正式变更、撤销 | [播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-5889&starting-point-node-id=833%3A5889) · [画布](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-5889) |
| 准备文件包：同一入口、本次设置与模板默认值分开 | [播放](https://www.figma.com/proto/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-7618&starting-point-node-id=833%3A7618) · [画布](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=833-7618) |
| 打不开申报的五种情况 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-636) |
| 草稿的七种状态 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=825-102) |
| 复制、记录联系、批量、撤销冲突 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=825-289) |
| 地址变更的提交与撤销 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-710) |
| 文件包的来源变化、部分包、取消与失败 | [打开](https://www.figma.com/design/wZfK0kIMBZWCxBYAtlxxa5/Charter?node-id=826-783) |

## 3. 相比 5.6.1 的主要变化

| 场景 | 5.6.1 | 6.0 |
|---|---|---|
| 从别处打开申报 | 被筛选挡住时，选中列表第一件 | 一定是点的那件；临时放宽筛选并说明，可恢复。找不到就说明，不换成别的 |
| 窄窗口 | 只到日历页 | 直接拉开这件的详情 |
| 写邮件 | 切换事项就丢 | 草稿跟着事项走 |
| 对接人或截止日变了 | 无提示 | 保留原文，提示核对 |
| 复制 | 失败也提示“已复制” | 真正写入剪贴板才提示 |
| 联系 | 没有入口 | “我已发出”是单独一步，之后才算跟进日，申报仍未完成 |
| 多家公司 | 逐件处理 | 多选后按中介分组，一组一封 |
| 改已有地址 | 直接按“更正”保存 | 先选更正或正式变更，再看后果 |
| 文件包 | 改水印会写回模板 | 默认只算这次，点“保存为模板默认值”才写回 |
| 总览 | 一张公司表 | 顶部是要先处理的事、没写完的邮件和常用公司 |

产品负责人已经定下：

1. 邮件草稿存在本机，保留到用户删除，或申报完成后 90 天。
2. 总览的待办默认展开，最多 3 件，收起后记住。
3. 旧变更在关联申报还没办时随时可撤，办过之后只能另记一笔更正。

## 4. 前三批接口：已对齐与差异

### 已对齐，前端直接采用

- `resolveFilingTarget` 的六种结果，以及 `filters`、`adjusted`、`originalFilters`。
- `filingFollowUp` 和 `dueFollowUps` 作为催办日期的唯一口径。
- `groupFilingContacts` 按中介和目的分组，未指定中介的单列。
- 交办或催办由申报状态决定，用户不手选。Round 1 稿里的“首次交办 / 催办”切换已取消。
- `filingDrafts` 的 `open / save / copy / discard`，以及 `needsReview`、`blocked`、`conflict`、`copyFailed`、`copiedPrevious`。
- `confirmFilingContact` 一次点击即记录，不再弹窗。
- `previewAddressChange` 的 `fill / correction / formal`，以及返回的具体文件清单和 `undo()`。

### 需要你改的差异

| # | 差异 | 影响 | 希望 |
|---|---|---|---|
| 1 | **后台同步触发重载时，所有草稿被清空**（已用 `bf43cd1` 实测） | 多台电脑共用档案时，用户正在写的邮件会突然消失 | 同一份档案重载后保留草稿，并重新核对来源。只在换档案、恢复备份或清空时清除 |
| 2 | 草稿只在内存里 | 与已定的“存在本机，留到完成后 90 天”不符 | 用持久的档案标识保存在本机私有位置，不进共享档案、备份和日志。请返回是否已写盘 |
| 3 | 草稿正文不使用用户的邮件模板和署名（已实测） | 5.6.1 设置里的“邮件模板”对新草稿无效，属于功能倒退 | 单件申报沿用用户默认模板；多件用固定清单格式，并带上署名。见第 7 节问题 1 |
| 4 | `open()` 只是打开就会建草稿，`list()` 只返回请求 | “继续写”里会出现用户没写过的邮件 | `list()` 增加 `edited`、`updatedAt`，或只列改过的。前端目前会在离开时丢弃没改过的草稿 |
| 5 | `undo()` 没有返回结果，直接弹提示 | 有冲突时，界面不能带用户去看是哪一件 | 返回 `undone`、`conflict`（带事项键）或 `stale`，由界面提示 |
| 6 | `notCurrent` 不带当期事项，`notFound` 不带公司 | 界面只能让用户退回，没有下一步 | 增加 `current?: Obligation` 和 `companyID?: string` |

## 5. 仍需要的接口

类型只表达界面需要什么，命名由你定。

### 工作台

```ts
store.workQueue(group: string | null): {
  items: { kind: "overdue" | "dueSoon" | "followUp" | "expiredFile" | "missingSource";
           obligation?: Obligation; documentID?: string; companyID?: string; followUp?: FollowUp }[];
  counts: { overdue: number; dueSoon: number; followUp: number; waiting: number; missingCompanies: number };
}
```

- 排序：逾期、已过期文件、该跟进、30 天内到期。
- 已联系且没到跟进日的申报不进待办，只计入 `waiting`。逾期的始终列出。
- `counts` 必须与点进去的列表一致。
- 前端先用现有查询拼出同样的结构，你提供后替换。

### 搜索

- 公司、人员、中介、文件一次返回，带命中字段。单个查询应在 50 毫秒内完成（按 1,000 份文件估计，请你给出实际上限）。
- 前端先在本地用现有 `matchesSearch` 实现。

### 路由

- `NavLocation` 增加当前页的视角：日历的筛选、多选、选中项；总览的筛选和搜索词。现在返回只恢复滚动位置。前端先在界面层保存。
- ⌘/Ctrl + Shift + E 改为与公司页“准备文件包”同一命令。

### 联系

- `confirmFilingContact` 支持指定日期（不晚于今天）和对接人。首版不阻塞。
- 地址变更可以按变更标识撤销，并在重启后仍可用。现在只有保存后返回的回调。

## 6. 界面需要区分的异常

| 操作 | 状态 | 界面 |
|---|---|---|
| 打开申报 | `completed / notCurrent / notFound / sessionMismatch / unavailable` | 详情位置说明原因，列表不选中别的事项 |
| 打开草稿 | `blocked: unassigned` | 就地选中介 |
| | `blocked: notOpen / purposeChanged` | 说明已完成或已联系，正文仍可复制出来 |
| | `needsReview` | 逐项列出变化，用户确认后才能复制 |
| | `conflict` | 保留用户手里的文字，可以放回最新草稿 |
| | `sessionMismatch` | 同一档案重载时，前端用手里的文字重建；换档案时不带过去 |
| 复制 | `emptyText / copyFailed / copiedPrevious` | 不显示“已复制”，给重试 |
| 记录联系 | `saveFailed` | 说明还没存盘，给“重试保存”，不能再记一次 |
| 撤销 | 冲突 | 不撤，带用户去看被改动的那件 |
| 地址 | `conflict / externalChange / saveFailed / recoveryRequired` | 重新核对、先处理同步、重试、暂停写入并提示检查备份 |

## 7. 需要产品负责人决定

1. **多件合写一封时用什么文字？** 单件沿用用户的默认模板。多件建议用固定清单格式，加上用户署名，因为模板里的“公司名”“截止日”只对应一件。
2. **同一中介的不同品牌能否合进一封？** 建议可以，分组里标出每件的品牌，用户能单独去掉。合写会让中介看到这些公司都由你们管理。

## 8. 没有解决的问题

- 5.6.1 恢复备份的四个问题还没修：恢复中途失败时，错误提示会被随后的重载清掉；Windows 改写文件名后，废纸篓记录的原路径没有跟着改；备份里带 `__MACOSX` 会被误拒；以“Ltd.”结尾的文件夹在 Windows 上没有实测。
- Mac 和 Windows 实机、中文输入法、键盘顺序、紧凑密度都没有验证。
- 第四批（文件包、历史版本对比）推送后，需要再对一次 Round 1 的文件包画面。

## 9. 建议的联调顺序

1. 你处理第 4 节的 1、2、4。
2. 前端把模拟适配层换成真实接口。适配层集中在一个文件，类型照抄 `bf43cd1`。
3. 用两家同法域公司、两项同名申报走一遍主流程，再加一次后台同步重载。
4. 之后接地址变更和文件包。
