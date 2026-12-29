# Agent Launch 阶段型 Playbook 实施规格（可交付复现版）

> 本文是给实现 Agent 的施工规格：包含数据契约、存储约定、页面状态流转、交互与排版细节、导航/查看交付物的跳转、验收标准与测试清单。
> 交互原型（视觉与文案基准）：`docs/prototypes/stage-playbook-prototype.html`（双 run 样例：`run-5e2a10` Define task 已采纳、`run-7f3a9c` Start development 待审）。
> 方向与取舍记录：`docs/agent-stage-playbook-plan.md`。本文与原型冲突时以本文为准，并在实现中同步更新两处文档。

## 0. 目标与非目标

**目标**
- Agent Launch 模板升级为阶段型 Playbook（阶段目标 + 建议字段 + 期望产物），不再绑定单个 `target_field`。
- 结果契约升级为 `kanban.result.v2`：一次 run 可返回多字段 `field_proposals` + 带 `kind/subtype/metrics` 的 `artifacts`。
- Result review 支持按字段/产物多选采纳、partial adoption、逐字段冲突保护、历史 run 只读回放。
- 采纳的产物独立落入 `task.artifacts`，并生成 history provenance；后续 Launch 任务快照摘要携带近期产物。
- Agent 弹窗左侧提供可点击展开的 History & runs 栏，入口在 `Launch agent` 右侧；Runs / Timeline 与任务详情、Run detail、Result review 互相可达。

**非目标**
- 不改 workflow 状态机（`stage` 只是推荐/分组，不门禁）；不自动推进任务 status。
- 不把 artifact 文件复制到 `.kanban-dispatch/` 或看板数据里；只保存引用与元数据。
- 不做 `kanban.result.v1` 历史数据重写；只需兼容读取与兼容待审 run 的采纳。
- 不改 `AI improve task`（单字段文本优化）入口与行为。
- 不做跨 task 的全局 History 视图（Affected task 范围即可）。

## 1. 既有约定与文件落点

现状（实现必须沿用，不另起目录）：

| 内容 | 位置 | 性质 |
| --- | --- | --- |
| 任务字段、`task.artifacts`（新增）、`data.json` | 仓库根 `data.json`（`main.DATA_PATH`） | 个人状态，受 `LOCK` / `save_unlocked` / 备份保护 |
| History 事件（split 后） | 仓库根 `history.json` | 个人状态；`history_store.py` 定义 schema；legacy 模式回退 `task.action_log` |
| 模板与 footer | 受版本控制的 `config/agent-prompts.json`（`agent_workflow.CONFIG_PATH`，可由 env 覆盖） | 共享配置，可 Git 提交 |
| 冻结 plan | `.kanban-dispatch/plans/<plan_id>.json`（`{hash, plan}`） | ignored、opaque |
| Run 记录 | `.kanban-dispatch/ledger.json`（`{version:1, runs:[...]}`） | ignored、opaque；含冻结 prompt、decision |
| Run 原始收集结果 | `.kanban-dispatch/results/<run_id>.json`（`run_id, collected_at, state, entries`） | ignored、opaque（conversation/tool entries 快照） |
| Run brief / 启动配置 | `.kanban-dispatch/briefs/`、`.kanban-dispatch/config.json` | ignored；保持不动 |

**结论（对应问题 1）**：全部沿用。`.kanban-dispatch/` 继续只做 run/plan/raw result 的 opaque 存储，不改成看板数据源：

- 新模板 schema、`kanban.result.v2` 解析结果、artifact 元数据：从 final message 解析；冻结的 template snapshot / target_fields / expected_artifacts / task snapshot 写入 **plan 与 ledger run**（run 创建时从 plan 复制到 ledger，保证 plan 文件丢失也可读）。
- **不新增**“已采纳 artifacts 目录”。采纳后 artifacts 只存于 `data.json` 的 `task.artifacts`；history 事件里保存一份只读 provenance 快照（见 §2.6）。
- Agent 产生的真实文件/提交留在其 worktree 分支；artifact 的 `location` 只是引用（path、commit sha、命令、URL、路径）；看板服务不读取/复制这些文件。
- `.kanban-dispatch/results/<run_id>.json` 结构不改；需要补数据时只追加，不重排旧文件。`ledger.json` 的 run 加字段（见 §2.4），旧 run 缺字段时按 legacy 兼容读取。
- 所有看板写入（task fields / artifacts / history）必须走现有 `LOCK` + `update_state`/`save_unlocked` 原子路径，不直接改 `data.json`/`history.json`。

## 2. 数据契约

### 2.1 模板 schema（`config/agent-prompts.json`）

新格式（`version: 2`，`result_schema: "kanban.result.v2"`）：

```json
{
  "version": 2,
  "result_schema": "kanban.result.v2",
  "footer": "……现有默认 footer 文案保留……",
  "templates": [
    {
      "id": "start-development",
      "label": "Start development",
      "hint": "Implement the agreed task and report verified artifacts.",
      "stage": "in_progress",
      "objective": "完成已约定的实现并验证结果",
      "target_fields": ["approach", "find", "risk", "ship", "description"],
      "expected_artifacts": ["commit", "file", "test_result", "benchmark"],
      "prompt": "实现已约定的改动；运行相关测试和一次基准；记录 approach、find、risk、ship 与 description 本轮摘要。"
    }
  ]
}
```

校验（`agent_workflow.py`）：
- `id`：现有小写 slug 规则（1..60）；`label` ≤80；`hint` ≤500；`objective` 必填非空 ≤500；`prompt` 非空、≤32KB。
- `stage` 枚举：`backlog | defining | in_progress | blocked | delivering | specialist`。
- `target_fields`：非空数组、去重、每项属于 §2.2 字段白名单；上限 15。
- `expected_artifacts`：数组（可为空）、每项属于 artifact `kind` 枚举（§2.3）；上限 10。
- footer 沿用 `validate_footer`。未知 key 报错（沿用 v1 严格风格）。
- 兼容读取：加载到旧模板（只有 `target_field`）时在内存规范化为 v2：`stage:"specialist"`、`objective: hint`、`target_fields:[target_field]`、`expected_artifacts:["note"]`、`prompt` 原样。仅在用户于 Templates 编辑器保存时写回新格式并升级文件头到 version 2；文件不自动改写。
- 默认模板（写入 `config/agent-prompts.json`，替换现有 6 个单字段模板）：

| id | label | stage | target_fields | expected_artifacts |
| --- | --- | --- | --- | --- |
| clarify-value | Clarify value | backlog | pain, value, description | note |
| define-task | Define task | defining | scope, deliverable, criteria, who, description | note |
| start-development | Start development | in_progress | approach, find, risk, ship, description | commit, file, test_result, benchmark |
| unblock-task | Unblock task | blocked | stuck, wait, when, next, attention_note | note, link |
| verify-delivery | Verify delivery | delivering | verify, fit, next, description | test_result, benchmark, report |
| investigate-task | Investigate task | specialist | find, risk, description | report, file |
| assess-risk | Assess risk | specialist | risk, next | report |

`prompt` 文案沿用原型中对应模板的 `prompt`（可润色但保留原意）。`class` 不在任何 `target_fields` 中。

### 2.2 Task 字段与结果字段

- 实际存储（沿用）：`title`、`description`、`attention_note` 在 task 顶层；`checks` 字典存 `pain, value, scope, deliverable, criteria, who, class, ship, approach, find, risk, stuck, wait, when, verify, fit, next` 等。读取/写入一律通过 `agent_results.field_value()` 与对应写入分支（`TEXT_CHECKS` → `task["checks"][f]`；`title/description/attention_note` → 顶层），不要手写散落逻辑。
- **统一命名**：契约/UI/模板统一用 **`wait`**（Dependency）。`agent_results.TEXT_CHECKS`、`FIELD_GUIDANCE`、`agent_workflow.FIELD_LABELS` 增加 `wait`；读取旧数据或旧 v1 结果时若出现 `dependency`，映射到 `wait`（解析 v1 时归一化；不作为 v2 合法字段名，v2 遇 `dependency` 视为非法字段并解析失败并给出 issue）。`task.checks` 写 `wait`。`when` 加入 `TEXT_CHECKS`（当前缺失）。
- v2 合同允许的 `field_proposals[].field` 白名单 = `FIELDS`：`title, description, attention_note` + 所有 `TEXT_CHECKS`（含 `wait`, `when`, `class` **排除**）。
- 显式排除 `class`：`class` 是固定枚举，只能由人选择；若 Agent 在 `field_proposals` 中返回 `class`，整段结果解析失败（与其它未知字段一致），`result_issue` 说明 `field 'class' is human-only`。
- `<field>` 值在 task 中的位置：`title` ≤200 字符；其它文本 ≤16000 字符（`description` 单条 proposal.content 也按 16000 限制，因为它是追加的新记录体）；`attention_note` 采纳后按现有 `sync_attention_aliases` 同步。
- `description` 采纳语义沿用 `agent_results.agent_record(existing, content, run_id, when)`：标题 `### Agent result · <when> · <run_id>` 追加到顶部、保留旧文。其它字段为整体替换（before 存在 history `field_changed` 中）。

### 2.3 `kanban.result.v2` 契约

Agent final message 末尾必须有一个 ```` ```json ```` 代码块（整段回复末尾，允许尾部空白），内容：

```json
{
  "schema": "kanban.result.v2",
  "summary": "一句话总结这个阶段的结果",
  "field_proposals": [
    {
      "field": "scope",
      "content": "建议写入的完整文本",
      "reason": "为什么建议这样修改",
      "evidence": ["path:line", "commit 4a91c2e"]
    }
  ],
  "artifacts": [
    {
      "kind": "commit",
      "subtype": "fix",
      "label": "修复重试逻辑",
      "location": "4a91c2e",
      "summary": "修复重试文件句柄复用问题",
      "metrics": [],
      "tags": [],
      "attrs": {}
    },
    {
      "kind": "benchmark",
      "subtype": "failure_rate",
      "label": "Benchmark run",
      "location": "benchmarks/export-retry.json",
      "summary": "大项目重试失败率从 8% 降到 0%",
      "metrics": [{ "name": "failure_rate", "value": 0, "unit": "ratio" }]
    }
  ],
  "evidence": ["..."],
  "open_questions": ["..."]
}
```

解析与校验（`agent_results.py`，函数建议：`parse_result(message, state)` 同时支持 v2/v1；`parse_result_v2(raw)`；`normalize_artifact`；v1 转内部结构）：
- 仅 `state == "done"` 且 final message 非空、≤100KB 才解析；非 done/无末尾块保持普通报告（`result = null`，`result_issue` 说明）。
- `schema` 必须是 `kanban.result.v2`（v1 走兼容分支）。JSON 必须是对象。
- `summary`：非空文本 ≤4000；`evidence`、`open_questions`：字符串数组（≤40 项，每项 ≤4000，可为空）。
- `field_proposals`：数组，可为空但至少一个 proposal 或一个 artifact 之一（否则解析失败）；≤30 项。
  - `field` 必须属于 §2.2 白名单且**不得重复**（同字段多个 proposal 解析失败，提示去重）。
  - `content`：非空文本，长度按 §2.2；`reason`：非空文本 ≤2000；`evidence` 同全局规则（可为空数组）。
  - `before`：即使 Agent 传入也**忽略并丢弃**；服务端用 plan 冻结 task snapshot 补齐。`before` 只读渲染，绝不参与采纳判断。
  - `description` 建议带标记字段（服务端根据 `field === "description"` 决定追加行为，不靠 Agent 文案）。
- `artifacts`：数组 ≤30，可为空；每一项：
  - `kind`：必须是 §2.3 kind 枚举之一；**未知/缺失** → 规范化为 `kind:"other"` 且保存 `raw_kind`（原值，字符串 ≤40）；不导致解析失败。
  - `subtype`：可选字符串 ≤60，不校验词表（仅 UI 展示）；未知/非法类型按普通文本显示。
  - `label`：非空文本 ≤200（缺失时允许回退为 `location` 或 `kind`，两者都空才失败）。
  - `location`：字符串 ≤1000，可为空字符串（如纯 note）；`summary`：字符串 ≤1000，可为空。
  - `metrics`：数组 ≤20；每项 `{name: 非空≤80, value: 有限 number 或 string≤200, unit: string≤40}`；数字不得 NaN/Infinity；非数字字符串允许（如 "0/3"）。
  - `tags`：字符串数组 ≤10，每项 ≤60；`attrs`：扁平键值对象 ≤20，值只能是 string/number/bool/null。
- 解析失败一律返回 `(None, issue)`，不部分采纳。`result_issue` 给出可读原因。
- `result_digest(result)`（现有 sha256 canonical）用于 adopt 时的 `result_hash` 校验；v2 摘要包含解析规范化后的完整结构（含 `raw_kind` 规范化结果、`before` 是否纳入保持一致——建议在组装完整 `result` 后再 digest，与现有一致）。

**Artifact kind / subtype 词表**

| kind | 含义 | 建议 subtype |
| --- | --- | --- |
| commit | 提交 / PR / 合并 | fix, feat, refactor, chore, merge, revert |
| file | 文件 / 目录变动 | source, test, config, doc, fixture, migration |
| test_result | 测试执行结果 | unit, integration, e2e, regression, coverage |
| benchmark | 基准测量 | latency, throughput, memory, cost, failure_rate, accuracy |
| dataset | 数据 / 快照 / 差集 | input, output, fixture, snapshot, diff |
| report | 调查报告 | investigation, risk, review, postmortem |
| metric | 独立数值指标 | count, ratio, duration, size, rate |
| command | 可复现命令 | test, build, lint, benchmark, repro, deploy |
| note | 无文件载体的结论 | decision, open_question, handoff, meeting |
| link | 外部引用 | issue, pr, design, dashboard, doc, ticket |
| other | 兜底 | 任意自由文本 |

**v1 兼容读取**：`parse_result_v1` 沿用现实现；返回统一内部形状（`schema: "kanban.result.v1"`、`summary`、`field_proposals: [{field: target_field, content, reason: "", evidence}]`、`artifacts: []`、`evidence`、`open_questions`、`before`）。v1 run 若 `decision_status == pending` 仍允许按单字段采纳（沿用现有冲突检查/date/description 规则），decision 写回 v1 旧形状或 v2 形状均可，但 detail 需通过归一化器同时输出 v2 视图字段 `proposals`、`decision`、`adopted_fields` 等，保证 UI 只认一种读模型。不重写历史 ledger/历史 run 数据。

### 2.4 Plan、Ledger、Run detail 的冻结字段

- `prepare_plan`（`orca_dispatch.py`）：模板解析后冻结到 plan：
  - `template_id`、`template_label`、`template_stage`、`template_objective`、`target_fields`（数组快照）、`expected_artifacts`（数组快照）。
  - 已有 `context`（含 task snapshot，用于 before）、`prompt`、`prompt_hash`、`input_hash`、`target`、worktree/branch/agent/model 保持。
  - 未选模板时：`template_id: null`，`template_stage: null`，`target_fields: []`，`expected_artifacts: []`。
  - 渲染 prompt 使用新 `render_launch_prompt(context, template)`（含阶段目标、target_fields、expected_artifacts、v2 输出契约示例）；`template.prompt` 为空时沿用 DEFAULT_REQUEST。footer 逻辑保持不变（compose_prompt 末尾追加）。
- 运行创建时把上述模板快照字段复制到 ledger run 记录；同时保留现有 run 字段（`prompt`, `prompt_body`, `prompt_hash`, `input_hash`, `task_stage`, `worktree_path`, `branch`, `agent_handle`, `final_message`, `final_state` 等）。
- `public_run(run)` 输出给列表/详情的字段增加：`template_stage`、`template_objective`、`target_fields`、`expected_artifacts`（缺省兼容旧 run：`target_fields` 取 `focus_fields` 或空，`template_stage` 为 `null`）。
- `get_run_detail`：
  - `structured_result` v2 读模型：`schema`, `summary`, `field_proposals[{field, content, reason, evidence, before}]`, `artifacts[{index, kind, subtype, label, location, summary, metrics, tags, attrs, raw_kind}]`, `evidence`, `open_questions`。
  - 每条 proposal 的 `before` 由服务端从 plan `context.task` 通过 `agent_results.field_value` 读取；artifacts 的 index 固定为数组下标（adopt 用）。
  - `decision`：v2 结构（见 §2.5）；v1 旧 decision 做读时归一化到相同读模型：`{status, fields:{<target_field>:{status:"adopted","at":...}}, artifacts:{}}`。
  - `decision_status`：`pending | partially_adopted | adopted | dismissed`；`result_adoptable = result != null && decision_status == "pending"`（已决策历史 run 只读）。
  - `adopted_fields` 保留兼容：由 decision.fields 中 adopted 的字段名列表计算。
  - `result_hash`：v2/v1 计算同现有。
- `list_runs`（`/api/dispatch/runs?project_id=&task_id=`）每项补充：模板快照字段、归一化 `decision`/`decision_status`、`result_schema`（v2/v1/null）、`result_parsed`（若已有快照可计算）。前端 Runs 列表需要 `fieldsAdopted/fieldsTotal/artifactsAdopted/artifactsTotal` 时由客户端从 run 详情/列表的 decision + result 计数派生；避免在列表里反复解析大 final_message（列表接口只给决策与计数，不含 final_message/完整 result；解析状态可从 ledger run `decision` 与 run `final_state` 已有信息给）。
- `decision` v2 持久化到 `ledger.json` 的 run：
```json
{
  "status": "partially_adopted",
  "schema": "kanban.result.v2",
  "result_hash": "<sha256>",
  "at": "2026-12-29T...",
  "fields": {
    "scope": { "status": "adopted", "at": "...", "result_hash": "..." },
    "criteria": { "status": "conflict", "reason": "changed_since_launch" },
    "risk": { "status": "dismissed" }
  },
  "artifacts": {
    "0": { "status": "adopted", "artifact_id": "artifact_<run_id>_0", "at": "..." },
    "4": { "status": "dismissed" }
  }
}
```
所有 proposal 字段与所有 artifact index 都必须在 decision 中有条目（adopted/dismissed/conflict），便于回放。

### 2.5 采纳 API 语义

`POST /api/dispatch/runs/{run_id}/adopt` body（替换现有只能收 result_hash 的 body；兼容旧调用：无 fields/artifacts 时按「全部 target 字段 proposal + 预期 kind artifacts」默认，但新 UI 总是显式传）：

```json
{
  "result_hash": "<sha256>",
  "fields": ["approach", "find", "risk", "ship", "description"],
  "artifacts": [0, 1, 2, 3]
}
```

规则（`main.py: dispatch_adopt`）：
1. `require_dispatch_origin`；持有 `orca_dispatch.locked(directory)` 读 ledger + plan + 解析结果；校验 `result_hash` 一致（不一致 409 "Final result changed; refresh and review again"）。
2. 校验 run 归属 task 存在；`decision.status` 已为终态（adopted/partially_adopted/dismissed）时：完全相同的重复请求幂等返回当前 state；不同选择返回 409 "This run already has a recorded decision"。
3. 选定集合：`fields` ⊆ result 的 proposal 字段名（去重）；`artifacts` ⊆ `0..len-1`；都不合法/为空（两数组都空）→ 400。未选中的 proposal/artifact 记为 dismissed。
4. 在 `mutate(data)` 内（与现有 adopt 相同事务）：
   - 逐字段检查 `current == proposal.before`（before 来自冻结 plan）；不一致 → 记为 `conflict` 且不写入，不抛 409（其余可采纳项继续）。所有选中项都冲突 → 仍写入 decision（各字段 conflict、其余 dismissed），state 不变，HTTP 200 返回 state；decision 状态为 `partially_adopted`（或若全 conflict 也 `partially_adopted`，可由 UI 提示 conflicts 数量）。冲突字段不产生 history 事件。
   - 选中且无冲突的字段：按 §2.2 写 task；`class` 不可能出现（白名单已排除）。`description` 用 `agent_record(current, content, run_id, human_now())` 追加顶部；其它替换。`title` 保持 200 字符上限；注意 `track_agreement`/`track_scope` 与现有逻辑一致（`scope` 文本字段变化调用现有 track 逻辑，与 v1 相同）。
   - 每个采纳字段：`log_change(task, field, current, new_value, metadata={agent_run_id, agent_result_hash, agent_template_id, agent_template_label, human_action:"adopt_result", source:"agent_result", change_kind:"agent_result", result_summary, evidence})`（与现有一致）。同步 `attention_note` aliases（现有）。
   - 选中的 artifacts：逐项构造 task artifact（§2.6），id 为 `artifact_<run_index>`？**使用确定性 id**：`artifact_{run_id}_{index}`；若 task.artifacts 已有同 id（重复提交/已存在），跳过追加不重复；追加到 `task["artifacts"]` 末尾；并产生 history provenance（§2.7）。
   - `task["updated_at"] = now_iso()`；其他未选中的 artifacts 不进入 task。
5. 写 ledger run.decision（含 schema/result_hash/at/fields/artifacts 与 status）；status 计算：全选字段与全选 artifact 均被采纳且无冲突且无未选 → `adopted`；一个都没采纳 → `dismissed`；否则 `partially_adopted`（含全冲突）。保存 ledger。
6. 返回 `update_state` 的 state（与现有接口一致）；前端随后刷新 `GET /api/dispatch/runs/{run_id}` 获取最新 decision。
7. `POST .../dismiss` / `.../not-adopt`：直接把 run decision 写为全 dismissed 的 v2 结构（status: `dismissed`，不对 task 做任何写入/不写 task history）；已 adopted 的 run 返回 409 保持现有限制。幂等重复 dismiss 返回当前 state。

### 2.6 `task.artifacts` 持久化

新增 task 顶层数组 `artifacts`（缺省视为 `[]`；不改变现有任务字段迁移/校验，不在 `checks` 内）：

```json
{
  "id": "artifact_run-7f3a9c_3",
  "kind": "benchmark",
  "subtype": "failure_rate",
  "label": "Benchmark run",
  "location": "benchmarks/export-retry.json",
  "summary": "大项目重试失败率从 8% 降到 0%",
  "metrics": [{ "name": "failure_rate", "value": 0, "unit": "ratio" }],
  "tags": [],
  "attrs": {},
  "raw_kind": null,
  "run_id": "run-7f3a9c",
  "template_id": "start-development",
  "adopted_at": "2026-12-29T...",
  "source": "agent_result"
}
```
- `raw_kind` 仅当 kind 被规范化为 `other` 时保存原始非空字符串，否则 `null`。
- 去重键 `id`（run_id + 原 index）。Task 上只保存用户勾选且采纳成功的 artifacts（冲突不影响 artifact 采纳；artifact 没有 before 冲突概念）。
- 不保存 `task.artifacts` 二进制内容；`location` 是可复制引用。UI 不尝试在浏览器里读取本地文件。
- 后续提供只读访问的 API：`/api/state` 原样包含 `task.artifacts`（经 `save_unlocked` / `load_unlocked` 自动）；不新增单独路由，除非前端需要按 run 查询；Task detail 从 store 拿。

### 2.7 History 流转记录

- 字段级：每个采纳字段一条 `field_changed` 事件（沿用 `log_change` + `history_migration.collect` 的 typed staging），metadata 含 `agent_run_id`、`agent_template_id`、`agent_template_label`、`agent_result_hash`、`human_action:"adopt_result"`、`source:"agent_result"`、`change_kind:"agent_result"`、`result_summary`、`evidence`（字段名按现有约定；`evidence` 可放在 metadata）。`before/after` 用真实旧值/新值（`description` 的 after 是追加后的完整文本，便于回放）。
- Artifact 级：每个采纳 artifact 一条 `artifact_adopted` 事件：
  - `entity_type:"task"`, `entity_id: task.id`, `project_id`, `project["name"]` 为 entity_title，`event_type:"artifact_adopted"`，`when: now`；
  - `payload`: 完整 artifact 快照（同 §2.6 字段：`id, kind, subtype, label, location, summary, metrics, tags, attrs, raw_kind, run_id, template_id, source`），前端可直接渲染；
  - `metadata`: `{agent_run_id, agent_template_id, agent_template_label, agent_result_hash, human_action:"adopt_artifact", source:"agent_result"}`。
  - 实现路径：在 `log_change` 同事务内追加到 `task.action_log`（保持 legacy 模式可读），并在 `history_migration.collect` 中识别带 `_history_event:"artifact_adopted"` 标记的 row，按 payload 生成事件后从 `action_log` 移除（与字段事件同样不残留）。同时更新 `history_store.query` 无需特殊处理（事件是通用 shape）；前端 history 渲染需支持 `artifact_adopted`。
- Run 生命周期时间线（不写 history.json，由 ledger 投影）：`run_launched`（run.created_at + template_label）、`run_finished`（final_state done 时 updated_at/result_collected_at）来自 ledger runs；Timeline 合并 ledger runs 投影 + history 事件（带 `agent_run_id` 的 field_changed / artifact_adopted），按时间倒序。
- 未采纳的字段/artifact 不写 task history；dismiss 只在 ledger decision 留痕。

### 2.8 结果换代与兼容

- 新 run 一律用 `kanban.result.v2`；模板 prompt 的输出契约示例同步为 v2。
- prompt 文本（`render_output_contract`）示例字段根据 template.target_fields 动态取前两个字段；artifacts 示例同时给 commit 和带 metrics 的 benchmark。
- 旧模板（`target_field`）兼容见 §2.1；旧 ledger run 无需迁移，读取时缺字段给默认值；旧 v1 pending run 的 adopt 由服务端归一化处理，仍按单字段写 task + 旧式/统一 decision，仅记录并保持可读。

## 3. 页面状态机与跳转

整个 Agent 流程是一个**弹出 panel（现有 `#dispatch-dialog` / `#dispatch-run-dialog`）**，内部 4 个 flow tab 不变：`Launch agent` / `Run detail` / `Result review` / `Templates`。**不新增路由/URL**；所有跳转通过 dialog + 内部状态完成。

### 3.1 状态

```
IDLE
 │ 点击 task 的 Launch agent（Today 卡 / 菜单）或 History & runs
 ▼
AGENT_PANEL(active_tab, active_run, history_open, history_tab)
 ├─ tab=launch   : 新建 plan（未 approve）→ PREPARED → Launch → RUNNING
 ├─ tab=run      : active_run 的 Run detail（冻结快照/原始结果/变更摘要）
 ├─ tab=review   : active_run 的 Result review
 │      ├─ result=null          → 普通报告（不可采纳）
 │      ├─ decision=pending     → 可多选采纳（UI 默认勾选）
 │      ├─ decision=decided     → 只读回放（字段/产物状态、decision JSON）
 │      └─ adopt/dismiss        → 写 ledger(+task/history) → 刷新 detail
 └─ tab=templates: 模板库编辑（新建/编辑/删除/保存 config/agent-prompts.json）
```

- `history_open: boolean`（左侧 History & runs 栏展开状态），在 tab 切换间保持；`history_tab: "runs" | "timeline"`。
- `active_run`：面板当前聚焦的 run（列表默认最新一次 run；若没有 run 则为空）。
- 打开面板的入口：
  - **Launch agent**（现有入口）：打开 dialog，`active_tab="launch"`，无 run 则 history 栏默认收起；有历史 run 时折叠显示（左侧入口按钮带数量）。
  - **History & runs**（新入口，见 §4.1）：打开 dialog，`history_open=true`，`active_tab="review"`（有最新 run 时，`active_run=最新 run`，历史已决策则只读；没有 run 时回退 `active_tab="launch"`）。
  - 从 Task detail artifact / history 的 run 链接打开：`active_tab="review"`，`active_run=该 run`，`history_open=true`（可选），并高亮该 artifact 行（如带 `focus_artifact`）。
  - 从 Run detail 的 Run history 行点击：`active_tab="review"`，`active_run=该 run`（保持 history_open 现状）。
- Esc 优先级：`Artifact 详情 popover` → 关闭；否则若 `history_open` → 收 History 栏（不关 dialog）；否则关闭 dialog（沿用现有取消/确认行为，不丢草稿）。点击 dialog 外遮罩沿用现有行为。
- 关闭 dialog 后再次打开同一 task：记住本 session 的 `history_open` 和 `history_tab`（可选；建议保留），`active_tab` 按入口规则重置。

### 3.2 跳转矩阵（含查看交付物）

| 起点 | 触发 | 目标 / 结果 |
| --- | --- | --- |
| Task 卡「Launch agent」/ 运行 badge（现有） | 点击 | 打开 Agent panel（Launch 或 Run detail，按现有 `openLaunch/openAgent` 行为；保留现有入口语义） |
| Task 卡/任务级操作里 `Launch agent` 右侧的 `History & runs · N` | 点击 | 打开 Agent panel，History 栏展开，显示 latest run 的 Result review（无 run → Launch）；已打开时仅切换 History 栏展开/收起 |
| Agent panel 左侧 History 栏 → Agent runs 行 | 点击 | `active_tab="review"`, `active_run=该 run`；panel 不关闭，History 栏不收起；历史 run 只读回放 |
| History 栏 → Timeline 条目的 run link | 点击 | 同上一行 |
| History 栏 → Timeline 条目的字段/产物 | 点击 | 若有 run link → 打开该 run 的 Result review 并定位/高亮对应 field 卡片或 artifact 行；无 run（人工编辑）→ 不跳转 |
| Run detail → Run history 列表行（现有 `dispatch-run-history`） | 点击 | 切换到该 run 的 Result review；每行显示 review 状态与采纳计数 |
| Run detail → 「Open Result review」 | 点击 | `active_tab="review"`，当前 run |
| Result review → Field proposal checkbox / Artifact checkbox | 勾选 | 仅更新本地选择状态（不改 task）；Adopt selected 才写 |
| Result review → `Adopt selected` | 点击 | 调 adopt API；成功后刷新 run detail 与 store；页面停留 review 显示 decision 记录 + 冲突提示 + 「查看 Task」按钮 |
| Result review → `Not adopt / Dismiss` | 点击 | 调 dismiss API；刷新显示 dismissed decision；不改 task |
| Result review → 「查看 Task」/ 任务标题（现有 `onOpenTask`） | 点击 | 打开 Task detail dialog（展示更新后的字段 + Artifacts/Evidence + History）；必要时返回 agent panel 保留 active_run |
| Task detail → Artifacts/Evidence 里的 artifact 卡片 | 点击卡片或 `Open run` | 打开 Artifact 详情 popover（见 §4.6）；popover 的 `Open source run` → 打开 Agent panel，`active_tab="review"`, `active_run=artifact.run_id`, 高亮 artifact 行 |
| Artifact popover → `Copy location` | 点击 | 复制 `location` 文本到剪贴板，按钮短暂显示 `Copied`（2s） |
| Artifact popover → location 为 http(s) URL | 点击 `Open link` | `window.open(url, "_blank", "noopener,noreferrer")`；非 URL 不显示该按钮 |
| Task detail → History（现有 `detail-history` 按钮） | 点击 | 打开 History dialog；agent 事件（field_changed metadata.agent_run_id / artifact_adopted）显示 run 链接，点击打开 Agent panel 对应 Result review |
| Task detail → 字段旁的 `agent · run-xxx` 链接 | 点击 | 打开该 run 的 Result review（只读回放） |
| Agent panel 顶部 `History & runs` 按钮（同入口） | 点击 | 展开/收起左侧 History 栏（aria-expanded 同步）；不改变当前 tab |
| Agent panel → Templates tab | 切换 | 模板编辑器；保存更新 `config/agent-prompts.json`；正在编辑的 prompt 草稿不受影响（沿用现有提示/重载逻辑） |
| Templates → Manage / 返回 | 现有逻辑 | 保持 |
| Templates tab / Launch tab 的 `Manage templates…`（现有） | 点击 | 现有行为；需支持新 schema 编辑 |

### 3.3 无 run / 运行中 / 错误状态

- 无 run：`History & runs` 徽标 `0`，History 栏空态「No agent runs yet. Launch an agent to get started.」；打开入口时回退 Launch tab。
- run 运行中（`state` active/working）：History 栏该行状态显示 `Running`（蓝色），不可打开 review；Run detail 刷新后若完成自动刷新所在列表（沿用现有轮询/刷新机制 `watch`）。
- Result 未解析（普通报告）：Result review 显示不可采纳提示与 `result_issue`，无勾选/adopt/dismiss 之外：仍可 `Dismiss` 记录决定？按现有：无 result 时不能 adopt，也不记录 decision（保持现有逻辑）；History 栏该行状态显示 `Not adoptable`。
- 网络/API 错误：沿用 `showError` 显示在对应 dialog 的错误区域，不清空选择、不关闭 dialog。
- 采纳时有冲突：返回后刷新 detail，`conflict` 字段卡片高亮 + 顶部汇总「N field(s) not adopted: changed since launch」，已成功的字段/产物正常出现在 Task detail；不整体回滚。

## 4. UI 排版与交互细节（可复现）

基准样式沿用 `static/board.css` 变量（`--canvas #f8f7f4`、`--surface #fff`、`--text #343630`、`--line #e5e6df`、`--accent #52705b`、`--radius 14px` 等）与现有按钮/卡片/dialog 规格；下面是相对现有界面的新增/改动。

### 4.1 入口按钮与顶栏

- **入口位置**：在任务级操作区中，`Launch agent`（或已运行时的 run badge 按钮）**右边紧邻**一个 `History & runs` 按钮：
  - 任务卡 footer（`board.mjs`）：在 `agent-button` / `agent-new` 后追加 `button.agent-history`，文案 `History` 或 `History & runs`，带小徽标数字（该 task 的 runs 数量；有 pending run 时徽标加圆点/数字，如 `2 · 1 pending` 的 title/aria-label）。卡片空间紧张时按钮可只显示 `History` + 数字徽标；tooltip/aria-label 写全 `History & runs for <task title>`。
  - Agent 弹窗 header（右侧 action 组，关闭 × 左边）：同款 `History & runs` 按钮（带数量徽标），用于在弹窗内切换左栏；在所有 4 个 tab 可见；`aria-expanded` 反映 `history_open`。
  - 这两个入口打开同一 panel 状态（见 §3.1）。
- 按钮样式：与 `button.secondary` 同规格（36px 高、9px 圆角、1px `--line` 边框、白底），徽标为 18px 高 pill，`--accent-soft` 底/`--accent-dark` 字，字号 10px。激活（history 展开）时按钮背景 `--accent-soft`、边框 `#cfe0cd`。
- 图标可用现有 `history`/`list` 内联 SVG；不引入第三方图标库。

### 4.2 Agent 弹窗内的左侧 History 栏

- 位置：Agent dialog 内容区**左外侧**（`dialog-shell` 的左侧，与面板顶/底对齐）。展开时占用独立列（约 330px 宽），**不覆盖**主面板内容；收起时不占空间。实现建议：弹窗容器改为 flex 行：`[history-dock (330px or 0)] [dialog-shell]`，用 class `history-open` 控制；遮罩 `dialog::backdrop` 不变。窄视口（<1120px）历史栏可作为 dialog 内左侧覆盖层（`position:absolute; left:0; top:0; bottom:0; z-index`），主面板不重排；`<860px` 时 History & runs 打开为全宽覆盖层/抽屉并带关闭 ×。
- 顶部：eyebrow `Task history · agent runs`；task title（单行截断，title attr 完整）；小徽标 `In progress`（当前 status，绿） + `task_id` mono，右侧 `×` 关闭历史栏（30×30 icon button，`aria-label="Collapse history column"`）。
- 分段 tabs：`Agent runs (N)` / `Timeline`，下边框 1px `--line`；选中项 `--accent-dark` 文字 + 2px 下边框；未选中 `--muted`。点击切换 `history_tab`。
- 面板 body 独立滚动（`overflow:auto`），与主面板滚动无关；最大高度对齐 dialog 内容高度（约 `84vh`）。
- **Agent runs 行**（每 run 一张圆角 9px、1px 边框卡片，竖向 gap 8px；当前 `active_run` 卡片 `--accent-soft` 底 + `--accent-dark` 边框）：
  - 第一行：`template_label`（加粗） + stage badge（`backlog/defining/in_progress/blocked/delivering/specialist` 或中文对应） + review 状态 badge：`Awaiting review`（蓝）/ `Adopted`（绿）/ `Partially adopted`（琥珀）/ `Dismissed`（灰）/ `Not adoptable`（灰）/ `Running`（蓝）。顺序按 UI 紧凑换行。
  - 第二行（11px muted）：`run.id` mono · `completed_at`（或 created_at）
  - 第三行：`{n}/{total} fields · {m}/{k} artifacts`（若有冲突追加 `· {c} conflict`）
  - 第四行：`Result review <待处理/已决策>` + artifacts 数量与 kind 列表（去重：`commit, file, benchmark`）。可选 clickable 子链接 `Run detail` 切到 run tab。
  - 点击行 → `active_tab="review"`、`active_run=run.id`、不收起历史栏。
  - 空态：虚线圆角框居中 `No agent runs yet. Launch an agent to get started.`
- **Timeline**（倒序列表，条目样式：左侧时间 92px 灰 11px，右侧事件；条目间虚线分隔）：
  - 合并投影：`ledger runs` 的 `run launched`（蓝 badge，文案 `Launch <template_label>` + mono run 链接）与 `run finished`（可选，状态 chip） + history 的 `field_changed`（绿 badge `field`，`Updated <field>` · before/after 已记录） + `artifact_adopted`（badge `artifact`，`Adopted <label> (<kind>)`）；dismiss 从 run decision 投影 `Dismissed result`（灰 badge）。
  - 每条附 run 链接（下划线 accent-dark mono），点击打开该 run Result review；run 已存在时下附小字 `<template_label> · <stage>`。
  - 空态同正常消息。
- 底部 hint 条（10.5px faint，上边框）：左 `Opened from History & runs`（或 `Inside agent panel`），右 `Click a run to replay review`。

### 4.3 Launch agent tab（在原表单项上改造）

沿用现有布局顺序：header → 4 flow tabs → dialog-body（task strip、dispatch-grid、template block、Complete prompt、Prepared plan、note）→ footer。改动：
- **Template tabs**（`#dispatch-template-tabs`，保持一排可换行）：每项两行：`label` + `★`（当模板 stage 与 task 当前 status 匹配时；推荐规则：`backlog→backlog`, `defining→defining`, `in_progress→in_progress`, `blocked→blocked`, `delivering→delivering`；不匹配不阻断）；第二行小字 `<stageLabel> · N fields · N artifacts`。`None` 项保留为 `None`。选中项深绿底白字（现有样式）。
- 选中模板后在 tabs 下方显示信息卡（可用现有 panel 样式，两列网格）：
  - 左列：`label` + stage badge；`阶段目标：<objective>`（加粗小标题）；`hint`（muted）；`target_fields` 标签行（`chip.field`，11px mono pill，`--accent-soft` 底 `--accent-dark` 字）；`expected_artifacts` 标签行（`chip.artifact`，淡紫底 #f1eef8、边框 #d9d1ec、文字 #5b4a82）；提示小字 `可额外返回其他字段建议或 open questions；不匹配 stage 也不阻断 launch。`
  - 右列：任务快照（`task_snapshot` 或现有 `#dispatch-prompt-body` 渲染来源）：status badge + priority badge；字段列表 mono 逐行 `field : value || "—"`；近期 artifacts 摘要（仅已采纳的最近 5 个：`kind/subtype · label`，无则 `暂无`）。右列 max-height 230px 内滚动。
- **Complete prompt** textarea 不变（`id=dispatch-prompt-body`，16 行，100KB 上限）：模板自动渲染内容见 §2.4；用户编辑后以编辑值为准，footer 同步逻辑沿用现有。下方 muted hint 保留。
- **Prepared plan**（`<details open>`）：在现有字段表格/列表中加入：`Template id / label`、`Stage`（注：仅推荐分组）、`target_fields snapshot`、`expected_artifacts`、`prompt_hash`/`input_hash`、`task context` 摘要。Prepare 后按钮禁用规则沿用现有；`Launch agent` 主按钮在批准后调用现有 approve 流程。
- 表单校验错误显示在 `#dispatch-error`；不改变 launch 的门禁（Today / worktree / Orca 安全校验沿用现有）。

### 4.4 Run detail tab

- 头部：`AGENT RUN` eyebrow、run id（mono）、template label + stage badge、当前 state/review 状态 badge（`done · awaiting review` / `done · reviewed` / `Running` / `Failed`）。
- 两列信息卡（沿用现有 detail 布局）：左列 `dl` 键值（Run id、Template、Stage、Target fields、Expected artifacts、Worktree/branch、Base、Agent/model、Result collected at、review status + `Open Result review` 链接）；右列 Prompt snapshot（mono 滚动框，复用现有）。
- 原始结果区：标题 `Raw run record (opaque — not board data)` + 路径 `.kanban-dispatch/ledger.json · results/<run_id>.json`；`Final message` JSON 摘录在 `<pre>`（max-height 220px 滚动）。继续保留现有 `changes`（commits/files）区域与 `Open in Orca` / `Refresh` / `New run` footer 按钮。
- Run history 列表（如果保留在 Run detail 内）：每行加 review 状态 badge + 采纳计数，点击切到该 run Result review（与 §4.2 行一致的数据投影；空间允许时保留，否则折叠为「View all runs」打开 History 栏）。不得出现两套不一致状态。

### 4.5 Result review tab

布局自上而下；所有只读回放与待审状态共用组件，仅交互控件开关不同。

1. **Header/binding 区**：
   - eyebrow：`Result review`（历史 run 追加 ` · 历史 run（只读回放）`）；H2：待审 `按字段 / 产物多选采纳`，只读 `已决策的 Result review`；hint 说明 `Template 建议字段 ≠ Agent 返回字段 ≠ 最终采纳字段`。
   - 右侧状态 badge：`pending`（灰）/`adopted`（绿）/`partially_adopted`（琥珀）/`dismissed`（灰）。
   - 信息条面板（圆角 10px 边框，一行 wrap badges）：`Run ID: <mono>`、`Task: <title> · <mono id>`、`Template: <label> · stage <stage>`、`Contract: <schema>`、`Decision: <status>`；下方 summary 文本（12px，行高 1.55）；Open questions 行（chips）。
   - 无 result：显示 issue 文本 + 普通报告说明，不显示勾选/adopt 栏。
2. **Field proposals 区**：
   - 区标题 `Field proposals (N)`；右侧（仅待审）checkbox `模拟冲突` 仅存在于原型，不在生产 UI 显示；实现无此控件。
   - 每个 proposal 一张卡片（圆角 10px、1px border、内边距 12px，selected 时左边框 3px accent 内嵌阴影 `box-shadow: inset 3px 0 0 var(--accent)` + 边框 #a9c3ab；adopted 只读卡片浅绿底 #f7fbf5；dismissed 只读降低透明度 .75；conflict 卡片 #fdf7f6 底 + 边框 #e0a79e）。
   - 卡片头行（可换行，gap 8px）：checkbox（15px，`accent-color: var(--accent)`；只读时 disabled）→ `chip.field` 字段名（mono 11px）→ 来源 badge：在 `target_fields` 内显示 `target_field`（绿），否则 `额外建议 · 默认不选`（灰）→ 采纳语义 badge：`description` 显示 `追加到 description 顶部（保留旧内容）`（蓝），其他 `替换字段值`（灰）→ 只读时状态 badge（adopted green / dismissed gray / conflict red）→ 冲突时 `冲突：launch 后已被修改` 红 badge。
   - `Reason · <reason>` 行（12px，前缀 muted）。
   - before/after 两列（窄屏 1 列）：左 `Before · 启动时服务端快照`（灰底 #f7f7f5，muted 字，空值显示 `（空）`），右 `After · proposal.content`（浅绿底 #f6faf4，边框 #d6e4d2）；两者 `white-space:pre-wrap`，最大高度 160px 内滚动，顶部 10px 大写字标签。
   - Evidence 行：`code` 小标签（mono 10.5px，soft 底，5px 圆角，1px border），每个 evidence 一个。
   - 勾选逻辑：待审默认勾选所有字段名在 template`target_fields` 内的 proposal；额外 proposal 默认不勾选。用户可任意勾选/取消；取消/勾选只更新本地选择状态与底部计数，不调 API。
   - 只读：checkbox 反映 decision（adopted=checked，冲突/未采纳=unchecked，disabled）。
3. **Artifacts / Numbers 区**：
   - 标题 `Artifacts / Numbers (N)` + hint：`未勾选的 artifacts 仍保留在 Run detail 中，不丢失；勾选的会写入 task.artifacts + history provenance。kind 固定小词表，subtype 为建议细分；未知 kind 归入 other 并保留 raw_kind。`
   - 表格（容器 1px 边框圆角 10px、`overflow-x:auto`；表头 10.5px uppercase muted，下边框 line；行间 `#f0f1eb` 分隔；末行无边框）列：checkbox 34px | `Kind / subtype` | `Label / Summary` | `Location` | `Metrics`。
   - 行内容：checkbox；`chip.artifact` 显示 `kind` + 若 subtype 存在 ` / subtype`，下方小字 `预期 kind`（当 kind 在 `expected_artifacts` 内）或 `额外产物`，只读时追加状态 badge；标签列加粗 label + muted summary；Location mono 可换行；Metrics 行用小 mono pill `name = value unit`（accent-soft 底/边框 #d3e0ce），无则 `—`。
   - 默认勾选：artifact.kind 在 `expected_artifacts` 内的项；额外产物默认不勾选。只读 disabled。
4. **Decision 区 / 底部操作栏**：
   - 待审（pending）：sticky 底部操作条（`position:sticky; bottom:0`，白底半透明 backdrop blur，1px 边框圆角 12px，上阴影）：左侧统计 `已选 X 个字段 · Y 个 artifacts` + muted 小字 `（默认选中 target_fields 内字段 + 预期类型产物）`；右侧按钮 `全选`（quiet）→ `Not adopt / Dismiss`（danger：文字 #a44e43，底 #f8ecea，边框 #e7c1ba）→ `Adopt selected`（primary；无选中时 disabled）。`全选` 选中全部 proposal + 全部 artifacts；`Dismiss` 需二次确认（沿用现有 confirm 或直接调现有 dismiss 流程；确认文案 `Dismiss this result? The task will not change.`）。
   - 成功后/只读：显示 decision 面板（浅绿 tinted 底 #eaf1e9/边框 #cfe0cd）：标题 `Decision recorded`（历史回放时标注 `（历史，只读）`）+ 说明 `partial adoption：只写入勾选的字段与产物；其余字段/产物保留在 Run detail，不进入 task。` + decision JSON `<pre>` mono 滚动；有 conflict 时附加黄色告警块 `冲突字段未写入，需人工合并：<fields>`；按钮 `查看当前 Task →`（primary）打开 Task detail；历史回放时追加 `返回最新待审 run` secondary（若有 pending run）。
   - 采纳后不自动关闭 dialog；由用户点 `查看当前 Task` 或目的入口跳转。

### 4.6 Task detail 改动与 Artifact 详情

- Task detail（`#task-detail`）新增独立区块 **`Artifacts / Evidence`**（放在现有描述/Agreement/讨论区之后、footer 之前；位置与现有折叠区一致，保持滚动）。
  - 区块标题 `Artifacts / Evidence (N)` + hint `采纳自 Agent result 的交付物；点击查看详情或打开来源 run。`
  - 任务 `artifacts` 为空：虚线空态 `No adopted artifacts yet. Adopted artifacts from Result review appear here.`
  - 每个 artifact 卡片（1px border、radius 10px、padding 10–12px）：头行 `chip.artifact kind/subtype` + 加粗 label + badge `source: <source>` + mono badge `run: <run_id>`；第二行 summary（muted）；第三行 location（mono）+ metrics pills；底行 `template: <template_id> · adopted_at: <...> · 打开 run review`（链接按钮）。
  - 点击卡片（或 `打开 run review`）：打开 Artifact 详情 popover；`打开 run review` 直接作为跳转（见 §3.2 矩阵）。同时 `run review` 链接打开 agent panel 的 Result review（`active_run=artifact.run_id`）。
- **Artifact 详情 popover**（Task detail 与 Result review 的 artifact 行共用；可从外部调用 `openArtifactDetail(artifact, {taskId, runId})`）：
  - 小 dialog/popover（宽 ~420px，白底，1px line，radius 12px，阴影）：
    - 头部：`chip.artifact kind / subtype` + label（加粗）+ 关闭 ×；
    - `Summary`：summary 段落；
    - `Location`：mono 文本块 + `Copy location` 按钮（复制成功显示 `Copied` 2s；clipboard 不可用时回退选中文本提示）；若 location 匹配 `^https?://` 额外显示 `Open link ↗` 按钮（新标签页，`rel="noopener noreferrer"`）；
    - `Metrics`：小表格或 pill 列表（name = value unit），无则 `—`；
    - `Provenance`：`run_id`（链接 `Open source run`）、`template_id`、`adopted_at`、`source`、raw_kind（仅 other 时显示 `raw: <raw_kind>`）、tags（若有）、attrs（键值表，若有）；
    - 底部：`Open source run`（primary/secondary）→ 打开 Agent panel 的对应 run Result review；`Copy location` 与 `Close`。
  - Esc/点击外部关闭 popover，不关闭 Task detail。
- **History（现有）**：`artifact_adopted` 事件渲染为 `Adopted artifact <label> (<kind>)`；`field_changed` / `artifact_adopted` 的 metadata 有 `agent_run_id` 时显示 run 链接，点击打开 Agent panel 对应 Result review（若 dialog 打开则切换；否则打开）。
- **Task 字段区**：字段值被 agent 采纳后无需额外 badge 持久化；可通过 history 关联渲染 `agent · <run_id>` 小链接（从 store 的事件/run 数据计算，或从 task 最近一次 field_changed metadata）。至少 Artifacts 卡片和 history 提供 run 跳转。
- **Agent 快照摘要**：`task_context`（`orca_dispatch.task_context`）与 `render_task_snapshot` 增加「近期 artifacts」段落：只列最近 5 个已采纳 artifacts（`kind/subtype: label — location`，附 metrics 一行），总字符上限约 1200，超出截断并注 `…N more`；不把完整 artifact 列表塞进 Prompt。

### 4.7 Templates 管理（现有 Settings 编辑器）

- 模板编辑表单字段改为：`id`（slug，编辑已有模板不可改）、`label`、`hint`、`stage`（下拉 6 项）、`objective`、`target_fields`（多选/标签输入，选项来自字段白名单且禁用 `class`）、`expected_artifacts`（多选 kind）、`prompt`（textarea）。保留 footer 全局编辑。
- 列表/保存继续走 `GET/PUT/POST/PATCH/DELETE /api/agent-templates`（可保持旧路径名，payload 换 schema v2）；保存时写 version 2 文件；提供 `Save`/`Delete`/新建/重命名逻辑沿用现有。
- 模板列表项显示：`label` · stage · `N fields · M artifacts`。

## 5. API 汇总（改动/新增）

沿用现有路由，不引入新前缀：

| 方法/路径 | 变更 |
| --- | --- |
| `GET /api/agent-templates`（/`agent-prompts`） | 返回 v2 schema（含 footer/version/result_schema）；旧模板读时归一化 |
| `PUT/POST/PATCH/DELETE /api/agent-templates...` | 校验/写 v2 schema（§2.1） |
| `GET /api/tasks/{task_id}/dispatch/options` | `templates` 为 v2 模板；补 `task_snapshot`（可复用现有）、近期 artifacts 摘要、`task_status`、`template_recommendation`（当前 status 推荐模板 id，如 `in_progress→start-development`） |
| `POST /api/tasks/{task_id}/dispatch/prepare` | request 仍用 `template_id/prompt/footer/...`；响应 plan 带冻结模板快照字段；prompt 渲染见 §2.4 |
| `POST /api/dispatch/plans/{plan_id}/approve` | 不变（hash 校验）；plan 新字段纳入 input_hash/prompt_hash 计算方式按现有实现保持稳定（若新字段影响渲染 prompt，hash 自然变化） |
| `GET /api/dispatch/runs` | 列表项增加模板快照 + 归一化 decision/decision_status/result_schema/counts（按 task 过滤已支持 `task_id`） |
| `GET /api/dispatch/runs/{run_id}` | 返回 v2 读模型（proposals+artifacts+before）、归一化 decision、`result_adoptable`、历史只读标志；v1 兼容归一化 |
| `POST /api/dispatch/runs/{run_id}/adopt` | 新 body `{result_hash, fields:[], artifacts:[]}`，语义见 §2.5；返回 state |
| `POST /api/dispatch/runs/{run_id}/dismiss` | 记录全 dismissed decision v2；不动 task |
| `GET /api/history` | 无需改；返回 events 包含 `artifact_adopted`；前端 history 渲染适配 |
| `GET /api/state` | 包含 `task.artifacts`（自动） |

## 6. 实施拆分与文件清单

1. **数据/契约层**
   - `agent_results.py`：`wait`/`when` 字段与 guidance；v2 解析与校验；artifact 规范化（kind 词表、other+raw_kind、metrics/tags/attrs 校验）；v1 解析/归一化读模型；`normalize_decision`；`agent_record` 保持。
   - `agent_workflow.py`：模板 v1→v2 校验/兼容加载；默认模板更新（`config/agent-prompts.json`）；`render_launch_prompt`/`render_task_snapshot`/`render_output_contract` 改 v2。
   - `config/agent-prompts.json`：升级 version 2 + 默认阶段模板（表格 §2.1）。
   - `orca_dispatch.py`：prepare_plan 冻结模板快照；ledger run 复制字段；`get_run_detail` / `public_run` / `parse_run_result` 输出 v2 读模型（补 before）；`options_for_task` 补推荐模板与 v2 templates。
2. **服务端事务层**
   - `main.py`：`dispatch_adopt` 多字段+artifacts+冲突+decision；`dispatch_dismiss` v2；`agent_templates` API schema 校验；`log_artifact` helper / `log_change` 复用。
   - `history_migration.py`：`collect` 识别 artifact 事件并写入 `history.json`；legacy 模式 action_log 兼容。
3. **前端**
   - `static/index.html`：dispatch dialog 增加左侧 history dock 容器与 header 按钮；模板编辑器字段；task detail 增加 Artifacts/Evidence 区块与 artifact detail popover、history 容器无需新 dialog（复用 `#history-dialog`）。
   - `static/js/agent-templates.mjs`：模板 v2 编辑/渲染（`templateDraft`、`renderOutputContract`→v2、`renderLaunchPrompt`）。
   - `static/js/dispatch.mjs`：templates 按 stage 推荐排序/星标；结果审阅渲染重构（多字段卡片、artifacts 表格、多选状态、adopt/dismiss 请求）；Run detail 字段；右入口 & 左 History dock 状态、Runs/Timeline 数据组装与跳转；只读回放；artifact popover 触发。
   - 新模块（建议）`static/js/agent-history.mjs`：History dock 渲染与投影（runs 行 / timeline 合并 / counts / 状态 badge），供 dispatch 与 task detail/app 复用。
   - `static/js/agent-run.mjs`：run 状态文案、decision 状态解析、模板 label 等兼容辅助更新。
   - `static/js/board.mjs`：任务卡 agent 按钮右侧新增 `History & runs` 按钮（点击打开 panel 的 review+history）。
   - `static/js/task-detail.mjs`：Artifacts/Evidence 区块渲染、artifact 详情 popover、`artifact_adopted` history 展示、run 链接跳转（通过回调/事件接到 app）。
   - `static/js/app.mjs`：把新的 `openAgent(taskId, {tab, runId, historyOpen, focusArtifact})` 接到 dispatch，处理 `onTaskHistory`/artifact 跳转回调。
   - `static/board.css`：history dock、run rows、readonly/conflict 卡片、artifact 表、decision bar、artifact popover、模板 chips 等样式（数值参照原型与 §4）。
4. **测试**
   - `tests/` 后端：新增/更新单测覆盖 §7 验收条目（v2 parse 各失败分支、artifact 规范化、adopt 多字段/冲突/partial/幂等、description 追加、history artifact 事件、模板校验兼容、v1 读模型、plan 冻结快照、run detail 输出）。
   - 前端 Node 测试（`tests/*.test.mjs`）：projection 纯函数（runs 状态/count/timeline 合并、decision 默认选择、artifact 展示/复制判定、prompt 渲染 v2、模板 schema 迁移）。
   - 浏览器测试（`tests/*-browser.mjs` 或 DOM 检查）：按 `AGENTS.md` 用 `tests/browser_server.py`，不要用个人 server；验证左栏展开不遮挡主面板、勾选/采纳/冲突/只读回放、跳转链接可用、Esc 顺序。
   - 手工冒烟：使用浏览器 server 的测试 workspace，不修改个人 `data.json`/`history.json`。

## 7. 验收标准（实现完成必须全部满足）

1. 新 run 的 Prompt 自动包含：阶段目标、任务快照、`target_fields`、`expected_artifacts`、`kanban.result.v2` 示例（含多 proposal 与带 metrics 的 artifact）；Prompt 可编辑且发送原文；无模板也可 launch（target_fields/expected_artifacts 为空时输出契约仍为 v2）。
2. 模板 tabs 按 stage 分组推荐、当前任务 status 对应模板默认选中并带 ★；stage 不匹配不阻断；旧模板文件读入不报错、保存后升级为 v2。
3. `kanban.result.v2` 正常解析给出多个 proposals + artifacts（kind/subtype/metrics/tags/attrs/raw_kind）+ evidence/open_questions；缺 schema/非法字段/重复字段/非法 metrics/超限/非 done 均解析失败并给出 `result_issue`，不展示可采纳操作。
4. Result review：默认仅勾选 target_fields 内 proposal + 预期 kind artifacts；可任意取消/全选；`Adopt selected` 只写选中项；未勾选 artifacts 不进入 task 但仍在 Run detail；`Dismiss` 不改 task。
5. 多字段采纳原子性：成功字段写入 + description 顶部带时间/run 记录追加 + 每个字段一条 `field_changed` history（带同一 `agent_run_id`）；artifacts 追加到 `task.artifacts`（id 去重、字段齐全）并为每个 artifact 写一条 `artifact_adopted` history；未选中/冲突项在 decision 中有 dismissed/conflict 条目。
6. 冲突：逐字段检查 launch 时 before；被改动字段不覆盖、标 conflict，其余选中项照常采纳，decision `partially_adopted`，UI 显示冲突告警；重复 adopt 相同选择幂等，不同选择 409。
7. v1 兼容：旧 run 的 detail 正常显示归一化 proposals/artifacts=[]；未决策 v1 run 仍可按单字段采纳；历史数据文件不被重写。
8. 左侧 History 栏：入口位于 `Launch agent` 右侧（任务卡与弹窗 header）；点击展开/收起，不覆盖主面板（窄屏除外，允许覆盖层）；展开状态跨 4 个 tab 保持；Runs 行显示模板/状态/计数/kind 并可切换任意 run（历史只读回放，pending 可审）；Timeline 合并 run + 字段 + artifact 事件，所有 run 链接均可回到对应 Result review；Esc 先收栏。
9. 跳转矩阵（§3.2）逐条可用：Task 卡/弹窗入口、Run detail ↔ Result review、Task detail artifact → 详情 popover → 来源 run、History 事件 → run、模板管理入口；不出现“打开的 run 与高亮/底部状态不一致”。
10. Artifact 详情：查看 kind/subtype/label/summary/location/metrics/provenance；location 可复制；http(s) 可新标签打开；其他 path/sha 只复制不尝试读取本地文件；other 类型显示 raw_kind；`Copy location` 成功有视觉反馈。
11. 数据安全：所有写操作在 `LOCK` 与现有事务路径内；`data.json`/`history.json` 配对校验通过；daily backup 行为不被绕过；不修改 AGENTS 约束（无 npm 安装、不建 `.env` 等）。
12. 回归：现有测试套件（后端 unittest + 前端 node）全绿；`docs/agent-stage-playbook-plan.md` 与原型保持更新（若实现细节与原型有差异，在 plan 文档记录）。

## 8. 给实现 Agent 的执行提示

- 先读：`AGENTS.md`、`CONTEXT.md`、`docs/agent-stage-playbook-spec.md`（本文）、`docs/agent-stage-playbook-plan.md`、`docs/prototypes/stage-playbook-prototype.html`、`agent_results.py`、`agent_workflow.py`、`orca_dispatch.py`、`main.py`（dispatch 相关段）、`history_store.py`、`history_migration.py`、`static/js/{dispatch,agent-templates,agent-run,task-detail,board,app}.mjs`、`static/index.html`、`static/board.css`、`tests/test_statuses.py` 及现有 dispatch 相关测试。
- 建议按 §6 的 1→2→3→4 顺序提交；每步跑对应聚焦测试，最后全量回归。
- 不要动个人 `data.json` / `history.json` / `backups/` / `.kanban-dispatch/` 真实运行数据；测试全部使用临时路径（遵循 `AGENTS.md` 的测试隔离规则）。
- 原型文件是 throwaway 参考，不是生产文件；不要把它接进生产路由。
