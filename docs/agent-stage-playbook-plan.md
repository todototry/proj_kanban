# Agent Launch：阶段型 Playbook 与多字段/产物 Result contract（规划 v2）

> 状态：方向已确认。实现级规格见 `docs/agent-stage-playbook-spec.md`（施工以此为准）。
>
> 状态：方向已确认，进入交互细化。原型见 `docs/prototypes/stage-playbook-prototype.html`（throwaway，不持久化、不调 API）。

## 1. 一句话结论

把 Agent Launch 从「优化某一个字段的模板」升级为「**完成一个阶段任务**」：模板 = `stage` + `objective` + `target_fields` + `expected_artifacts` + `prompt`；结果契约升级为 `kanban.result.v2`（多字段 proposal + artifacts/metrics）；Result review 支持按字段/产物多选采纳；采纳的产物进入 `task.artifacts`，下一轮 Launch 吸附摘要，形成闭环。
`AI improve task` 保持单字段文本优化入口，两者不重叠。

## 2. Template 模型

```json
{
  "id": "start-development",
  "label": "Start development",
  "hint": "Implement the agreed task and report verified artifacts.",
  "stage": "in_progress",
  "objective": "完成已约定的实现并验证结果",
  "target_fields": ["approach", "find", "risk", "ship", "description"],
  "expected_artifacts": ["commit", "file", "test_result", "benchmark"],
  "prompt": "..."
}
```

- `stage` 仅用于 tab 排序/推荐与分组，**不做门禁**；状态不匹配只提示不阻断。
- `target_fields` 是期望返回集合，不是白名单上限：Agent 可额外建议字段，最终逐字段按白名单校验。
- `expected_artifacts` 按 **kind** 匹配（不按 subtype），告诉 Agent 本阶段应产出什么证据/产物。

| 阶段 | 目标 | target_fields | expected_artifacts |
| --- | --- | --- | --- |
| Backlog | 判断是否值得推进，补齐问题与价值 | `pain`, `value`, `description` | note |
| Defining | 形成可执行的工作约定 | `scope`, `deliverable`, `criteria`, `who`, `description` | note（`class` 仍由人决定） |
| In progress | 实施并记录开发事实 | `approach`, `find`, `risk`, `ship`, `description` | commit, file, test_result, benchmark |
| Blocked | 找到阻塞原因与下一步 | `stuck`, `wait`, `when`, `next`, `attention_note` | note, link |
| Delivering | 验证交付与后续动作 | `verify`, `fit`, `next`, `description` | test_result, benchmark, report |
| Specialist | 专项补充（Investigate / Assess risk / Verify delivery） | 按模板 | 按模板 |

保留专项模板作为补充；Archived 默认不推荐 launch。

## 3. Launch 交互

1. 打开 Launch agent：渲染 task snapshot（含当前 status）。
2. Template tabs 仍是一排，每项显示 stage + `N fields · N artifacts`；当前状态对应的模板默认选中并标 ★，其余可任选。
3. 选中模板后 Prompt 自动包含：阶段目标、任务快照、`target_fields`、`expected_artifacts`、`kanban.result.v2` 输出契约示例、footer；全部可编辑，最终发送完整原文。
4. Prepared plan 冻结：template id/label/stage、target_fields、prompt & footer、task context（before 基准）、worktree/branch/base/agent/model。
5. 与现状一致：prepare 不等于启动；启动不等于改状态。

## 4. `kanban.result.v2` 与 Result review

- 旧 `kanban.result.v1` 保持可读（读取时转内部结构，不改历史）。新 run 只出 v2。
- `before` 只由服务端用冻结快照提供，不信任 Agent 传入。
- 解析失败/缺契约：普通报告，不可采纳。

Review 页结构：

- **Header / Binding**：Run ID、task 标题 + id、template label + stage、contract、decision 状态（pending / partially_adopted / adopted / dismissed）。
- **Field proposals**：每字段一行/卡片：勾选、field、target 或“额外建议”、reason、before/after（可展开）、evidence。默认只选 `target_fields` 内的 proposal；额外建议默认不选。`description` 明确标注「新记录追加到顶部」；其他字段按替换。
- **Artifacts / Numbers**：表格展示 kind/subtype / label+summary / location / metrics；可勾选。预期 kind 产物默认选中，额外产物默认不选；未勾选的仍留在 Run detail。
- **Decision**：
  - `Adopt selected`：原子写入选中的字段 + artifacts + history；逐字段冲突检查（launch 后字段被改则标冲突不覆盖）。
  - `Not adopt / Dismiss`：只记录 run decision，不改 task。
  - 每个采纳字段生成独立 `field_changed` history 记录（同一 `agent_run_id`）；采纳 artifact 生成 provenance 记录。

Decision 形态：

```json
{
  "status": "partially_adopted",
  "fields": { "scope": { "status": "adopted", "result_hash": "...", "at": "..." }, "risk": { "status": "dismissed" } },
  "artifacts": { "0": { "status": "adopted", "at": "..." } }
}
```

## 5. 入口与导航：History / Agent List / Result review 互通

Agent Launch 的 4 个 flow 阶段（Launch agent / Run detail / Result review / Templates）都在**同一个弹出 panel** 里。History / Agent List 不做悬停抽屉，也不覆盖主面板：它是紧贴弹窗**左外侧的一个可展开栏**，四个 tab 共用同一个。

1. **入口放在 `Launch agent` 按钮右侧；点击展开弹窗左侧的 History 栏（纯点击，无需 hover）**
   - 入口形态：顶栏按钮组 `[✨ AI improve] [Launch agent] [History & runs · N]`，`History & runs` 在 `Launch agent` 右边，带 run 数量/待审徽标；点击切换展开/收起（`aria-expanded`）。
   - 展开态：在 Agent 弹窗边界**向左展开** 320–340px 的 History 栏（历史栏在主面板外侧，不遮盖主面板内容；桌面上主面板位置保持不动，空间不足时窄屏可退化为面板内覆盖层）。
   - 收起方式：再点 `History & runs` 按钮，或点历史栏标题栏的 `×`；`Esc` 若历史栏展开则先收历史栏，再按才关弹窗。
   - 展开状态在 4 个 tab 间保持；切换 tab 不收起历史栏。
   - 纯点击交互：hover 只做按钮 hover 态，不触发展开，也不需要 hover 延迟/防误触逻辑；键盘 Enter/Space 与触屏一致。
   - 面板内容：
     - **Agent runs**（Agent List）：task 级所有 run，每行显示 template label + stage、run id、完成时间、Result review 状态（Awaiting review / Adopted / Partially adopted / Dismissed）、已采纳字段与产物计数 + 产物 kind。点击任意 run 切到该 run 的 **Result review**；历史 run 只读回放当时冻结的 snapshot/template/before/decision，不重新采纳。
     - **Timeline** = task 级 History：按时间倒序展示 run launched、逐字段 field_changed、artifact_adopted、dismissed；每条记录带 run 链接，点击回链 Result review。
   - 展开后建议保持打开，点 run 切换时历史栏不收起（方便连续切换历史）。
2. **Agent 窗口 Run detail 的 Run history 列表（已有 `dispatch-run-history`）**：与左侧栏的 Runs 使用同一个投影，每行补 review 状态/采纳计数，点击即切到该 run 的 Result review。保留 Run detail 的完整冻结快照、原始 final message 和「Open Result review」。
3. **Task detail 的 History 按钮（已有 `detail-history`）**：打开同一份 board 侧历史；agent 相关的 field_changed/artifact 记录链接回 agent panel 中对应的 Result review。
4. **Task detail（原型第 4 步 / 闭环落点）**：字段区 + `Artifacts / Evidence` 区 + History（同一时间线投影）+ 下一轮 Launch 入口；字段和产物上的 run 链接、History 的 run 链接都跳到同一 Result review。

保证：
- 每个专有入口都能看到「各个 run 的 Result review 情况」：左侧栏 Runs / Run history 行的状态 chip + 字段与产物计数；历史 run 可打开只读 review 回放。
- 任务字段、artifact、history 的对应关系一致：字段/产物上的 run 链接、history 里的 run 链接都跳到同一 Result review。
- History 中字段级记录仍逐字段生成同一 `agent_run_id`，不合并成一条。
- 向左展开的区域不盖住主面板；窄屏（<1120px）空间不够时历史栏可退化为主面板内的覆盖层，主面板不重排。

## 6. Artifact 类型体系与兜底

顶层 `kind` 保持**小型固定词表**（用于图标、分组、模板 `expected_artifacts` 匹配）；细分用可选 `subtype`（建议词表，字符串可扩展）；`metrics` 任意 kind 都可带；可选 `tags[]` / `attrs{}` 放额外结构化信息。

| kind | 含义 | 建议 subtype | location 示例 |
| --- | --- | --- | --- |
| `commit` | 提交/PR/合并 | fix, feat, refactor, chore, merge, revert | sha / PR 链接 |
| `file` | 文件/目录变更 | source, test, config, doc, fixture, migration | repo 相对路径 |
| `test_result` | 测试执行结果 | unit, integration, e2e, regression, coverage | 命令或日志路径 |
| `benchmark` | 基准测量 | latency, throughput, memory, cost, failure_rate, accuracy | 报告/JSON 路径 |
| `dataset` | 数据/快照/差集 | input, output, fixture, snapshot, diff | 路径 / URI |
| `report` | 调查报告 | investigation, risk, review, postmortem | 文档路径 / 链接 |
| `metric` | 独立数值指标 | count, ratio, duration, size, rate | 指标名或图表链接 |
| `command` | 可复现命令 | test, build, lint, benchmark, repro, deploy | 命令字符串 |
| `note` | 无文件载体的结论 | decision, open_question, handoff, meeting | 任务字段 / 说明 |
| `link` | 外部引用 | issue, pr, design, dashboard, doc, ticket | URL |
| `other` | 兜底 | 自由字符串 | 任意 |

兜底规则：

- Agent 返回未知/缺失 kind → 服务端规范化为 `other`，**保留 `raw_kind`**（放在 artifact 附加上下文里），`label`、`summary`、`location`、`metrics` 原样保留；UI 用通用 chip 展示，仍可勾选采纳。
- `subtype` 未知不校验、不阻断，按普通文本显示；新增 kind 只需补图标/显示映射，不需要数据迁移。
- `expected_artifacts` 只匹配 kind；subtype 永远不是门禁。
- 只要 `label` 存在（缺省用 location/kind 兜底）就算合法 artifact；完全无法结构化的内容由 Agent 放进 `summary`/普通报告，不伪造 artifacts。
- 后续若出现全新维度（如 `screenshot`、`trace`），先归 `other`/`raw_kind` 积累数据，再决定是否提升为正式 kind。

## 7. 闭环（真实使用流程）

```
任务(Defining) ──Launch: Define task──▶ Run
      │                                   │
      │                         kanban.result.v2
      │                                   ▼
      │                           Result review（多选字段/产物）
      │                                   │ Adopt selected
      ▼                                   ▼
Task 字段更新 + task.artifacts + history（run_id 可回链）
      │
      ├─ 人显式推进 status（如 In progress）──▶ Launch: Start development
      │                                             │
      │                                     产出 commit/test/benchmark + 发现/风险
      │                                             ▼
      │                                     Result review → 更新 task + artifacts
      ▼
人推进到 Delivering ──Launch: Verify delivery──▶ 对照 criteria/artifacts 验证 → 采纳 verify/fit/next
      ▼
Archived（只读回顾，不推荐 launch）
```

- 每轮 Prompt 的 task snapshot 只带最近/摘要 artifacts（kind + label + metrics 摘要），避免 prompt 过长。
- Run/raw message 永远只在 `.kanban-dispatch/` 层；board data 只收用户采纳的字段与产物。
- 历史可从 field/run 回看；冲突时人工合并，不静默覆盖。

## 8. 数据落点与改动范围

| 层 | 内容 | 位置 |
| --- | --- | --- |
| Raw run | final message、解析结果、conversation | `.kanban-dispatch/ledger.json`、`results/<run_id>.json`（不进入 board data） |
| Task 字段 | 采纳的字段替换/追加 | `data.json` + 既有 `field_changed` history |
| Task artifacts | 采纳的 artifacts/metrics（含 subtype/run_id/template_id/source/raw_kind） | 新增 `task.artifacts`（推荐）或先只存 history metadata |
| Config | 阶段模板 + footer | `config/agent-prompts.json`（模板 schema 升级） |
| 代码 | `agent_results.py`（v2 解析/校验/artifacts 规范化）、`main.py`（adopt atomically/冲突/artifacts 存储）、`orca_dispatch.py`（plan 冻结）、`static/js/dispatch.mjs` + `agent-templates.mjs` + `agent-run.mjs` + 新 history drawer 模块 | 既有模块 |

## 9. 交互原型说明

`docs/prototypes/stage-playbook-prototype.html` 用内置 2 个 run（Define task 已采纳、Start development 待审）走完：

- 点击 `Launch agent` 右侧的 **History & runs** 按钮，向左展开 **History / Runs 栏**（不遮挡主面板）；Runs 列表切换任意 run 的 Result review（历史只读、最新可多选采纳）；Timeline 展示字段/产物/run 记录并回链。
- 4 步主流程：Launch（阶段 tabs/Prompt）→ Run 冻结 → Result review（多选、artifact subtype/metrics、冲突模拟）→ Task 字段 + Artifacts + History + 下一轮入口。
- 右下角 STATE INSPECTOR 实时显示内存状态。

运行：

```bash
python3 -m http.server 8099 -d docs/prototypes
# open http://127.0.0.1:8099/stage-playbook-prototype.html
```

## 10. 待确认决策（附建议）

1. 阶段型 Playbook、`stage` 只分组不门禁 → **建议：是**（已确认方向）。
2. 字段表与 `wait` 命名统一 → **建议：按上表**（Blocked 用 `wait`，并修正 contract 不一致）。
3. `kanban.result.v2` 多字段 + artifacts/metrics，v1 仅兼容读 → **建议：是**。
4. Review 多选 + partial adoption → **建议：是**；默认选 target_fields/预期产物。
5. `task.artifacts` 独立持久化 vs 仅 history → **建议：第一版就做 `task.artifacts`**（含 run_id/template_id/source/raw_kind）。
6. `class` 是否允许 Agent 建议 → **建议：继续只由人选择**（或仅作为不默认勾选的额外建议）。
7. `Launch agent` 右侧的 `History & runs` 按钮（点击展开弹窗左外侧的 History 栏，向左扩、不覆盖主面板，无 hover）+ Task detail History 按钮 + Run history 列表多入口共用同一视图 → **建议：是**；纯点击交互，键盘/触屏一致。
8. Artifact 顶层 kind 固定小词表 + 可选 subtype + other 兜底（保留 raw_kind）→ **建议：是**。

## 11. 推进顺序

1. 升级 template schema 为阶段 Playbook（保留当前 UI / 4 tabs，兼容旧模板读取）。
2. `kanban.result.v2` 解析 + 多字段 proposals + artifacts/metrics（含 kind 规范化与 other/raw_kind 兜底；旧 v1 只读兼容）。
3. Result review 多选采纳 + 逐字段冲突 + partial decision + 历史 run 只读回放。
4. `task.artifacts` 存储/展示 + history provenance + 下轮 snapshot 摘要。
5. `Launch agent` 右侧的 History & runs 入口（点击展开/收起左外侧 History 栏）、Run history 列表状态化、Task detail History 回链 Result review。


## 12. 实现记录与和原型的差异（v2 实现完成后）

实现按 `docs/agent-stage-playbook-spec.md` 落地，原型仍仅作 throwaway 参考，不接入生产路由。以下几点记录实际实现与原型/早期规划的差异：

- 生产 Result review 不提供原型中的「模拟冲突」勾选；冲突只来自看板字段在 launch 后被改动的真实服务端检查（200 返回 partial decision，冲突字段跳过并显示在 decision 面板）。
- 现有前端仍保留 `#dispatch-dialog` 与 `#dispatch-run-dialog` 两个 Agent mailbox/dialog，二者共享同一份 `historyOpen` / `historyTab` / active run 状态和同名左侧 History dock；1280px 桌面展开时 dock 位于主面板左侧且不遮挡，≤1120px 才退化为覆盖层。
- 已决策历史 run 只读回放；Task detail 的 Artifacts / Evidence 卡片读取 `task.artifacts`（不复制文件），Artifact popover 作为顶层模态小窗支持 Copy location / Open link / Open source run。
- `agent_results.py` 统一输出 v2 读模型（v1 解析时归一化字段提案且不改历史 ledger）；模板配置保留 v1 内存兼容并在下次保存时写回 version 2。
- `history_migration.migrate` 也会识别 legacy action_log 中带 `_history_event: artifact_adopted` 的行，迁移为 `artifact_adopted` 事件（保留 legacy_row 审计覆盖）。
- Launch 模板 tabs 保留 `None` 的同时新增内置 `Blank` 临时查询项：Complete prompt 初始为空，不注入 template / task snapshot / v2 output contract / footer，内容按用户原文发送；launch 仍使用当前 task 的 worktree/branch，具体 Branch / Worktree 在 Prepared plan 中确认。
- Adopted artifact 持久化从 `task.artifacts` 迁移到按 run 独立的 `.kanban-dispatch/runs/<project_id>/<run_id>/<target_key>/artifacts.json`：每个 run 目录保存该 run 被采纳的 artifact 完整元数据（含 project_id、task_id、target_key、branch/worktree、run/template provenance），因此同一 task 的多个 run、甚至相同 `location`/label 的不同结果可以并存，`data.json` 不再累积 artifact 数组。Task history 仅保留精简的 `artifact_adopted` 引用（label/kind/location/id 等），Task detail 通过 `GET /api/tasks/{task_id}/artifacts` 聚合并读取；旧版 embedded `task.artifacts` 在加载时直接丢弃（开发阶段不做兼容）。
- Run ledger 从单文件 `ledger.json` 迁移到 SQLite `.kanban-dispatch/ledger.sqlite3`：`runs` 表按 `id/project_id/task_id/plan_id/state` 建索引，完整 run 字典作为 `payload` JSON 原样保存，因此数据结构基本不变；列表/active run/artifact 聚合按 project/task 查询，approve 各阶段只 upsert 单个 run 行，不再反复重写整份全部 runs JSON。首次打开若存在旧 `ledger.json` 会一次性导入 SQLite（开发期迁移入口）。
- Board 备份（每日自动、手动 `/api/backup`、迁移/导入前备份）包含 `ledger.sqlite3` 的一致 SQLite 在线快照：split 目录备份写入 `ledger.sqlite3` 并在 manifest 记录 `ledger_sha256`；legacy 单文件备份写入同名 `.ledger.sqlite3` sidecar。
