# 总纲：服务概览（Service Overview）

## 1. 定位

### 1.1 解决什么问题

Kanban Service 是一个**本地单用户任务推进系统**，把项目中的任务从想法推进到交付和归档，并在过程中保留定义、决策、执行记录与可追溯历史。

核心能力：

- 多项目任务：任务、子任务、里程碑、依赖、排期
- 阶段推进：`Backlog → Defining → In progress → Blocked → Delivering → Archived`
- 阶段门禁与工作协议：Pain / Value / Scope / Deliverable / Criteria / Who / Decide 及阶段检查
- 全局 Today Focus：跨项目挑选今日任务、共享每日带宽
- Attention / Cares / History：表达关注、记录风险与变更
- AI 辅助：任务改进、子任务拆分、Today 计划、Agent run 结果审阅
- Agent 派发：冻结计划、审批、独立 worktree、运行与结果采纳
- AI Inbox：全局通知中心 + 预扫描/预跑 + 人工确认 + 处理完成闭环
- 数据保护：LOCK 事务、原子写入、每日备份、历史分离、导入导出

### 1.2 边界是什么

- **本地优先**：FastAPI 监听 loopback，浏览器原生模块，无数据库、无前端构建、无外部服务依赖。
- **数据权威在本地文件**：`data.json`（可选 `history.json`），备份在 `backups/`。
- **AI 是可选增强**：仅使用用户配置的 loopback endpoint；不读取/保存上游凭证；不访问外部网络。
- **Agent 依赖本机 Orca + Git**：在本地仓库 worktree 执行，不是 OS 沙箱。
- **关键节点保留人工判断**：工作流阶段、看板写入、Agent 启动、结果采纳都有门禁或显式确认。
- **自动化默认关闭**：后台扫描、AI 预跑、自动安全应用、自动创建 insight task、自动启动 Ready Today Agent 均需显式 opt-in。

### 1.3 不做什么

- 不做云端多租户、账号同步、远程协作。
- 不做自动 merge / push / deploy / 验收 / 归档。
- 不做 Agent 全程监督、自动重试、自动下一轮启动。
- 不绕过 workflow 门禁自动推进任务状态。
- 不把 AI 建议静默写成看板事实。
- 不复制第二套任务系统：AI Inbox 只作为入口，复用 Today Planner、AI improve、Agent Launch、Result review 等现有流程。
- 不将 prompt/响应正文、凭证写入日志；不允许 `.env*` 进入仓库。

---

## 2. 用例（怎么用）

### 2.1 日常任务推进

1. 创建项目 → 创建任务（Backlog）。
2. 推进到 Defining，补齐 Pain / Value / Scope / Deliverable / Criteria / Who / Decide。
3. 缺定义时从 AI Inbox 或任务详情打开现有 AI improve：
   - 有预跑 draft：直接审阅 Before / Suggested，不重新等待 AI
   - 无预跑 draft：打开任务详情或显式生成
4. 大任务通过 AI subtask split 生成拆分提案，确认后创建直接子任务。
5. 进入 In progress，补齐 Ship / Approach / Find / Risk；受阻进入 Blocked，填写 Stuck / Wait / When。
6. 执行完成进入 Delivering，检查 Verify / Fit / Next；验收通过后进入 Archived。
7. 所有变更通过正常 LOCK 事务保存，并写入 history / Action log。

### 2.2 Today 与今日计划

1. 从 Board 或 AI Inbox 打开 Today Planner。
2. Today 跨项目聚合任务，每个 entry 带 bandwidth hours，共享每日容量。
3. 用户审阅计划并显式点击 **Add N to Today**。
4. 提交前统一校验容量、parent/child 冲突、归档/已存在等；全部通过后单事务写入。
5. Inbox 可预生成 Today plan；点击 `Review plan` 直接载入缓存，不再请求 AI 重新生成。
6. 看板或计划应用后缓存标记 stale/applied，旧计划不再伪装 ready。

### 2.3 AI Inbox 通知中心

1. 打开页面自动本地扫描，或手动/后台/opt-in AI 刷新。
2. 扫描覆盖所有项目的任务、子任务、deadline、priority、Attention、Blocked/依赖、Delivering 验收、stale、里程碑、Today 容量、Cares 与历史 runs。
3. 计算任务成熟度：`ready_to_start` / `needs_split` / `needs_definition` / `blocked` / `idea` / `in_delivery`。
4. 可选 AI 增强并预跑私有产物：review draft、subtask split、Today plan、Agent plan、grounded insights。
5. 左侧 Launcher 每行只显示：标题 + 简短原因 + 一个主操作，另有 Later / Ignore 菜单。
6. 点击行打开现有功能对话框的 **preloaded 模式**：
   - draft → AI improve 弹窗直接载入建议
   - split → Plan subtasks 弹窗直接载入提案
   - Agent plan → Launch agent 弹窗直接载入冻结计划
   - Today plan → Today Planner 弹窗直接载入缓存
   - run review → Result review 弹窗载入已保存结果
   - idea/insight → New task 弹窗预填信息
7. 在现有弹窗内完成 Apply / Create / Approve / Adopt 后，Inbox item 立即从 Open 移除，进入 Done / Activity。
8. 缓存 draft/split 不需要再次加载 AI 配置或请求模型；行标签与点击使用同一份可用 artifact。无缓存的 draft/split 只显示 Open task，不隐藏触发 AI。
9. Done 是通知已处理，不代表任务完成或全部建议被采纳；保留实际选中字段/创建数量。Later/Ignore 可 Restore；后续扫描不会丢掉已处理通知的上下文。
10. 本地 ledger 中的新 Agent result 在 Inbox reload 时即可出现，不依赖启用 background/AI scan；这不是远程 Agent polling。

### 2.4 Agent 启动、运行与结果采纳

1. 任务在 Today 且具备 Ready 条件时，准备冻结 Agent plan（Prompt、模板、仓库、agent、base commit、hashes）。
2. 用户显式 Approve，或启用 opt-in 自动启动走同一套安全检查。
3. 创建/复用任务 worktree 与分支，通过 Orca CLI 启动 Agent，ledger 记录 run。
4. Agent 完成返回 `kanban.result.v2/v1`；Inbox 扫描发现待审阅结果并显示 `Review result`。
5. 用户打开 Result review，逐字段/artifact 选择 Adopt 或 Dismiss。
6. 采纳写入任务字段/history/artifact 记录，并检查 launch-time before 冲突；处理后不再提醒。

### 2.5 里程碑、排期、依赖与数据保护

- Gantt 展示任务、子任务与 milestone；里程碑引用任务而不复制任务。
- 父任务日期由子任务范围汇总；依赖约束后续任务日期；变更记录历史。
- 每日首次访问自动备份；备份失败阻断写入。
- 可显式分离 history；导入完整 bundle 前校验并备份，不做静默合并。
- `.kanban-dispatch/`、`.kanban-inbox/`、`.ask_ai/` 等私有目录不进入看板备份/导出。

---

## 3. 端到端流程（闭环）

### 3.1 任务生命周期闭环

```text
Backlog
  → Defining（定义门禁；AI draft 可补齐）
  → In progress（Ship/Approach/Find/Risk）
  → Delivering（Verify/Fit/Next；等待验收）
  → Archived

Blocked：
In progress / Defining → Blocked（Stuck/Wait/When）
  → 解除阻塞 → 返回 In progress
```

每个阶段产出新的确定性信号，进入 AI Inbox 继续提醒、预跑或准备下一步。

### 3.2 AI Inbox 自动准备与确认闭环

```text
触发扫描（手动 / 后台 / 首次打开）
  → 确定性全看板 + 历史 runs + 可选 AI
  → 生成/更新 Inbox 紧凑行（证据 / 原因 / 一个动作）
  → 点击打开现有弹窗 preloaded 模式
  → 用户 Apply / Create / Approve / Adopt
  → 正常 LOCK 事务（备份 / history / workflow 校验）
  → Open 移除，进入 Done + Activity
  → 新 run 结果或新信号重新进入 Inbox
```

### 3.3 Today 计划闭环

```text
Inbox 预生成 Today plan（或手动打开 Planner）
  → 点击 Review plan
  → Today Planner 直接载入缓存计划（不重新调用 AI）
  → 用户勾选并 Add N to Today
  → LOCK 事务校验容量 / 父子 / 冲突
  → 写入 Today + history + 计划标记 applied
  → Inbox 对应 item 完成并移除
```

### 3.4 Agent 执行闭环

```text
Task 在 Today 且 Ready
  → 冻结 Agent plan（Prompt + hashes）
  → 用户 Approve（或 opt-in 自动启动）
  → 创建/复用 worktree + Orca 启动 Agent
  → Run 完成，ledger 记录输出
  → Inbox 扫描出现 Review Agent result
  → 用户 Result review Adopt / Dismiss
  → 字段/artifact + history 写回任务
  → Inbox item Done
```

### 3.5 异常闭环

- **AI 未配置 / 离线 / 超时 / 输出无效**：保留确定性结果，返回稳定错误分类，可 Retry；不静默重试网络错误。
- **预跑结果过期**：返回 `409 stale_draft` / `stale_split` / stale plan，不部分写入，必须重新准备。
- **Today 冲突**：容量、parent/child、已存在、归档等返回结构化 409；全部校验通过后才写入。
- **备份失败**：阻断写入，原数据保持不变。
- **Agent 未知/重复活跃**：保留 reservation，阻止重复启动，提示人工 reconcile，不自动重试。
- **Inbox store 损坏 / 服务重启**：明确报错不重置；重启时 running run 标记 cancelled + 审计。

---

## 4. 设计要点（怎么设计）

### 4.1 核心抽象

- **Project**：任务与里程碑的隔离边界；Planning 不跨项目。
- **Task**：独立拥有 status、progress、priority、schedule、Attention、checks、parent/child、Today 关系。
- **Milestone**：结果与目标日期，引用任务而非复制任务。
- **Today Plate**：跨项目 task 引用 + bandwidth，共享每日容量。
- **Cares / Attention**：全局关注与单任务当前关注分离。
- **History Event**：可移植事件流，兼容 legacy action_log。
- **AI Inbox Item**：带证据、影响范围、why now、next step、自动化层级、source revision 的通知/入口。
- **Prepared Artifact**：draft / split / plan / today plan / insight，私有存储、可预载、可失效。
- **Agent Plan / Run / Result**：冻结 Prompt、审批、worktree、ledger、结果契约与显式 adoption。

### 4.2 关键取舍

| 取舍 | 选择 | 理由 |
| --- | --- | --- |
| 存储 | JSON 文件 + 单进程 LOCK | 本地可读、可备份、零外部服务；代价是单写者模型 |
| 智能 | 确定性优先，AI 可选增强 | 离线可用、可测试、失败降级 |
| 自动化 | 私有预跑可后台，写入/启动需确认或 opt-in | 安全、可追溯、避免 AI 污染看板 |
| UI | Inbox Launcher + 复用现有弹窗 preloaded | 不复制业务 UI，避免两层弹窗 |
| 输入 | 防止 AI 重新请求预跑数据 | 已准备草稿/计划直接 feed 入现有弹窗 |
| Agent | 冻结 Prompt + worktree + ledger | 行为可审计、可复现 |
| 私有状态 | `.kanban-inbox` / `.kanban-dispatch` / `.ask_ai` 分离 | 看板主数据轻量，运行/草稿不进入导出 |
| 失败处理 | Fail closed | 备份失败阻断写入；冲突不部分应用；未知 run 不自动重试 |

### 4.3 为什么不用其他方案

- 不用云数据库/队列：违背本地单用户、无外部服务约束。
- 不默认让 AI 直接写任务：难以保证事实性、审批与冲突安全。
- 不在 Inbox 内复制任务编辑器：割裂现有 task detail、Today、Launch、Result review。
- 不自动跳过 workflow：阶段门禁是核心语义，自动跳过会破坏可解释性与数据完整性。
- 不让 Agent 直接修改看板：通过 worktree + frozen Prompt + result contract + explicit adoption 保持可追溯。

### 4.4 依赖与边界

- **运行依赖**：Python + FastAPI/Uvicorn/httpx/Pydantic；浏览器原生 ES modules；Node 仅测试。
- **可选 AI**：loopback-only HTTP endpoint；凭证由本地代理或环境变量提供。
- **可选 Agent**：本机 Orca CLI + Git worktree；不支持远端 Orca 目标。
- **存储**：本地文件系统 + SQLite dispatch ledger；无服务端数据库。
- **安全边界**：loopback + same-origin + 非跨站；文件锁仅进程内；不是 OS 沙箱。
