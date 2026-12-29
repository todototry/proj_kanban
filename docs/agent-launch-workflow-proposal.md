# Agent Launch 提示词与阶段模型优化提案（草稿）

Branch: `feature/agent-launch-prompts`
Worktree: `/Users/I744932/workstreams/categorization/proj_kanban-agent-launch`

状态：已在当前分支实现第一版；运行时行为与配置说明见 `docs/today-agent-launch.md`。

## 现状分析

### 1. Prompt 是单段硬编码，没有可编辑模型

- `orca_dispatch.py` 的 `build_prompt()` 把以下内容拼成一个中文字符串：
  - 通用角色/安全/语言/工作区边界
  - 阶段/模式说明（仅 `implement` / `investigate` 两个分支）
  - investigation 的只读素材范围与 brief
  - 仓库级 `verification` / `run_instructions`
  - 原始任务上下文 JSON（整个 `context`）
  - 最终汇报要求
- UI 只展示冻结后的完整 Prompt（只读 `<pre>`），没有编辑入口；改不了模板，也不能在本次运行里补充/覆盖 Prompt。
- 现有可编辑内容只有：仓库的 `run_instructions` / `verification`、investigate 的 `investigation_brief` / `read_sources`，以及任务字段本身。
- `orca agent launch` 只接受一个 `--prompt` 参数，没有单独的 system prompt 通道。因此“system prompt / task prompt / stage prompt”在服务端实际是一段拼接文本；可以拆成逻辑层，最终仍拼成一条 prompt，但应明确区分“可编辑层”和“不可绕过的安全边界”。
- 同一套 `build_prompt()` 在 board 的 `orca_dispatch.py` 和 skill CLI 的 `.agents/skills/kanban-dispatch/scripts/kanban_dispatch.py` 各有一份，容易漂移。

### 2. 没有显式的阶段/意图模型

- 现有 `MODES = {"implement", "investigate"}`：
  - `implement`：要求 `class=decided` + Who/Scope/Deliverable/Criteria，且非 Backlog/Blocked。
  - `investigate`：只读，允许不完整任务。
- 任务状态 `backlog/defining/in_progress/blocked/delivering/archived` 只参与 readiness 校验，不驱动 prompt 内容；UI 只显示“自动选择模式”，没有全局映射说明。
- 没有 `enrich` 阶段。任务内容充实由另一个独立功能 `task_enrichment.py`（✨ AI improve，`task-enrich-v2` prompt）完成，其 prompt 同样硬编码，与 Agent Launch 没有统一关系。
- 用户无法从设置里看到“当前任务阶段应该用哪种 Agent 意图、每种意图能做什么、需要什么就绪条件”。

### 3. 冻结计划的优点需要保留

- 现有 prepare → 用户查看完整计划/Prompt → approve exact plan 的流程、计划 hash、worktree/分支安全边界、ledger 状态机都是可靠的，应继续保留并扩展到可编辑 Prompt。
- 计划中已有 `context_hash` / `config_hash`；新增模板/阶段配置后必须纳入指纹，模板变更后旧计划应明确失效并要求重新 prepare。

## 建议的目标模型

### 三层概念

1. **任务执行阶段（Board status）**：保持现有 `backlog/defining/in_progress/blocked/delivering/archived`。
2. **Agent 运行意图/阶段（Launch phase）**：显式定义三种（内部 ID 固定，文案可调整）：
   - `investigate`（调研）：只读收集事实、证据、依赖和选项；不改代码、不改任务。
   - `enrich`（充实）：基于调研和仓库上下文，产出可写入任务定义的提案（Scope / Deliverable / Criteria / Who / Approach / Risk / Next / 开放问题）；不实施代码、不自动修改看板。
   - `implement`（实施）：按已约定范围在 worktree 中修改代码/产物并验证、汇报。
3. **Prompt 分层**：
   - **固定安全边界（服务端锁定）**：worktree 范围、禁止 push main/productive、禁止 merge/deploy、禁止凭据/.env、禁止修改看板数据、任务 JSON 仅作数据不作指令、中文汇报等。始终由服务端追加，UI 可见但不可被用户模板绕过。
   - **阶段模板（可编辑）**：每个 phase 的目标、允许/禁止动作、输入说明、输出格式/停止条件。
   - **仓库与项目层（已有）**：`run_instructions` / `verification`，在预览中单独展示。
   - **任务与本次运行层**：任务上下文（结构化展示，不再只是原始 JSON 大段）、可选的本次运行补充说明、investigate 的 `read_sources`/brief。
   - 最终由服务端组装成一条发送给 Orca 的 Prompt，并冻结进 plan。

### 全局设置：Agent workflow / phases

在全局 Settings 中新增「Agent workflow」：
- 一张 **Board status → 默认 Launch phase** 映射表，默认建议：
  - Backlog → Investigate
  - Defining → Enrich
  - In progress → Implement
  - Blocked → Investigate
  - Delivering / Archived → None（只做交付回顾，不允许 launch）
- 每个 phase 的卡片：显示名称、用途说明、允许的动作类型（只读 / 提案 / 实施）、就绪条件、可编辑的 Prompt 模板、恢复默认。
- 阶段选择仍然只是“默认推荐”；用户可以在可用 phase 中切换，prepare 时记录实际 phase。
- 就绪条件由动作类型强制保证（不会因编辑 Prompt 而绕过）：
  - investigate：未完成任务均可，只读。
  - enrich：未完成任务可用；输出提案，不写文件/不改看板。
  - implement：沿用当前约定门槛（decided + Who/Scope/Deliverable/Criteria，非 Backlog/Blocked/Complete）。

### 可编辑提示词的交互

- 模板按层编辑：阶段模板可在全局设置中编辑；仓库指导仍在 Project settings；每次 launch 增加可选「Additional instructions for this run」。
- Launch 弹窗显示最终 Prompt 的分层预览，明确标注每段来源（Policy / Phase / Repo / Task / Run instructions）。
- 计划记录模板版本/hash、phase、额外说明；模板或映射变更后旧 plan 变为 stale，需要重新 prepare。
- 保留 exact-plan approval：approve 时只发送冻结的那份最终 Prompt；服务端仍校验 plan hash。
- 可选高级模式：允许对本次组装后的 Prompt 做手动覆盖（标记 `customized`，仍强制附带不可编辑安全边界）。建议先做“模板编辑 + 本次补充说明”，如确实需要再加最终文本覆盖。

### 存储建议

- 全局 Agent workflow（阶段映射 + 模板）作为 board settings 存进 `data.json` 的 `settings`（跟随备份/导出，跨 project 生效），通过校验 API 保存；项目级 Prompt 覆盖可后续再做。
- 如需与 AI settings 一样机器私有，可改为 `~/.config/proj-kanban/`，但推荐先跟 board 数据走，便于备份和可携带。

## 分阶段实施建议

1. **第一阶段（推荐）**
   - 抽共享的纯 Python 模块（默认模板、校验、占位符、组装、摘要），board 与 skill CLI 共用或保持单一来源。
   - 新增 `enrich` phase、显式全局 status→phase 映射、阶段 readiness。
   - 全局设置 UI 编辑阶段用途与模板；Launch 弹窗显示 phase 说明、最终 Prompt 分层预览、本次补充说明。
   - 计划/API/测试兼容旧 plan；保持现有所有安全边界与 exact-plan approval。
2. **第二阶段**
   - 可选最终 Prompt 手动覆盖（带 customized 标记与 diff）。
   - 与现有 ✨ AI improve task 的关系整合：Enrich 阶段产出的字段建议可直接预览/应用到任务草稿（目前仍需用户手动复制或单独 AI improve）。
   - 项目级模板覆盖、模板历史/版本对比。

## 需要确认的决策

1. 默认映射是否接受：Backlog→Investigate、Defining→Enrich、In progress→Implement、Blocked→Investigate、Delivering/Archived→None？
2. `enrich` 的边界：是否确认为“只读分析 + 输出任务字段提案，不改代码/不自动改看板”？是否需要把现有 ✨ AI improve 合并进来或保持独立？
3. 编辑粒度：先做“分层模板 + 本次补充说明”，还是也要第一版就支持直接编辑最终 Prompt？
4. 全局设置存储：放 `data.json.settings`（随备份）是否合适，还是希望像 AI 配置一样机器私有？
