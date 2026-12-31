# 服务概览：Kanban Service

## 1. 定位

```mermaid
flowchart LR
  U[用户 / 本机浏览器] --> UI[Board / Gantt / Today / AI Inbox / Dialogs]
  UI --> API[FastAPI 本地服务\nLOCK + 校验 + 事务]
  API --> DATA[(data.json / history.json)]
  API --> BACKUP[(backups/)]
  API -. 可选 loopback .-> AI[本地 AI 代理]
  API -. 可选本机 CLI .-> ORCA[Orca + Git worktree]
  API --> PRIVATE[(.kanban-inbox / .kanban-dispatch / .ask_ai)]

  subgraph 边界内
    UI
    API
    DATA
    BACKUP
    AI
    ORCA
    PRIVATE
  end

  subgraph 明确不做
    N1[云端多租户同步]
    N2[自动 merge/push/deploy]
    N3[绕过门禁自动改状态]
    N4[Agent 无人监督自动重试]
  end
```

- **做什么**：本地项目推进系统：任务阶段、定义检查、Today 容量、里程碑/依赖、Cares/Attention、AI 辅助、Agent 派发、AI Inbox、历史/备份。
- **不做什么**：不做云协作、不做自动部署、不静默改看板、不绕过 workflow 门禁。
- **本地优先**：单进程 FastAPI + 文件存储；AI 与 Orca 都是可选外接能力。

---

## 2. 用户故事（需求侧）

```mermaid
flowchart TB
  Owner((我))

  Owner -->|记录与推进| T[任务: 想法 → 定义 → 执行 → 交付 → 归档]
  Owner -->|安排今天| D[Today Focus + 共享容量]
  Owner -->|看关键结果| M[里程碑 / 排期 / 依赖]
  Owner -->|表达关注| C[Cares + Attention]
  Owner -->|减少重复操作| I[AI Inbox 预扫描 / 预跑 / 提醒]
  Owner -->|需要执行| A[Agent Launch → Run → Result review]

  I -->|打开已有弹窗审阅| T
  I -->|预载计划| D
  I -->|发现 insight / run 结果| A
  A -->|采纳字段/artifact| T
```

| 角色 | 我想要 | 价值 |
| --- | --- | --- |
| 项目推进者 | 多项目任务/里程碑/依赖统一推进 | 看到真实进展和风险 |
| 每日规划者 | Today 跨项目选事 + 容量控制 | 每天安排可完成 |
| AI 使用者 | 后台预扫、预跑草稿/拆分/计划 | 只做判断和确认 |
| Agent 使用者 | 冻结计划、审批启动、结果审阅 | 执行可追溯、不失控 |
| 数据所有者 | 本地文件、备份、历史、导入导出 | 数据可控可恢复 |

---

## 3. 端到端用例（使用闭环）

### 场景 A：任务生命周期

```mermaid
stateDiagram-v2
  [*] --> Backlog
  Backlog --> Defining: 补齐 Pain/Value
  Defining --> Defining: AI draft / 补 Scope/Criteria/Who/Decide
  Defining --> InProgress: 定义完整 + 门禁通过
  InProgress --> Blocked: 遇到阻塞
  Blocked --> InProgress: 解除阻塞
  InProgress --> Delivering: 执行完成
  Delivering --> Archived: 验收通过
  Delivering --> InProgress: 需要返工
  Archived --> Delivering: 重开
```

### 场景 B：Today 计划闭环

```mermaid
sequenceDiagram
  participant User as 用户
  participant Inbox as AI Inbox
  participant Planner as Today Planner
  participant Board as 看板事务

  Inbox->>Inbox: 预扫全项目 + Cares + 容量
  opt opt-in 或手动准备
    Inbox->>Planner: 预生成 Today plan 缓存
  end
  User->>Inbox: 点击 Review plan
  Inbox->>Planner: 直接载入缓存（不再请求 AI）
  User->>Planner: 勾选任务 / Add N to Today
  Planner->>Board: LOCK 事务校验容量/父子/冲突
  Board-->>Planner: 写入 Today + 历史
  Planner-->>Inbox: 标记计划 applied / reload
  Inbox-->>User: Open 移除 → Done / Activity
```

### 场景 C：AI Inbox 自动准备 + 人工确认闭环

```mermaid
flowchart LR
  S[触发扫描\n手动 / 后台 / 首次打开] --> D[确定性全看板扫描]
  D --> M[成熟度 / 缺项 / 容量 / 里程碑 / Cares / runs]
  M --> AI{opt-in AI?}
  AI -- 是 --> P[预跑私有产物\ndraft / split / today plan / agent plan / insight]
  AI -- 否 --> R[仅确定性结果]
  P --> R[Inbox Launcher 紧凑行]
  R --> U[点击行]
  U --> O[打开现有 UI 的 preloaded 模式]
  O --> A[Apply / Create / Approve / Adopt]
  A --> X[LOCK / history / 冲突校验]
  X --> G[Open 移除 → Done + Activity]
  G --> N[后续 run 结果 / 新信号]\nN --> R
```

### 场景 D：Agent 启动 → Run → Result review

```mermaid
sequenceDiagram
  participant User as 用户
  participant Inbox as AI Inbox
  participant Launch as Launch agent 弹窗
  participant Orca as Orca + Git
  participant Review as Result review

  Inbox->>Inbox: 发现任务 Ready / 预准备 frozen plan
  User->>Inbox: 点击 Review plan
  Inbox->>Launch: 载入冻结 Prompt / plan hashes
  User->>Launch: Approve & launch
  Launch->>Orca: 创建/复用 worktree + 启动 Agent
  Orca-->>Inbox: run 完成写入本地 ledger（Inbox reload 即可发现）
  Inbox-->>User: 新 item: Review Agent result
  User->>Review: 打开已保存结果
  User->>Review: Adopt 字段/artifact 或 Dismiss
  Review->>Inbox: 标记 Done，Open 移除
```

### 场景 E：里程碑、排期与依赖

```mermaid
flowchart TB
  M1[里程碑: 目标日期 + 验收条件]
  T1[任务 A: Start/Due]
  T2[任务 B: Start/Due]
  S1[子任务 1]
  S2[子任务 2]

  S1 -->|日期汇总| T1
  S2 -->|日期汇总| T1
  T1 -->|predecessor 依赖| T2
  T1 -. 关联 .-> M1
  T2 -. 关联 .-> M1
  M1 -->|到期前提醒| Inbox[AI Inbox / Gantt]
```

### 场景 F：历史、备份与异常分支

```mermaid
flowchart TD
  W[写入请求] --> L{LOCK 事务}
  L --> V{校验 / 冲突?}
  V -- 冲突 --> C[409 / 400，不部分写入]
  V -- 通过 --> B{每日备份存在?}
  B -- 否 --> BK[先写备份\n失败则阻断]
  B -- 是 --> S{history split?}
  BK --> S
  S -- 是 --> P[原子发布 data.json + history.json + journal]
  S -- 否 --> J[原子替换 data.json]
  P --> OK[返回完整快照]
  J --> OK
  C --> END[原状态保持不变]
```

```mermaid
flowchart LR
  E[异常] --> E1[AI 未配置/离线/超时/坏输出\n→ 确定性结果 + 可重试]
  E --> E2[draft/split/plan 过期\n→ 409 stale，不覆盖]
  E --> E3[Today 容量/父子冲突\n→ 409 结构化冲突]
  E --> E4[Agent 未知/活跃重复\n→ 保留 reservation，提示 reconcile]
  E --> E5[Inbox store 损坏\n→ 明确报错，不重置]
  E --> E6[服务重启\n→ running 标记 cancelled + 审计]
```

---

## 4. 设计思路

```mermaid
flowchart TB
  subgraph UI层
    B[Board / Gantt / Today]
    I[AI Inbox Launcher]
    DLG[现有 Dialogs\nAI improve / Plan subtasks / Launch / Result review / Today Planner / New task]
  end

  subgraph 服务层
    M[main.py\n校验 / 门禁 / LOCK / 事务 / API]
    IP[ai_inbox.py\n扫描 / 预跑 / 调度 / 审计]
    TP[today_planner.py]
    TE[task_enrichment.py]
    OD[orca_dispatch.py\n冻结计划 / ledger / worktree]
  end

  subgraph 存储层
    ST[(data.json / history.json / backups)]
    IS[(.kanban-inbox)]
    DS[(.kanban-dispatch lint/ledger/results)]
    AS[(.ask_ai)]
  end

  subgraph 外接适配
    AI[loopback AI endpoint]
    ORCA[Orca CLI + Git]
  end

  I --> DLG
  DLG --> M
  I --> IP
  IP --> TP
  IP --> TE
  IP --> OD
  IP --> IS
  TE --> AI
  TP --> AI
  OD --> ORCA
  OD --> DS
  M --> ST
  DLG --> AS
```

### 自动化分级

```mermaid
flowchart LR
  T0[只读扫描] --> T1[私有预跑\n草稿 / 拆分 / Today plan / Agent plan]
  T1 --> T2[用户审阅\n现有对话框 preloaded]
  T2 --> T3[显式执行\nApply / Create / Launch / Adopt]
  T3 --> T4[正常事务\nLOCK / 备份 / history / 门禁]
  T4 --> T5[Done + Activity]

  T1 -. opt-in 低风险自动 .-> A1[安全字段自动应用\n仅 Today 非 proposal]
  T1 -. opt-in .-> A2[自动创建 Insight task\n专用 project]
  T1 -. opt-in .-> A3[自动启动 Ready Today Agent\n同一安全路径]
```

### 关键取舍

| 取舍 | 选择 | 理由 |
| --- | --- | --- |
| 存储 | JSON 文件 + 单进程 LOCK | 本地可读/可备份/零外部服务 |
| 智能 | 确定性优先，AI opt-in | 离线可用、可测试、失败降级 |
| 自动化 | 预跑可自动，写入/启动需确认或 opt-in | 安全、可追溯、避免 AI 污染看板 |
| UI | Inbox Launcher + 复用现有弹窗 | 不复制业务 UI，避免两层弹窗 |
| 运行 | 冻结 Prompt + worktree + ledger | Agent 行为可审计、可复现 |
| 数据 | 私有目录分离 | 看板数据轻量，草稿/ledger/history 独立 |

---

## 5. 使用方式

```mermaid
flowchart LR
  Start[./start.sh] --> Open[打开 http://127.0.0.1:12345]
  Open --> Setup[可选: Project settings\n仓库 / Agent 偏好]
  Setup --> AI[可选: AI settings\nloopback endpoint + model]
  AI --> InboxSettings[可选: Inbox settings\nauto-refresh / precompute]
  InboxSettings --> Loop[日常闭环:\nInbox 提醒 → 打开既有弹窗 → 确认 → Done]
```

### 最小示例

```bash
./start.sh                 # 启动本地看板
PORT=8080 ./start.sh       # 指定端口

curl http://127.0.0.1:12455/api/inbox
curl -X POST http://127.0.0.1:12455/api/inbox/refresh \
  -H 'Content-Type: application/json' -d '{"use_ai": false}'
```

```text
数据目录：
data.json / history.json        看板状态 + 可移植历史
backups/                        每日 / 手动 / 迁移备份
.kanban-inbox/                  Inbox 草稿、预跑、状态、审计
.kanban-dispatch/               Agent plans / ledger / results
.ask_ai/                        Ask AI 对话历史
config/agent-prompts.json       Agent 模板与结果契约
prompts/task-ai-enrichment.json AI improve prompt 配置
```

---

## 6. 待扩展点

```mermaid
flowchart LR
  Now[当前] --> Next[近期]
  Next --> Later[后续]

  subgraph Now
    N1[单进程 LOCK]
    N2[页面内 Inbox]
    N3[本地预跑 + 人工确认]
  end

  subgraph Next
    X1[多 worker 文件/DB 锁]
    X2[系统通知 / 摘要]
    X3[策略面板: 预算/白名单]
    X4[跨 run insight 归纳]
  end

  subgraph Later
    L1[更强 Agent 监督/恢复]
    L2[项目/任务模板]
    L3[多语言 / 可访问性增强]
    L4[有审计的合并导入]
  end
```

| 方向 | 说明 |
| --- | --- |
| 多进程/多 worker | 当前 LOCK 进程内；需文件锁或 SQLite 事务 |
| 通知渠道 | 扩展系统通知/摘要，但保持 local-first + opt-in |
| 自动化策略 | 预算、白名单、每日 AI 调用限制面板 |
| Run 洞察 | 跨 run/跨任务聚合重复问题与失败模式 |
| Agent 监督 | 运行监控与恢复策略，避免盲目重试 |
| 模板化 | 项目模板、任务模板减少重复定义 |
| 迁移 | 有审计的合并导入；当前完整替换 |
