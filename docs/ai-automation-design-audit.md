# AI Automation：确认设计、实现依赖与交付差异总表

> 本轮是设计恢复与静态对照，不是新的功能实现，也不是完成声明。
> 以 Demo / Overview 为设计依据，不用当前代码反向删减需求。仅新增本文档；不修改个人数据、配置、生产代码，不调用真实 AI / Agent。

## 1. 基准、证据与判定规则

### 1.1 设计来源

| 来源 | 用途 | 注意事项 |
| --- | --- | --- |
| `docs/prototypes/ai-automation-demo.md:15–28` | 已整理的 agreed behavior | 核心功能与边界基准 |
| `docs/prototypes/ai-automation-demo.html`、`.mjs` | 实际页面、配置布局、交互、模拟调用 | 不只对照文字；特别是 `.mjs:250–260` 的配置页 |
| `docs/prototypes/ai-automation-overview.html:24–72` | 八部分功能、存储、模块、API、验收 | 标为 Proposed 的内容是设计目标，不代表当时已发布 |
| `docs/prototypes/ai-inbox-closed-loop-prototype.html`、`docs/ai-inbox.md:36–224` | 原 Inbox launcher、预加载审阅、处理闭环 | 旧稳定 key、旧开关、独立 Prepare with AI 等不能覆盖后来确认的设计 |
| `CONTEXT.md` | 任务、Today、计划、运行、结果采纳的域边界 | `kanban.result.v2` 与当前代码优先于旧说明中的 v1 |
| `docs/task-ai-enrichment.md`、`docs/today-planner.md`、`docs/today-agent-launch.md` | 被复用功能的 UI、Prompt、数据和安全契约 | 有旧段落；新自动化设计覆盖旧“绝不自动写入”的描述，但不取消既有写入安全检查 |
| 本会话保留的确认摘要 | 独立执行通知、查看定位与短暂高亮 | 属于后续确认；Demo 未模拟它们，不应因此删掉 |

**完整性限制：**这里只能核验当前可读取的设计文件与保留的会话摘要，不能保证此前未保存、已压缩丢失的每一句讨论都已恢复。以下是有证据的统一基线，不冒充完整历史逐字记录。缺少明确契约的地方标注“待补契约”，不擅自发明功能。

### 1.2 判定

- **已有接线**：找到了生产路径，不等于完整验收通过。
- **偏差 / 缺失**：设计和代码存在可定位的差异。
- **待验证**：必须用隔离数据验证端到端或视觉行为，不能靠函数存在或测试总数判定完成。
- **待补契约**：设计目标清楚，但输入、输出或失败语义尚未被准确固定。
- Demo fixture 的启动开关、项目和示例数值不自动成为生产默认值；生产默认关闭自动化和写权限的安全约定保留。

## 2. 应保留的 UI 与交互

| ID | 确认目标 | 当前情况 / 依赖 | 交付与验收 |
| --- | --- | --- | --- |
| UI-01 | Inbox 保留紧凑 launcher，不改成大型展开卡片 | `static/js/inbox.mjs` | 每行标题、简短 why/meta、一个主动作、处理菜单；行文字和点击目标一致 |
| UI-02 | 右上角 Refresh / Run details / Automation settings；刷新、History、齿轮图标，无关闭图标 | `inbox.mjs:508–511`；HTML | 图标、英文 tooltip / accessible name、键盘可用；旧关闭节点不存在，不只隐藏 |
| UI-03 | 手动刷新只对未处理建议确认 Cancel / Append / Replace unhandled | `pendingSuggestionCount()`；刷新流程 | 通知不计入；Cancel 无生成；成功后替换，失败保留旧队列 |
| UI-04 | 自动触发直接追加；不弹窗、不覆盖、不比较旧 AI 内容 | `inbox_automation.scan()` | 连续两轮相同内容仍新增；旧 Done / Remove 不抑制后续生成 |
| UI-05 | 设置显示在右工作区，保留 Inbox、项目导航和 Today | app 的 workspace wiring 已有 | 桌面与窄屏逐项对照；离开有未保存编辑须确认；不丢任务草稿 |
| UI-06 | Demo 设置三节：Automatic triggers / Suggestion types / Automatic execution | 生产改为 Triggers / Suggestions / Automatic execution | 标题和导航需按批准 Demo 恢复，不能仅保留“语义差不多”的三页 |
| UI-07 | 总开关 + 四个独立触发卡片 + 时间间隔 | 生产有字段，但为纵向普通 checkbox | 恢复 Demo 卡片层级、间距、分组、说明；不是“字段齐全即 UI 齐全” |
| UI-08 | Suggestion types 先 Project scope，再两列建议卡片 | 生产顺序相反、纵向布局 | 七类建议、选中状态、响应式和说明对齐 Demo |
| UI-09 | 项目 × 动作独立矩阵，无共享动作开关 | 生产有六列矩阵 | 每个格子独立保存、重开回显，正确命名项目和动作；窄屏横向可读 |
| UI-10 | Insight tasks 分组、生成与创建说明、source/fixed 路由 | 控件已有，完整分组和说明不齐 | 展示双重授权、旧建议保留目的地、Backlog、无隐式 Today/launch、无 fallback |
| UI-11 | 各节底部 Current draft 汇总 | **生产缺失**；Demo `.mjs:258` | 同时汇总启停、建议类型、各项目自动动作，切节仍保留草稿 |
| UI-12 | Save settings / Discard edits、未保存状态、底部固定操作区 | 生产有 Save / Discard changes，缺 Demo 对应 sticky 样式 | 成功才清 dirty；失败保留；Discard 恢复保存值；切页不自动保存 |
| UI-13 | 全英文界面、提示、错误、记录和复用弹窗 chrome | 局部英文已有，未做完整差异验收 | 内容保留既有按任务语言生成的契约；不能把英文 chrome 等同于强制翻译个人任务 |
| UI-14 | 现有 AI improve / Split / Today / Launch / Result review，预加载缓存，单弹窗层 | `app.mjs`、各 popup 已接线 | 打开已准备内容不再偷偷生成；离线可看；显式重新生成、失败保留 |
| UI-15 | stale / partial / failed 状态明确，不覆盖人工修改 | 旧 draft/split 有检查；新 Today 项有缺口 | 能区分未生成、准备好、过期、部分执行、失败；失败不冒充成功 |
| UI-16 | Run details 位于右上角，并显示七列 | 生产为 dialog，Demo 为右侧工作区页面 | **布局差异需保留在修复单**；不能只验收七个表头 |
| UI-17 | 已执行动作生成独立 view-only 通知 | `append_execution_notification()` 已有 | 不占未处理建议数；不与待采纳 Agent result 混为一项 |
| UI-18 | View task/subtasks/Today/run 打开已有界面并定位高亮 | `notification-focus.mjs`、app handlers | 实际目标可见；重复点击重启高亮；自动清除；reduced motion 静态高亮；脏草稿保护 |
| UI-19 | 失败通知 View details，不隐藏重试 / 执行 | 生产已有处理 | 未确认 launch 有 run 指针则进入原 Run detail；按钮仅查看 |
| UI-20 | Open / Done / Later / Ignored / Activity 处理闭环 | 旧 Inbox 已有 | Remove / Ignore 只处理当前条；Done 不是任务完成；新一轮内容不被旧状态抑制 |

**配置页直接差异：**`docs/prototypes/ai-automation-demo.mjs:250–260` 对照 `static/js/automation-settings.mjs:31–75`、`static/board.css:1805–1819`。缺的不只是 CSS：Current draft、完整解释、控件顺序、节名、Insight tasks 分组、sticky 操作区都应进入验收。

## 3. Actions 总目录：生成与执行必须分开

“建议类型”“实际执行动作”“查看动作”是三个概念。`launch_today` 与 `insights` 是新增类型，不能只在配置中加标签。

| ID / 建议类型 | 生成依赖及交付物 | 手动路径 | 自动动作与授权 | 当前差异 |
| --- | --- | --- | --- | --- |
| ACT-01 `draft` Improve task | task snapshot + related context + Prompt；字段 changes、before/after/reason/kind、questions/warnings | 已有 AI improve，选字段、可编辑、Apply | 源项目 `draft`；只自动应用允许的 wording/evidence；proposal 永远手审 | 生成/应用已接线，事件上下文与同任务多动作显示有缺口 |
| ACT-02 `split` Split task | 顶级父任务、定义/规模判断；summary/gaps/questions/subtasks；fingerprint | 已有 Plan subtasks，编辑/选择、确认创建 | 父任务项目 `split`；ready proposal 才创建 | 后端直接 callback 与原 subtasks API 契约需要一致性验收 |
| ACT-03 `today` Today planning | 全局容量 + 作用范围内候选 + Cares/信号；schema v2 plan | 已有 Today Planner `openWithPlan()`，选择 Add | 每个候选所属项目 `today`；只加授权且容量内候选 | 新拆项目缓存缺 stale 判定；局部快照不能改变全局容量 |
| ACT-04 `follow` Blocker and risk analysis | 阻塞/风险/依赖/历史证据；why now、next step、责任/决定/证据提示 | 查看任务；如产生字段建议，进入原审阅路径 | 没有单独自动提醒或自动修改状态权限 | **待补契约**：目前仅 scan enrichment，不是独立分析 artifact；不能称为完整深度分析功能 |
| ACT-05 `agent` Agent plans | 原 options、项目 repo/Agent 设置、模板/footer、精确 Prompt；冻结 plan/hashes | 原 Launch dialog，查看/编辑、prepare、Approve | 目标项目 `agent`；既有 Today、repo/base/worktree 和未知运行检查 | 已接线；需验收模板选取、完整 Prompt、错误以及与 launch_today 的区别 |
| ACT-06 `launch_today` Auto launch ready Today tasks | 扫描所有符合准备条件的 active Today 目标，独立冻结启动建议 | 无权限时仍留建议，打开原 Launch dialog | 目标项目 `launch_today`，不可由 `agent` 列代替；重复 active/unknown 不启动 | **缺失**：当前只在已授权时调用 launch；未授权/手动刷新没有独立 launch_today 准备路径 |
| ACT-07 `insights` Auto generate insights | AI grounded idea 或 run open question；来源任务/run/证据 + 准备时目的地 | 原确认 / New task 界面，创建一个任务 | 全局 create 开关 **且目的地项目** `insights` | 已有生成/创建，但 provenance、旧 ledger 混入、无信号时生成和目的地定位有缺口 |
| ACT-08 Agent result（事件内容，非自动执行列） | 已有 parsed `kanban.result.v2/v1`、原始 report、运行 pointer | 原 Result review：全部/部分 Adopt 或 Dismiss | **始终手动**，任何矩阵都不能授权自动采纳 | ledger-only scheduler 不主动取得外部最新结果；GET 又重建 run rows，需端到端核验 |
| ACT-09 execution notification（执行交付物） | 真实字段数、子任务 IDs、Today IDs、created task/run、失败详情 | View task/subtasks/Today/run/details | 不执行、不再次确认 | 已有；历史记录不可依赖通知仍在保留列表里 |
| ACT-10 navigation / process | Task/Gantt/Cares/Today/Run 原界面；Ignore/Later/Restore/Done | 既有接口 | 不产生新工作流动作 | 保留既有功能，但不要把导航成功记成任务完成 |

### 3.1 容易丢掉的产品边界

- Apply task suggestions 不是自动批准新需求；class/Decide 不可由 Agent 提案。
- Create subtasks 不是父子状态自动同步；子任务是普通独立任务。
- Add to Today 不是进入 In progress；Today 为任务引用和工时。
- Launch Agent 不是任务执行完成；准备 plan 不是创建 worktree / 启动。
- Launch ready Today tasks 是独立生成/执行类型，不是 `agent` 的 UI 别名。
- Generate insights 不等于 Create task；创建不等于加入 Today / launch。
- Agent 返回结果不等于 Adopt；报告无有效结构块仍可查看，但不可假装有可采纳内容。

## 4. 触发器与计算路径

| 触发 | 设置/请求 | 分析范围 | 执行规则 | 持久化交付 |
| --- | --- | --- | --- | --- |
| 手动 Refresh | `{mode: "append" | "replace"}` | 所选项目或所有项目 | 仅生成，不自动写入，即使矩阵允许 | 新建议、各动作生成结果、生成记录；成功才替换未处理项 |
| App startup | automation + startup | 配置项目范围 | 新轮追加，按独立矩阵执行 | trigger=startup、真实目标、结果 |
| Time interval | automation + interval + minutes | 配置项目范围 | 进程内周期触发，追加；不重启续跑 | trigger=interval、生成/执行记录 |
| Task change | automation + task_change | 直接任务；子任务只允许父/同父兄弟作为上下文，不能全项目重扫 | 仅直接目标动作；扩展 family 动作若以后启用需保存各实际 target | trigger=changes、task ID、结果 |
| Agent result | automation + agent_result | 该 run 的直接任务及许可上下文 | 追加关联内容，不自动采纳；其他被授权动作不得扩大范围 | trigger=results、source run/task、待审结果 |

```text
保存设置 → 私有 settings → scheduler / manual refresh
                            ↓
                     冻结本轮配置与目标
                            ↓
                信号 / 成熟度 / 作用范围 / AI 输入
                            ↓
          draft / split / Today / Agent plan / launch_today / insight
                            ↓
              追加建议 + 持久化本轮生成记录
                            ↓
    manual → 留待审阅       automatic → 重新检查当前启停与对应权限
                                             ↓
                                  既有写入 / launch seam
                                             ↓
                              实际结果记录 + 独立查看通知
```

### 4.1 当前 scheduler 不可直接认定完整

代码位置：`main.py:1669–1687`、`inbox_automation.py:235–277`。

- 实现采用 15 秒 observation，不是 task mutation 的事件回调；连续多次修改可能合并成一次观察。这个差异需说明，不可称“每次写入都会触发”。
- 同一初始 tick 可以同时 startup + interval；测试明确期待两轮（`tests/test_inbox_automation.py:154–166`）。这不是 AI 内容去重问题，但首轮 interval 时机没有与设计准确核对。
- scheduler 在长 scan 期间不继续观察；最后重建任务 baseline，会把期间发生的人工修改一起吞入 baseline，而不只是排除自己的自动写入。**静态风险，需隔离复现。**
- Agent result 只读 `list_run_records()` 中已持久化的 final_state；外部 live 查询/收集在原 `list_runs(..., Runner())` 路径。不能保证不打开运行页时也能自动感知完成。
- 只传 task_id，没有把触发 run_id 传到 scan；同任务多 run 结果时不能精确说明“本轮因哪个 run 返回而触发”。
- 目前只生成直接任务，不生成父/兄弟动作。设计允许 family 边界，不要求每次都扩展；**不能将未实现可选扩展误报为必须全家扫描**。

## 5. API 与功能依赖表

下表区分“浏览器 HTTP 接口”和“后端内部复用函数”。自动路径不应为了形式一致向自己发 HTTP，但必须复用相同验证、事务和结果语义。

| 功能 | HTTP API | 内部依赖 / UI | 返回及写入边界 |
| --- | --- | --- | --- |
| Inbox 投影 | `GET /api/inbox` | `inbox_projection()` → `project_state()`；Inbox UI | metadata/projection，不能当 complete board state 发布；目前 GET 会更新私有 ledger reminders |
| 保存配置 | `PUT /api/inbox/settings` | `validate_settings_update()`、项目 ID 检查、`update_settings()` | 私有设置和 audit；失败保留 UI 草稿；不写 board |
| 新轮生成 | `POST /api/inbox/refresh` | simplified `scan()`；兼容分支 legacy `run_scan()` | 新 mode 请求走新路径；manual 绝不调用自动 writes；错误文本应包含 mode |
| 取消生成 | `POST /api/inbox/scan/cancel`、`/items/{id}/cancel`、`/runs/{id}/cancel` | `execute_job()` / registry | 取消本次，保留旧内容；不是 restart/terminal resumption |
| 当前条处理 | `POST /api/inbox/items/{id}/ignore|snooze|restore|complete` | state/audit；原弹窗完成 callback | 只更新提醒；complete 本身不证明 board 执行，应在原操作成功后调用 |
| 字段生成/预览 | `POST /api/ai/task-improve`、`/api/ai/prompt-preview`；Inbox `/items/{id}/draft` | `EnrichmentService.improve_task()`、既有 prompt 配置、`openTaskResult()` | 生成字段 changes；只读 board，私有缓存 |
| 应用字段 | `PATCH /api/tasks/{id}`；Inbox `/items/{id}/apply-draft` | 原记录 PATCH；`apply_inbox_draft_to_board()`、`update_state()` | complete board state；before 冲突、allowlist、正常历史与 agreement/scope tracking |
| 拆分生成 | `POST /api/ai/subtask-plan`；Inbox `/items/{id}/prepare-split` | `generate_split_job()`、原 subtask service、`openWithResult()` | split proposal；fingerprint / status / gaps |
| 创建子任务 | `POST /api/tasks/{parent_id}/subtasks`；Inbox `/items/{id}/apply-split` | `append_new_task()`、`apply_inbox_split_to_board()` | complete board state；真实 created_ids；父级/阶段/重复标题检查 |
| Today 生成 | `POST /api/ai/today-plan`；Inbox `/api/inbox/today-plan/prepare` | `plan_today()`、`today_planner.scan_board()`、`openWithPlan()` | schema v2，读取全局容量；无 Today 写入 |
| Today 应用 | `POST /api/today-plan/apply` | `TodayPlanApply`、原 capacity / parent-child 验证 | complete board state；items/project_id/bandwidth，默认不 force / replace_related |
| Agent 可选项 | `GET /api/tasks/{id}/dispatch/options`、`GET /api/orca/agents` | 项目配置、模板、repo、installed Agents | 不启动；不丢 repo/agent/model/template/Prompt 选择 |
| Agent 准备 | `POST /api/tasks/{id}/dispatch/prepare`；Inbox `/items/{id}/prepare-plan` | `orca_dispatch.prepare_plan()`、原 Launch dialog | 冻结 plan_id / prompt_hash / input_hash；不创建 worktree |
| Agent 批准 | `POST /api/dispatch/plans/{id}/approve`；Inbox `/items/{id}/approve-plan` | `dispatch_plan()` | 既有 Today/worktree/base/active-unknown 守卫；ledger run，非 board state |
| Ready Today launch | 复用上述 prepare/approve，无需新增“平台式 launch API” | 独立 eligibility/preparation、matrix `launch_today` | 无权限也需有待审冻结计划；实际启动保存 run pointer |
| Agent 结果收集/查看 | `GET /api/dispatch/runs`、`GET /api/dispatch/runs/{id}` | `list_runs()`、live state、结果保存、原 Run detail | run metadata/report/parsed result；要接通自动 result 观察，而非仅有页面查询 |
| 结果采纳/拒绝 | `POST /api/dispatch/runs/{id}/adopt|dismiss` | `agent_results`、冲突/部分采纳、原 Result review | 人工选择；正常 board history + run decision；artifacts 存引用 |
| Insight 生成 | 目前复用 Inbox scan AI；没有独立 insight generation API | `enrich_items_with_ai()` + run open questions | 需固定“无现有信号仍能分析什么”、source/证据与 scoped generation 契约 |
| Insight 创建 | `POST /api/tasks` seam；Inbox `/items/{id}/create-task` | `create_task_job()`、`create_inbox_idea_task()`、`append_new_task()` | 一个 Backlog task；保留来源/目的地和真实 ID；无 Today/launch |
| 历史与 artifacts | `GET /api/history`、`GET /api/tasks/{id}/artifacts` | `createStore().history()`、`history_store`、Agent artifact store | 不把历史数组重新塞回 `/api/state`；不复制 Agent 文件正文 |
| Run details | 当前来自 `GET /api/inbox` 的 runs / items / activity | `inboxRunRows()` | 要持久化七列事实；不需要独立 job/reconciliation API |

补充：AI endpoint / model 设置在原 `GET/PUT /api/ai/settings`、`POST /api/ai/test` 等路径；Prompt 设置复用原配置接口，自动化设置不重复存 endpoint、凭证或模板。

## 6. 配置字段逐项接线

Demo 名称是界面设计模型；生产名称可不同，但必须明确映射，不能多套语义并存。

| Demo | 当前生产 | 消费者 | 核验点 |
| --- | --- | --- | --- |
| enabled | automation_enabled | scheduler / scan authorization | 总开关停止自动动作，manual 可用 |
| startup | startup_enabled | scheduler.tick | 启动时机，不因普通 GET 重新启动 |
| interval_enabled / interval | interval_enabled / scan_interval_minutes | scheduler.tick | 整数 1–1440；保存后的首次 interval 时机需明确 |
| changes | task_change_enabled | task fingerprint observation | 直接目标，不漏掉 scan 期间人工变更 |
| results | agent_result_enabled | local run observation | 接到新结果，不自动 adopt；保存 source run |
| modes | suggestion_types | scan filter/generators | 七类真实生成路径；不是只过滤 UI 标签 |
| scope | project_scope | scoped_state | all 或已有 project ID；event eligibility filter 不扩大范围 |
| auto_execution | auto_execution | authorize | 六类 action IDs 独立；执行前读当前权限 |
| auto_create_insights | auto_create_insight_tasks | creation gate | 全局开关 + 目的地权限，均在写前检查 |
| insights_destination | insights_destination | preparation | source/fixed；旧建议目的地冻结 |
| insights_project | insights_project | preparation / create validation | fixed 要已有项目；失效不改用 source、不新建 fallback 项目 |

存储仍含 `background_scan_enabled`、`ai_scan_enabled`、`auto_prepare_*`、`insight_project_name` 等 legacy 字段，以及 `simplified_configured` 路由标记。兼容可以保留，但需逐项列明哪些只用于 legacy，不能让 GET 的旧生成路径影响新规则。

## 7. 数据结构与交付物

### 7.1 现有存储事实

| 存储 | 现有结构 | 属于谁 | 验收要求 |
| --- | --- | --- | --- |
| `data.json` | projects[].tasks[]、project Today plate、全局容量/Cares | 正常任务事实 | 仅原 LOCK / update_state / save 路径写入；不装 Inbox 草稿或运行 payload |
| `history.json` 或 legacy history、`backups/` | 便携 events、备份、paired recovery | 正常历史 | 字段/子任务/Today/创建正常留痕；不能绕开双文件恢复 |
| `.kanban-inbox/state.json` | settings、snapshot、item_states、results、enrichment、ideas、notifications、runs、audit、key_index、today_plan | 私有自动化内容 | 0700/0600、atomic/fsync、损坏显式失败、忽略 Git/board export；新轮 key 不做内容去重 |
| `.kanban-dispatch/plans/` | 精确 Prompt、输入/template snapshot、hashes | 原 Agent 准备 | 指针可加载，旧 plan 不受未来设置改动影响 |
| `.kanban-dispatch/ledger.sqlite3`、results、run artifacts | 运行状态、结果、decision、引用 provenance | 原 Agent 运行/采纳 | 不另建调度/receipt 系统；未知运行守卫不删除 |
| `~/.config/proj-kanban/ai.json` | endpoint/model aliases | 原 AI 设置 | 自动化不复制凭证或 profile |
| `prompts/task-ai-enrichment.json`、`config/agent-prompts.json` | Prompt、字段指导、stage defaults、Agent templates/footer | 原可编辑配置 | 生成复用；不由自动化偷偷改写 |

### 7.2 必须固定的目标契约（设计建议，不声称现有 schema 已完整实现）

```text
Prepared suggestion:
  id/key, generation identity, generated_at, trigger
  type/action_type, source project/task/run, target project/task
  source_revision/fingerprint, prepared result, handled state
  insight: evidence + source + frozen destination
  Today: plan + preparation revision + stale status + remaining proposals
  Agent: plan pointer + exact prompt/input hashes + preparation eligibility

Run record（每个生成或执行动作，不只是 scan 总结）:
  time, trigger, project_id/name_snapshot, action_type
  action_scope（task ID / current project / all projects）
  changes（生成与真实修改区分）, automated
  source/target IDs, result pointers, failure reason

Execution notification:
  originating Inbox run, action, source/actual target
  actual field/subtask/Today/created-task/run outcomes
  view target + focus locator, success/failure
```

七列是视图，不代表只能保存七个字符串。定位与历史真实性需要 ID、当时名称和结果 pointer。这里没有引入 policy version、parent job 或 receipt 系统。

### 7.3 每类动作的实际交付

| 动作 | 只生成时交付 | 执行后交付 | 失败后交付 |
| --- | --- | --- | --- |
| Draft | 可审阅字段 changes 与 questions | 被应用字段、真实数量、正常任务历史；仅剩未应用字段的 pending draft | 原 draft/人工内容保留；冲突字段与原因 |
| Split | 可编辑 subtask proposal、gaps、fingerprint | 真实 children IDs、普通任务、正常历史、查看父/子定位 | 不创建部分子任务；原 proposal 保留 |
| Today | 可审阅 schema v2 plan、真实容量、候选 | 真实 Today IDs/工时、原历史；未选择项保留 | 无部分原子写入；明确 capacity/ownership/stale 冲突 |
| Agent / Ready Today | 可加载的冻结 Prompt/plan/hashes | 原 ledger run、worktree/branch/Agent pointer、查看 Run | 错误/unknown 指针保留；不盲目再启动 |
| Insight | grounded 建议、源任务/run/证据、冻结目的地 | 一个 Backlog task + source provenance + 真实 destination/task ID | 原建议保留；项目失效显式失败，无 fallback |
| Result review | 原报告/结构结果、launch-before、artifacts/open questions | 人工 decision、部分冲突、正常字段历史、artifact 引用 | 不覆盖人工变更；缺结构块不伪造 proposal |

## 8. 已定位的实现缺口与风险

本节“代码直接差异”和“静态风险需复现”分开，不把推断写成已跑过的测试结论。

| GAP | 性质 / 优先级 | 证据 | 应修复的目标 |
| --- | --- | --- | --- |
| 01 | 直接差异 / P1 | Demo `.mjs:250–260` vs settings `.mjs:31–75` | 恢复配置页完整结构、Current draft、卡片、顺序、说明、sticky actions |
| 02 | 直接差异 / P1 | `inbox.mjs:548–556` vs Demo `.mjs:261–263` | Run details 的右工作区布局对齐；保留原 Agent Run detail 弹窗区别 |
| 03 | 直接缺口 / P0 | `inbox_automation.py:147–153` | launch_today 必须先生成独立待审计划；授权只控制执行，不控制是否生成 |
| 04 | 直接差异 / P0 | scan 开始 `scoped_state()`，draft/split/plan job 却传原 `state_provider`（`:129–134`）；`ai_inbox.py:1932–1974` | 从初始分析到具体 generator 全程使用允许的事件上下文；执行安全检查仍读取最新完整状态 |
| 05 | 直接缺口 / P0 | scheduler `:253–255`、`orca_dispatch.list_run_records()`；原 live collect 在 `main.py:3034–3039` | 接通 Agent result 的实际观察/收集，测试不打开页面也能进入 Inbox；复用原机制，不新增监督系统 |
| 06 | 直接差异 / P0 | `main.py:2522–2524`、`ai_inbox.py:1508–1524` | 新自动化 GET 仍重建 legacy run rows 并调用 legacy insight merge，可能移除批次 run rows或带入旧专用项目路由；应明确兼容隔离 |
| 07 | 直接缺口 / P1 | `_normalize_run()` 只存 kind/summary 等；`inboxRunRows():349–357` 查询当前 item/notification/audit | 项目名、作用范围、动作和变化需随记录冻结；项目改名、建议删除或通知淘汰不应改变历史 |
| 08 | 直接差异 / P1 | Run rows 显示 `run.trigger` / `run.kind`；无 action_scope 用 task/targets/“—”推算 | 输出设计中的人类可读触发/动作与 task/current project/all projects 范围，不把内部 enum / 任务列表当完整记录 |
| 09 | 直接缺口 / P0 | `create_inbox_idea_task():2724–2736` 仅把 title/description 写到新 task；`:108` 覆盖 source_task_id；`_idea_raw_item()` 没投影完整 source | 源任务/run/项目和 evidence 进入正常创建记录/说明，不能创建后只剩一段 AI 文本；保留 original source_task_id |
| 10 | 直接缺口 / P1 | `app.mjs:419–432` 使用 projectName 显示并按名称找项目/最后任务 | 用冻结 destination ID / 实际 created task ID 定位；重名、改名、跨项目不能选错任务 |
| 11 | 直接缺口 / P0 | 新 Today raw 由 `_today_plan_raw_item({result})` 构造（scan `:78`）；UI `:451` 强制 stale=false | 各批 Today plan 保存 revision、过期检查和剩余项；不能让新缓存绕开旧 stale 逻辑 |
| 12 | 静态风险 / P0 | `scoped_state()` 删项目/任务后交给 `plan_today`（`:47,68`）；正常 Today 容量是全局 | 限定候选 ≠ 限定容量事实；选择项目/事件仍应准确计算其他项目占用的 Today |
| 13 | 直接限制 / P1 | `enrich_items_with_ai():1228–1229` 无 items 即返回空 ideas；scan `:64` 把 enrichment 当前置 | insights 没有独立的无信号分析入口；generic enrichment 失败还会阻断独立 draft/split/Today。固定各功能输入与局部失败契约 |
| 14 | 直接差异 / P1 | scan `:56–62` 把 open_task / Planner 都映射到 follow/today，并覆盖 primary；一 task row 可存多种 artifact | follow 不应只是“未识别 action 的 catch-all”；多动作结果必须都可找到，不能 UI 只显示最高优先 plan 而隐藏 draft/split |
| 15 | 静态风险 / P0 | scan `:119–123` 发布成功 snapshot 后才顺序生成 artifacts；`:188–196` 后置 replace | 生成中/部分失败/取消的发布状态与替换边界需一致；不能短暂声称 scan succeeded 或误删旧队列 |
| 16 | 静态风险 / P0 | scheduler `:267–277` scan 后覆盖任务 baseline | scan 期间人工变更可能被吞掉；只排除自身写入，不排除用户写入 |
| 17 | 静态风险 / P1 | `InboxStore.bound_state()`、投影 runs[:20] / activity[:60]；snapshot/keys 追加 | 保留窗口与追加队列需有明确可读的安全截断规则；不悄悄丢未处理交付物，不以 retention 实现内容抑制 |
| 18 | 已证实验收方法不足 / P0 | `tests/test_inbox_automation.py:24–35` 替换 deterministic/enrich/draft；scheduler 测试替换 scan | 这些测试只证实协调器分支，不能证明真实生产契约或 UI 与 Demo 等价；补完整 fake-provider/real-modules 链路 |

特别说明：`source_revision` / fingerprint、同一项重复提交保护、active/unknown Agent 守卫是安全检查，不应因为“无 AI 内容去重”而删掉。反之，也不能用这些检查抑制后续独立生成的新建议。

## 9. 设计与交付过程应怎样恢复

本轮不直接实施以下改动。之后按这份对照推进，不再用几轮局部补丁替代总设计。

1. **冻结确认基准**：保留 Demo / Overview 原文与页面；逐 ID 标注来源、产品边界和未定契约，不用“simplified”泛称覆盖设计。
2. **先固定契约**：配置映射、七类生成、六列执行、事件来源/目标、各 artifact、真实 run record、source/destination 和返回类型。
3. **逐条打通真实模块链**：触发 → settings → scoped computation → AI/prepare → private storage → review/authorization → 原 mutation → history → record/notification。
4. **再对齐 UI**：按 Demo 的节名、卡片、顺序、汇总、操作区和右侧页面，不只核对字段数量。
5. **隔离验收**：临时 board + fake AI client + fake Orca runner；保留真实 validation/store/API/UI 模块。不得针对个人服务做自动化 mutation。
6. **结果逐条记账**：每个 UI/ACT/GAP 写已修/未修、测试/截图证据与实际交付物。测试总数只作附录，不作完整交付的替代证据。

### 9.1 后续必须交付的文件 / 证据

| 交付物 | 内容 | 本轮状态 |
| --- | --- | --- |
| 统一设计追踪表 | 本文 UI/Actions/Triggers/API/Data/Gaps | 已整理（静态审计） |
| API / 数据契约补充 | 请求、响应、内部 seam、失败/部分成功、旧数据兼容 | 本文给出目录；follow/insight/首轮 interval 等待固定 |
| Demo 对照截图 | 三个配置节、Current draft、Run details、桌面/窄屏 | 本轮未新做；不得沿用“视觉看过”作为等价证据 |
| 功能链路验收清单 | 每个 action 的生成/手审/授权执行/拒绝/失败/存储/history | 尚未按本文重新验收 |
| 差异修复记录 | 每个 GAP 的修复、测试和残留边界 | 尚未实施 |
| 完成交付报告 | 按 ID 汇报，而非“全套测试通过即完成” | 在上述完成前不能发布 |

### 9.2 最低验收场景

- 配置页三节与 Demo 逐项一致；跨节编辑 Current draft 更新、Save/Discard/重开正确。
- 两项目六列交叉授权：只执行所选项目的所选动作；手动 Refresh 永不自动写。
- `launch_today` 独立于 `agent`：手动/未授权留待审计划，授权启动一次，active/unknown 阻止第二次。
- 连续自动触发同内容仍追加；处理/Remove 后新轮仍出现；manual Cancel/Append/Replace/全失败保留旧项。
- 新 Trigger 的真实 API / store 路径测试：task 改动、子任务 family 上下文、同时多 run 结果、关闭 UI 后结果回传。
- 事件的每个具体 AI/plan payload 都不含无关任务；候选限制时全局 Today 容量仍正确。
- Draft proposal 留手审；自动应用后仅剩未应用字段；原字段人工修改不覆盖。
- Split 原创建契约：父级变化、阶段变化、重复标题、部分选择、原子失败与 created IDs。
- Today mixed-project 授权、候选剩余、stale、容量/父子冲突、实际加入数与 history。
- Insights source/fixed、目的地授权、双开关、准备后改配置、目的地删除/改名/重名、来源记录与实际任务定位。
- AI enrichment 或一个 generator 失败不冒充全部成功；离线旧 artifact 可审；取消不丢原建议。
- 项目改名/任务删除/通知淘汰后七列历史事实不变；生成不写成实际 changes。
- 每种执行通知的查看按钮与目标高亮、失败详情、重复点击、reduced motion、脏草稿保护。
- legacy / split store 两种真实 mutation/history 路径；自动配置 GET 不带入 legacy 路由行为。

## 10. 本轮结论

当前实现已经有相当多接线，但**不能认定遵从已确认 Demo，也不能认定完整交付**。最明显的是配置页面结构遗漏；更严重的是 Ready Today 的待审生成、全链路事件范围、实际 Agent result 感知、Insight 来源、Today stale/容量和历史记录冻结。

此前“后端 653 / 前端 222 / 浏览器 148 全通过”的结果只能说明当时现有测试通过。它们没有证明上述设计项全部存在、真实模块契约一致或页面视觉等价。后续应按本文逐项补全和验收，不再继续压缩掉设计。
