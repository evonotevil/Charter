# Charter 6.0 后端架构草案

基于 5.6.1 的 `main@893ea23a3865270aaa8aad84d38954935c14a447`。业务层已实现申报定位、联络草稿、地址变更、文件包导出、工作台和全局搜索。保留现有档案版本，文件包明细、联系日志扩展和地址撤销依据均为可选字段。以下调用供原型联调参考，前端交互和公共接口待双方共同确定。

## 已实现的业务逻辑

- **按事项打开**　从当前档案取目标时同时保存 `store.filingSession` 和完整事项键。打开时调用 `store.resolveFilingTarget({ session, key, filters })`，沿用申报日历的品牌、公司、中介和日期范围。仅 `open` 可作为当期待办打开。用返回的 `filters` 临时展示目标，`adjusted` 列出调整项，返回时可恢复 `originalFilters`。其他结果为 `completed`、`notCurrent`、`notFound`、`sessionMismatch`、`unavailable`。切换或重新加载档案后，旧目标失效。会话标识只驻留内存，不能用于重启恢复。
- **催办与通知**　`store.filingFollowUp(o)` 返回上次确认联系日、间隔天数、应跟进日和是否到期。无有效联系记录时无结果。`store.dueFollowUps(group)` 按应跟进日排序。列表和运行中的系统通知共用这套日期。旧入口的 `copied` 和历史 `nudged` 均不会顺延催办。
- **撤销保护**　完成、交办、退回和确认日期的提示条撤销会检查会话和本批每条记录。任一相关记录已被修改时停止整批撤销。其他事项的编辑保留。此保护仅适用于这些操作返回的撤销回调。
- **档案预检**　`await preflightArchive(root, { destination })` 查询旧数据目录的版本、主要集合、引用、相对路径、文件元数据、同步状态和目标盘空间。只读调用独立于 `Store.load()`。结果分为 `checked`、`incomplete` 和 `blocked`，缺少目标盘时无法完成空间检查。容量仅按一份副本估算，路径只检查字符串，未解析符号链接、读取原件正文或验证跨设备一致性。预检通过后仍须执行后文的迁移校验。

## 申报联络的业务接口

尚未接入页面，不执行迁移。新接口使用 `store.filingDrafts`。旧页面的 `store.draft`、`store.confirmSent` 仍供旧交互使用，不能用来自动保存编辑内容。

1. **分组**　`groupFilingContacts(store, keys)` 按当前经办方 ID 和联络目的拆分明确选中的申报。未分配和已不在当期的键列入 `excluded`。同名中介仍分开。起草时默认使用中介的主联系人。确认已联系时可单独选择实际对接人。
2. **起草和恢复**　从选择事项时保留的 `session` 和完整键创建请求。调用 `store.filingDrafts.open({ session, keys, purpose, channel })`，一次只接收一组。目的为 `handoff` 或 `followUp`，渠道为 `email` 或 `message`。同一组重新排序不新建草稿。单件首次交办邮件使用默认模板，单件跟进使用独立的进度询问文案，带称呼、公司、事项、截止日和一次署名。多件沿用编号清单并附一次署名。已编辑的旧跟进邮件保留原文，生成内容变化时按 `needsReview` 处理。`list(session)` 返回请求索引，含 `revision`、`edited`、`updatedAt`。只打开过的草稿不进入工作台或本机存档。
3. **编辑和复核**　`save(draft, text)` 同步更新内存并排队写本机安全存储。后续操作请使用返回的最新版 `draft`。遇到 `needsReview` 时保留手写正文，展示 `changes` 和最新依据 `current`。用户核对后传 `save(draft, text, current)`。再次变化会继续要求核对。`blocked` 禁止复制和确认，允许取回已有正文。`conflict` 表示该版本已被修改或丢弃，旧编辑器应保留自己的输入。用户明确丢弃时调用 `discard(draft)`。
4. **复制**　`await store.filingDrafts.copy(draft)` 只复制已保存并通过复核的内容，不发信、不改交办状态。区分空正文、复制失败和复制期间版本变化的 `copiedPrevious`。最后一种情况下系统剪贴板已有之前的文字。
5. **记录联系**　用户明确确认后调用 `await store.confirmFilingContact(draft)`。校验整组后登记联系，保留申报未完成状态。返回 `recorded` 后可用 `undo()` 撤销本批，结果为 `undone`、`conflict`（含冲突事项的 `keys`）或 `stale`。新接口由页面提示，旧版完成操作的撤销可传 `{ silent: true }` 关闭内置提示。`saveFailed` 表示修改只保留在内存，可用 `store.retrySave()` 重试写盘。不要再次提交联系。日志不含草稿正文。

### 第七批 · 补录实际联系

`await store.confirmFilingContact(draft, { contactedOn, contactID })` 适用于单件和同一经办方的批量确认。第二个参数及其中两个字段均可省略。

| 输入或结果 | 联调约定 |
|---|---|
| `contactedOn` | 使用真实的 `YYYY-MM-DD` 日历日期，最晚为档案当前日 `store.today`，默认当天。日期无效或在将来时返回 `{ kind: "invalid", reason: "date" }` |
| `contactID` | 选项从 `contactsOf(party)` 取得。未选时默认主联系人，旧档案没有任何联系人时仍可只记录经办方。失效、跨方或重复的标识返回 `{ kind: "invalid", reason: "contact" }`，整批不写入 |
| `recorded` | 实际联系日写入 `sent.contactedOn`，确认时刻留在 `sent.at`。只记录经办方和对接人标识，不写入邮箱、电话或正文。指定实际对接人不会重写称呼或收件人，也不会发信 |

在同一轮交办里，较早的补录会追加到历史，`handedOffOn` 保留本轮最近的实际联系日。工作台和提醒从该日起算。旧记录只有日志时，取最近一次退回之后的有效 `sent`，缺少实际联系日时兼容旧时间戳。遇到保存失败仍使用 `retrySave()`，不要重复确认。

### 本机草稿

保存或丢弃后等待 `await store.filingDrafts.flush(session)`。仅 `saved` 表示队列写入成功。`saving` 表示有更新仍在写入。`memoryOnly` 表示没有可用的安全存储或无法确认档案身份。`saveFailed` 时用 `flush(session, true)` 重试。`readFailed` 时禁止覆盖旧密文，保留用户手里的文字，先处理本机存储错误。不要用普通偏好或共享 JSON 存正文。

同一目录与 `charter.json` 创建时间共同确定本机草稿的存储键，无需改旧档案。Electron 使用已有系统安全存储，独立于共享档案及其备份。移动目录不会自动带走草稿。普通重载保留同一档案的已编辑内容，旧句柄返回 `sessionMismatch`。使用新会话重新查询并校验最新来源。切换目录后仅显示新档案的草稿，清空、替换示例或恢复备份时清除对应的旧草稿。打开档案或应用检测到跨日时清理全部关联申报均办结满 90 天的草稿。未办结、完成日缺失或找不到关联记录时保留。应用关闭期间没有后台清理，不支持两台设备同步草稿或多个进程同时写同一份草稿。

## 总览与全局搜索

以下函数从 `desktop/src/state/` 对应模块导入，首参为 `store`。请求带打开工作区时的 `session`，可选 `group` 沿用现有品牌 ID、未归入品牌标识或全部公司。过期会话、档案不可用及无效品牌分别返回 `sessionMismatch`、`unavailable` 和 `invalidScope`。品牌被删除时禁止自动扩大范围。切换品牌后清空旧命中并重查。

| 模块和调用 | 返回与接线约定 |
|---|---|
| `workbench.getWorkQueue(store, { session, group })` | `items` 为可行动队列，`preview` 最多三项。逾期申报、已过期文件、需要跟进、今天至 30 天内到期、原件缺失依次排列。已联系未到跟进日只进 `waiting`，逾期优先。每个申报只分入一个队列，`counts[k]` 与 `rows[k].length` 一致。用 `key` 调用申报定位，文件按 `documentID` 进入详情。`collapsed` 默认关闭，用 `setWorkQueueCollapsed(store, session, collapsed)` 记住本机折叠状态 |
| `workbench.getWorkbench(store, { session, group, horizon })` | 明细统计。默认查看未来 30 天，可设 0–365 天。逾期、今天、将来及催办可能交叠，`filings.all` 按完整键去重。缺件按应有条目、异常按现行文件计，两者有重叠。另有 `unverified` 和只列已编辑项的 `drafts`。恢复草稿用 `store.filingDrafts.validate(handle)`，避免重新创建已删除内容。跨公司草稿只在能看到全部涉及公司的品牌范围显示 |
| `companyShortcuts.getCompanyShortcuts(store, { session, group })` | 返回本机当前目录的 `pinned`、`recent` 公司 ID。实际打开公司页后用 `updateCompanyShortcuts(store, { session, companyID, action })`，支持 `visit / pin / unpin / forget`。最近去重保留五家。写入成功后由调用方重新查询。旧路由的全局最近访问不自动迁入 |
| `globalSearch.searchWorkspace(store, { session, group, query, kinds, limit })` | 公司、人员、中介、现行文件和当期申报统一搜索。支持简繁、全半角和跨字段多词匹配。`total` 截断前计数，`hits` 默认 30 条、最多 100 条。按 `kind` 与 `id` 定位，用 `sameName`、`subtitle` 和 `matchedFields` 辅助区分。品牌范围只列关联人员、对应中介、该品牌的公司档案与申报。个人文件只参与全局检索。不读原件或检索正文和内部备注。可在空闲时调用 `prepareWorkspaceSearch(store, { session, group })` 预建索引 |
| `globalSearch.resolveSearchTarget(store, hit, action)` | 默认 `open` 打开详情。公司另有 `filings / missing / packet / structure`。返回目标，不触发业务写入。显式复制用 `await copySearchValue(store, hit, field)`，支持显示标题、非空公司注册编号。遇到 `changed`、`notFound` 时重查。`copiedPrevious` 表示写入剪贴板后来源已变化 |

### 第九批 · 从搜索打开申报

`SearchKind` 新增 `"filing"`，沿用全局检索的范围和计数。查询 `kinds: ["filing"]` 可只取申报。不传 `kinds` 时默认包含。匹配事项名、当地名称、公司名、别名与曾用名，相关性相同时按实际截止日排序。只返回当前未办结事项，周期申报取当期，同日同类变更逐件保留。键有歧义时排除该项。

- 命中结果的 `id` 和 `key` 都是完整事项键。`ownerKey` 为 `company:<公司 ID>`，`title` 为事项名，`subtitle` 包含公司与实际截止日。只可复制标题。公司结果的动作 `filings` 仍用于打开该公司的申报列表。
- 打开前调用 `resolveSearchTarget(store, hit, "open")`。成功后把 `target.key` 交给 `router.openDue`。目标为 `{ kind: "filing", key }`。改期或显示字段变化返回 `changed`，办结、移出品牌或不再生成时返回 `notFound`，不替换成下一期。更换品牌后须重新查询。
- Claude 接线时移除 `v6search.ts` 的额外申报扫描，保留各分类原有条数上限。按第二轮约定，⌘K 全局搜索传 `group: null`，不跟随总览的品牌筛选。仅在明确限定品牌的入口传入品牌 ID。先在 `V6Search.tsx` 处理申报动作，避免落入文件分支。起草前同样复核目标，再用完整键重新查询联系人和进度。

### 第九批 · 日历前进和后退

`NavLocation.calendar` 为可选的 `CalendarView`，只存于本次档案会话。以下是 `state/router.ts` 和 `state/calendarView.ts` 的接线顺序。

1. **绑定**　主界面在档案载入和会话更换时调用 `router.syncNavigationSession(store.filingSession)`。页面捕获当时的 `session` 和 `router.navigationID`。将导航编号用作日历组件的 React key，使日历内显式跳转也能重新初始化。切勿在旧回调里重新读取这两个标识。
2. **保存**　筛选、多选、当前选择或列表滚动变化时，在离开之前调用 `router.saveCalendarView(session, navigationID, { filters, key, picked, scroll, status, originalFilters })`。`picked` 为完整键数组，`scroll` 为列表的 `scrollTop`，`status` 为 `"" | "todo" | "followUp" | "waiting"`。若临时放宽了条件，把原筛选存在 `originalFilters`。只记普通视角时省略此项。该方法同时更新当前事项，返回 `false` 表示页面或会话已失效。不要等到卸载才保存。
3. **往返**　用 `router.back()`、`router.forward()` 移动，通过 `backTarget`、`forwardTarget` 判断入口状态。历史最多 20 层。普通选行不增加层数，显式跳转其他事项或其他页面才入栈。后退后打开新目标会清空前进记录。侧栏 `go()` 和切换档案清空两侧历史。
4. **复核**　若 `router.calendarView` 有值，调用 `restoreCalendarView(store, { session, view })`。返回 `ready` 后使用返回的 `view` 并同步回路由，列表渲染后恢复内部滚动。外层页面滚动由 Router 处理。`removedPicked` 是本次移出的多选项。`unavailableKey` 非空时保留未选中状态，禁止自动选首行。临时目标失效会恢复原筛选。遇到 `invalidScope` 停止恢复并提示重新选范围，遇到 `sessionMismatch` 或 `unavailable` 暂停处理。
5. **新入口**　没有历史视角时处理 `dueCompanyScope` 或通过 `resolveFilingTarget` 定位本次指定的事项。前进与后退按钮、快捷键和列表滚动由界面接入。无需持久化到共享数据或本机偏好。

## 注册地址变更

公司页和变更向导后续可共用 `store.previewAddressChange({ session, companyID, mode, address, effectiveOn, evidenceDocumentID })`。使用打开编辑器时保存的 `store.filingSession`。现有页面尚未绑定这个入口。

| 操作 | 保存效果 |
|---|---|
| `fill` 首次补填 | 仅限原地址为空。保留一条带 `correction: true` 的记录，不生成申报、不标记文件 |
| `correction` 更正 | 修正现有地址，和补填采用相同的历史记录规则 |
| `formal` 正式变更 | 需要有效的生效日。预览和实际申报共用 `eventDeadlines`，考虑公司状态、追踪起点、适用规则、公司覆盖和周末调整。若在未来生效，按现有规则先记录历史、生成申报并标记文件，生效日再替换地址 |

预览只读。返回 `ready` 后，使用 `preview` 中的当前地址、生效前地址、预约变更、申报键与日期、依据和受影响文件。文件只取本公司直接持有的当前版本，`needsUpdate` 为真表示原先已经标记。无效输入、档案切换和暂不可用分别返回 `invalid`、`sessionMismatch` 和 `unavailable`。

提交前若用户调整了输入，应重新预览。用户确认后调用这次结果的 `await result.confirm()`。提交会重新检查来源和同一组业务结果，只有 `saved` 才表示已保存。返回 `conflict` 时重新核对，`externalChange` 表示磁盘上的相关集合已变化，先处理同步差异。保存中断且回滚成功时返回 `saveFailed`，可重试。若返回 `recoveryRequired`，暂停写入，先检查档案和备份，再显式重新载入。

### 第七批 · 按变更标识撤销

保存成功后的 `await saved.undo()` 仍适用于原会话。重启或重载后，从当前档案历史中重新获取记录和当前会话，使用 `await store.undoAddressChange({ session, changeID: change.id })`。请在展示撤销选项时保留这个会话值，避免将旧选择带入其他档案。

- **范围**　通过 `previewAddressChange` 预览并确认后保存的新记录带有可选的 `addressUndo`。历史记录缺少此字段时不要显示可撤销状态。旧页面直接调用 `editCompanyField` 或 `recordStructuredChange` 的记录没有该依据。不从摘要提取旧地址。
- **效果**　成功返回 `undone`，移除该笔记录及其动态生成的未操作申报。只恢复本次改动的地址和本次新增的文件标记。未生效预约仅取消其计划及相关影响。已生效预约使用实际生效时的地址前值。同日预约按录入顺序生效。历史中涉及本次改动集合的旧撤销快照失效，保留无关集合的撤销步骤。
- **冲突**　`store.undoAddressChange({ session, changeID })` 和 `saved.undo()` 共用 `UndoAddressChangeResult`。当 `kind === "conflict"` 时，必有 `reason`，不会撤销本次变更。地址预览的 `confirm()` 仍使用原有返回格式。

| `reason` | 触发条件 | 建议界面处理 |
|---|---|---|
| `filingHandled` | 关联申报已有办理记录，包括交办、办结、备注或改期。仅自动生成且从未操作的事项不阻止撤销 | 显示「关联申报已有办理记录」，提供「另记更正」入口，保留申报历史 |
| `addressChanged` | 同一家公司已有后续改址、更正或预约，或已生效地址与可靠记录不符。后来改回相同地址也需按顺序处理 | 提示查看后续地址记录，再决定是否另记更正 |
| `missingEvidence` | 缺少可靠撤销依据，例如旧记录缺少 `addressUndo`、标识有歧义、文件记录已改变、更新标记被共用，或写入期间原快照失效 | 提示重新载入并核对历史。这里的依据指安全恢复所需的信息，无需用户为此补传证明文件 |

先检查变更和公司标识是否唯一。确认目标后若多项条件同时成立，优先提示关联申报已有办理记录，再检查后续地址记录。文件按标记后的记录内容核对，跨系统恢复导致记录路径改变也可能阻止撤销。`sessionMismatch`、`unavailable`、`externalChange`、`saveFailed`、`recoveryRequired` 仍分别处理，不能用这三个原因替代。

以上保护适用于单个 Store 的串行保存。外部变化按文件修改时间识别，关联依据核查归属、版本和文件元数据。未对原件逐字节验证，也不保证跨设备同时写入或进程意外退出时的原子性。

## 准备外发文件包

业务入口是 `src/services/packetPlan.ts` 的 `preparePacketExport`。当前页面仍直接调用旧的 `buildPacket`，编辑水印时还会自动写回模板。联调时请移除这段延迟保存，让公司页与快捷键打开同一份准备流程。全部档案导出 `exportAll` 单独保留。

1. **准备**　调用 `await preparePacketExport(store, { session, companyID, templateID, recipient, watermark }, signal)`。保留打开时的 `store.filingSession`。省略水印设置时读取用途默认值。临时增选、排除、主动放入不符合时效要求的材料分别用 `extraDocumentIDs`、`excludeDocumentIDs`、`includeDocumentIDs`。只可增选本公司现行文件。个人证件限模板所列在任董事的护照。
2. **审阅**　`ready` 返回只读的 `preview` 和两项操作。显示接收方、`files` 中的实际水印文字、清除信息计划、签名标记、例外和缺件原因。`skipped` 是不适用的类别。修改输入后重新准备，旧确认不能沿用。默认保留签名。若要修改带签名的副本，传入 `markSignedDocumentIDs` 重新审阅并确认签名失效。加密 PDF 只可原样放入。签名与加密标记用现有字节扫描识别，未验证证书或签名有效性。
3. **对比**　可用 `compareWithRecordID` 指定历史记录。预览的 `comparison` 按文件 ID 列出预计增减、源内容变化、处理标记变化和接收方变化。生成后可用 `src/domain/packetHistory.ts` 的 `comparePacketHistory(previous, current)` 核对两次实际结果。比较限同一公司与用途，旧记录缺明细时返回 `unavailable`。处理标记不包含水印具体文字和排版，不能据此认定成品相同。对比不会自动排除未变化的文件。
4. **生成**　调用 `await plan.generate({ acknowledged, outDir, outName, signal, onProgress, onItem })`。只把用户已核对的 `preview.risks` 标识放进 `acknowledged`，包括部分包、个人证件、时效例外、签名失效、未加水印和未清除信息。`needsReview` 返回仍待确认的项。默认输出到档案的文件包目录，重名自动另取文件名。只有 `generated` 表示 ZIP 与导出记录均已保存，`result.recordID` 可定位该记录。用户另行确认实际发送后再调用 `store.markPacketSent(recordID)`。
5. **保存默认值**　仅在用户明确选择时调用 `await plan.saveDefaults({ watermark: true, addCategories })`。可分别选择水印设置或 `preview.extraCategories` 中的类别，保留原模板的水印跳过项。本次接收方、选件 ID 和处理例外不会自动写入模板。自定义水印文字属于设置。修改模板后应重新准备。若返回 `saveFailed`，内存中已有改动，先用 `store.retrySave()` 处理。

| 返回状态 | 联调处理 |
|---|---|
| `invalid`、`sourceMismatch` | 展示输入问题。已有归档摘要与实读原件不符时，按返回的文件 ID 核查原件与归档版本 |
| `changed`、`sessionMismatch`、`unavailable` | 资料、原件内容、日期或档案会话已变化，或存在未保存内容及外部同步差异。先核对当前档案，再准备新计划 |
| `processingFailed` | 尚未写出文件。逐项展示 `failures`，用清单项 ID 传入 `failed`，值为 `"omit"` 或 `"asis"`，带上原审阅确认重试。未明确选择时不能原样放行 |
| `empty`、`busy`、`alreadyGenerated` | 没有可放入的材料、正在处理、此计划已生成。不能重复出包 |
| `cancelled`、`failed`、`cleanupFailed` | 取消或失败后可核对并重试。清理失败时显示 `path`，先核查残留文件 |
| `historyUnconfirmed` | ZIP 已写出，显示 `path`，不要再生成。若当前会话的 `store.unsaved` 包含 `sends`，可重试保存。若发生外部改写或会话切换，先核查原档案和导出记录 |

审阅在当前会话的内存中完成，原样导出也核对实际读取的 SHA-256。新入口只给实际纳入的材料写可选的 `SendRecord.materials`，包含文件 ID、源摘要、处理标记和例外。原有记录仍包含接收方、输出位置和水印摘要。ZIP 与记录分开写入。外部变动按集合文件的修改时间检查，不保证跨设备同时写入或进程退出时的原子性。尚未接入页面、跨重启恢复或自动生成增量包。

## 第一批联调

主流程为「总览 → 乙公司申报 → 编辑邮件 → 核对公司 → 返回 → 记录联系」。从两家同法域公司、两项同名申报开始，用虚构数据暴露选错对象和丢失草稿的风险。同步核对地址变更与文件包两个敏感入口。

| 操作 | 业务层约束 | Claude 需设计的状态 |
|---|---|---|
| 从外部打开一条申报 | 先在当前工作区按完整键查找，再应用可兼容的筛选。区分当期待办、已完成、非当前期、未找到和工作区不匹配。记录原筛选，绝不以首行替代点选目标 | 可见目标与临时筛选说明、返回原视角、无法打开时的退路 |
| 编辑及恢复邮件 | 按工作区、完整事项键和草稿类别隔离。保存原始生成依据与手工正文。恢复时复核日期、联系人、模板及对象。数据不匹配时保留原文，等待确认 | 编辑中、仅本次会话保留、已持久保存、保存失败、需复核、源事项已失效 |
| 复制、确认已联系、完成 | 复制只产生剪贴板结果，确认后再记联系事件。跟进记录与申报完成各自独立。批量联络按实际经办人分组，未指定或混合收件人不得静默归并 | 确认发送、下次跟进、回执、撤销、部分事项已改变 |
| 更新公司地址 | 补填、更正和正式变更分流。正式变更先预览生效日、触发的规则及受影响文件，再按相同输入提交。更正不触发变更申报 | 展示更正与正式变更的影响、依据、未来生效和撤销 |
| 准备文件包 | 按钮和快捷键触发同一命令，全部档案导出独立。以模板创建一次性计划，显式保存才更新模板。生成前复核文件版本、接收方、原样文件和清除信息例外 | 本次修改、模板已改、来源变动、生成部分包、取消和重试 |

## 代码边界

沿用现有 Electron、React、TypeScript 和本地文件，不引入远程服务。下表的路径相对 `desktop/`。

| 层次 | 主要职责 | 负责方 |
|---|---|---|
| `src/screens/`、`src/ui/` | 渲染、事件绑定、窗口适配、焦点、无障碍、交互测试 | Claude |
| `src/state/router.ts`、`src/main.tsx` 中的全局命令 | 路由目标、返回快照、快捷键映射，向界面提供统一的动作与提示依据 | Codex，涉及界面挂载时先与 Claude 协调 |
| `src/state/` | 按用例拆分查询和写入，复用 Store 的订阅、撤销和保存队列，避免每个页面各自写入 JSON | Codex |
| `src/domain/` | 纯函数计算日期、经办方、材料状态、持股链和比较结果。时间由调用方传入，计算与显示分离 | Codex |
| `src/services/`、`src/platform/`、`electron/` | 文件、备份、通知、日历、平台能力和受限的进程间调用。内存实现用于样例和测试 | Codex |

每个共享文件同一轮只有一位主写人。`hooks.ts`、`Shell.tsx` 和表单组件由 Claude 接线。当前 `Query.tsx`、`Due.tsx`、`Packet.tsx` 内的业务判断逐项迁出，Codex 先交付独立模块及模拟数据，Claude 再替换组件内逻辑。共享类型采用 TypeScript 判别联合，先交付首个场景的类型、成功与异常样例和测试，再扩展下个场景。

## 身份、状态与写入

- **事项身份**　沿用 `domain/engine.ts` 的完整事项键。周期事项使用规则、公司、原始截止日，事件项还包含变更 ID。人工改期不改键。换证、跨期或规则重算可能产生新键，不得只凭同公司同规则继承旧草稿。当前 `openObligations` 对每个周期规则只列最早未完成项，定位和历史查询还需核对全量记录。
- **业务历史**　保留旧版 `pending / drafted / handedOff / waiting / done` 数据和日志。界面可只显示未完成与已完成。原有 `Store.draft` 会改交办状态，不能用于自动保存。旧版催办日志可能只表示复制，不能据此补写确认发送。经办方依次取事项指定、规则指定、公司默认，提醒和表格使用同一结果。
- **工作区**　本机视角包括筛选、滚动、股权图日期与缩放。拟对每个工作区使用持久标识，打开、切换与恢复时更新会话代次，旧异步任务禁止写进新会话。5.6.1 以路径区分导入草稿，同一路径恢复备份时须再核对来源。不要把路径当作跨设备永久标识。
- **隐私**　邮件正文、收件人和导出计划默认按本机私有草稿设计。邮件与消息草稿按本机安全存储返回值显示是否已落盘，导出计划仍只在内存保留。界面视角不写进共享业务集合。日志只记录必要标识和结果，不记录正文或原件内容。
- **提交**　预览记录参与计算的对象及修订依据。执行时重新检查工作区、目标和版本，冲突返回可恢复结果。新增批量操作区分已成功、待确认和失败行，重试不重复归档。关键写入等待实际保存成功再报告，撤销限定本次修改。现有串行队列和补偿回滚不保证跨设备原子性。同步盘发现分歧应暂停覆盖并保留两份，离线并发仍需双端验证。

## 后续功能的可复用能力

| 场景 | 设计原则 |
|---|---|
| 总览与搜索 | 共用范围、对象引用、排序和跳转目标。计数点击后与列表一致。分开显示已归档、缺件、过期和源文件不可用。复制动作不进入编辑或写入业务数据 |
| 批量导入 | 使用批次与行标识。确认类型和归属分开，部分提交保留未提交行、已编辑字段及新公司引用关系 |
| 文件包对比 | 新导出保留实际纳入的文件标识、版本依据、用途、处理结果及原样原因。旧版 `SendRecord` 通常只有摘要，缺历史明细时返回无法比较。导出与已发送分开 |
| 股权与历史 | 复用 `domain/graph.ts` 和 `domain/engine.ts`，对两个日期分别计算后按身份比较。标出代持、依据不足及未知起始日期，保留视角以便回查 |

## 升级与回退方案

5.6.1 的数据目录标记与备份格式均为 1，配置导出版本为 1，模板库版本为 4。分别管理这些版本号。先保留现有存储，等新增持久字段明确后再决策是否提升格式版本。

1. **只读预检**　单独读取标记、模板和必要集合，检查结构、引用、文件可用性、空间和同步状态。不要调用现有 `Store.load()` 做只读探测，它可能创建目录、升级模板、设置主设备或应用到期变更。遇到未知高版本、损坏或未同步完成时保留原件。
2. **隔离转换**　若需要不兼容的升级，要求旧客户端停止写入。先保留可恢复的完整副本，在独立目录转换，隔离版本偏好与自动备份目标。旧客户端已打开时可能继续写，单改 `charter.json` 不足以防止覆盖。不得让迁移前副本参与自动轮换。
3. **校验后切换**　复查源数据是否变化，核对数量、ID、关系、回执、文件内容、模板、日志及提醒归属。转换可重试，验证通过才切换。失败继续使用原目录，禁止混用两个版本写同一目录。若新版本已录入数据，回退前另存新增内容并说明差异。
4. **恢复兼容**　覆盖旧版明文与加密备份、Mac 与 Windows 名称差异、路径冲突和中断。现有日常快照通常不含全部原件，完整备份也不承诺包含已生成的外发 ZIP 或本机偏好。若增加集合，同步审查读取、持久化、变更检测、快照、备份校验、恢复、清空与撤销。

### 第六批 · 整包恢复

继续使用 `services/backup.ts` 的 `readBackup`、`diffBackup`、`restoreBackup`。备份格式保持 1。备份损坏清单仍按 ZIP 内的原名显示。调用方只在用户确认后恢复，错误通过 `store.errorMessage` 报告。

- **写入前**　`services/restorePlan.ts` 读取记录和模板，核对 ZIP 原始路径、各集合的副本位置及废纸篓原路径。仅忽略已识别的 Finder 辅助文件，包括 `__MACOSX` 内的 AppleDouble 文件和已知位置的 `.DS_Store`。未知根目录、被规范化的异常路径、控制文件重名和越界记录会阻止恢复。预检期间改动档案或切换会话，旧任务停止。
- **跨系统命名**　`domain/restoreNames.ts` 按目录分配文件名。Windows 替换禁用字符，规避设备保留名，去掉段尾的空格和点。Mac 和 Windows 上遇到同名时预留合法原名，其余加序号。新归档沿用相同的 Windows 目录规则。旧版记录中的 `Ltd.` 目录若在 ZIP 中已经去尾点，且文件可唯一对应，则按磁盘名关联。公司名称、原始文件名、导入来源、备注和历史外发地址保持原文。
- **废纸篓**　即使已移走的文件在 ZIP 中没有原位置，也把 `originalPath`、嵌套文档或待整理记录与实际副本一起规划。还原时重新检查是否被占用。只在确认副本不存在时清理失去关联的队列和废纸篓记录。
- **写入中断**　`services/restoreWriter.ts` 先创建“恢复备份前”快照，保留被覆盖的原件，写入前复核目标文件状态。遇到写入或首次读档失败，会按逆序放回旧文件、移除这次新增的文件并重新载入。回滚或重载失败时暂停保存，保留错误与快照。原会话的本机草稿仍按整包替换规则清理，不属于快照内容。

这些测试使用真实 ZIP 和内存文件系统。回滚依赖运行中的进程，无法保证断电、强制退出或多个进程同时写入时自动恢复。仍需在真实 Windows 与 macOS 上复核文件系统行为、加密备份往返和同步盘冲突。

## 第八批 · 按行归档导入草稿

后端入口为 `src/state/importBatch.ts`。现有导入页仍用旧的整批流程。新流程由页面显式选行，未连接前端，也不修改共享档案格式。

1. **保存**　进入导入时保留 `store.filingSession`。编辑后用 `store.savePendingImport(draft)` 保存。返回 `false` 时检查当前会话与本机存储，不能显示已保存。本机偏好按数据目录区分，核对设备与档案创建标记，导入路径和识别结果不进入共享草稿。旧草稿可读取。只剩未识别或排除的行也会保留。整包恢复失败并回到原档案时保留原导入草稿，成功替换或清空后移除。
2. **预览**　调用 `await prepareImportBatch(store, { session })`。返回 `ready` 时按 `batchID` 和 `rows[].id` 对应原行。每行的 `state` 为 `ready`、`review` 或 `excluded`，`issues` 列出原因。类型和归属分别确认。对其余条件已满足的材料，读取源文件并计算内容摘要。其他结果为 `empty`、`unavailable`、`sessionMismatch`、`invalidScope` 或 `conflict`。修改后重新预览。
3. **确认**　调用本次预览的 `await plan.confirm(rowIDs)`。仅接受非空且不重复的可提交行标识。按草稿顺序处理文件版本。创建快照，复制后复核摘要，将文件记录、选中行需要的新公司与品牌关联、待整理移除、补件收讫放进同一次保存，回读本机草稿后才报告成功。原件不动。
4. **继续**　`saved` 返回 `archived: [{ rowID, documentID }]`、`createdCompanyIDs` 和余行数 `remaining`。从 `store.pendingImport` 重新读取剩余内容，同一新公司的余行已换成正式公司 ID。不要再清空草稿、回写旧表、调用 `closeRequests` 或重复添加品牌。最后一行提交后才自动清空。

| 确认结果 | 页面处理 |
|---|---|
| `invalidSelection` | 选择为空、重复、未知或包含待核对行，整组选中项均未提交 |
| `conflict`、`sessionMismatch`、`unavailable` | 编辑或会话已变，或档案正在处理其他任务。按当前会话复核 |
| `sourceChanged`、`externalChange` | 原件内容或磁盘档案已变化，检查原件或同步结果，再重新预览 |
| `saveFailed`、`draftSaveFailed` | 检查文件、数据目录或本机存储，排除问题后重试 |
| `recoveryRequired` | 部分记录无法回滚。暂停保存，保留可能已被引用的副本，检查档案和快照 |

文档 ID 在本机预留。重复确认、旧预览及已归档或已进废纸篓的文档不能重复提交。成功后清除可能覆盖本批记录或其引用的旧撤销步骤，暂未提供分批撤销。导入草稿使用原有本机偏好，未接入邮件正文的系统安全存储。快照与运行中回滚不能保证断电恢复或多进程并发写入安全。

## 联调与验证

在 `desktop/` 运行下列检查，顺序执行以减少 PDF 测试的资源竞争。

```sh
npm test -- src/test/v6-baseline.test.ts src/test/archivePreflight.test.ts src/test/filing{Target,FollowUp,Contacts,Confirmation,Text,Drafts}.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/{workbench,workQueue,companyShortcuts,globalSearch,workspaceSearch,workspacePerf,draftStorage,filingDraftText}.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/{filingSearch,calendarHistory,calendarView}.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/address{Change,Undo}.test.ts src/test/eventDeadlines.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/packet{Selection,Plan,Protection,Recovery,Output,History}.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/{backupLifecycle,backupMetadata,backupPlan,backupRollback,restoreNames,fullbackup,v561-backup-crossos}.test.ts --maxWorkers=2 --minWorkers=1
npm test -- src/test/import{Review,Batch,Rollback,Safety}.test.ts src/test/inbox-intake.test.ts --maxWorkers=2 --minWorkers=1
./node_modules/.bin/tsc --noEmit
npm test -- --maxWorkers=2 --minWorkers=1
```

`src/test/fixtures/charter-5.6.1-v1.json` 是手工构造的精简虚构格式 1 备份内容。测试以 JSZip 在内存中组装，独立于当前导出器，验证旧回执、发送记录、自定义模板、改期、跟进、撤销及同日多次变更。另用内置模板和完整示例档案检查预检结果和只读约束。尚未验证真实档案迁移、系统通知投递和跨设备同步。

已核对 Claude 第二轮更新报告和 `v6/frontend@3fc05f5` 的接口调用。联系补录已接入 `contactedOn`、`contactID` 和 `invalid` 处理。申报搜索、日历历史和按变更 ID 撤销的原因已提供后端接口，待前端接线。准备文件包快捷键由界面注册。真实系统安全存储和双端同步仍待验证。跨品牌合写与多件邮件格式仍需产品确认。交接时分别列明云端工作区分支与 SHA、远程分支与 SHA、推送状态、测试结果和未覆盖平台。
