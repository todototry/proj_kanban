# AI improve task：UI 与流程重设计（提案 v3）

> 范围：任务详情里的整体 **AI improve task** 弹窗、单字段 ✨ 弹窗，以及配套的 **Prompt 配置**。
> 不改后端输出契约、不自动改状态/日期/关系/Agreement，不改变 AI 不写看板数据的原则。
> 原型：`docs/prototypes/task-ai-improve-prototype.html`（throwaway，假数据，不调 API）。
> 相关实现：`static/js/task-enrich.mjs`、`static/js/ai-prompts.mjs`、`static/index.html`、
> `static/board.css`、`ai_prompts.py`、`task_enrichment.py`、`prompts/task-ai-enrichment.json`；
> 流程借鉴：`docs/subtask-planning.md` / `static/js/subtask-plan.mjs`。
> 默认字段配置来源：后端 `STAGE_FOCUS` / `default_targets()`，已通过 `GET /api/ai/settings`
> 以 `stage_defaults[status]` 暴露。

## 1. 现状问题（为什么觉得臃肿）

当前 whole-task 弹窗把 6 类信息同时铺在一个 1080px 宽的滚动面板里：

1. **两套选择模型并存**：顶部是 18+ 个字段的 target 复选框网格（`task-enrich-targets`），
   每条结果里又有自己的 Apply / Regenerate 按钮。
2. **所有字段建议一次性全部展开**：每条 `.ai-change-row` 都带 140px 高的 Current 和 Suggested
   文本框 + reason + kind + 两个按钮；按 stage 默认值通常返回 5–10 条，纵向立刻超过一屏。
3. **常驻的次级控件占据首屏**：`View prompt`、`Questions for you` 完整列表、
   `Fields to improve` 网格、summary 全部堆在结果前面，主流程被压到下方。
4. **动作不收敛**：底部只有 `Regenerate selected` / `Close`，真正写入在每行的 Apply；
   「部分采纳」「重新生成某一字段」「改范围后再生成」没有统一主按钮和计数反馈。
5. **没有按 status 组织字段**：`stage_defaults` 已在后端按 status 定义了每个阶段需要明确的字段，
   但 UI 只把它们塞进一个扁平复选框网格。
6. **字段缺少"要回答什么问题"的说明**：用户看到 `Criteria` / `Fit` / `Wait` 时，界面没有说明
   这个字段到底要回答什么问题，只能猜或去翻文档。
7. **Prompt 仍主要嵌在代码里**：`task_enrichment.py` 中的 `FIELD_SYSTEM_PROMPT`、
   `TASK_SYSTEM_PROMPT`、`SHADOW_COMMENTS`、`STAGE_FOCUS` 是硬编码；现有
   `prompts/task-ai-enrichment.json` 只有 `global_instructions` / `field_instructions` /
   `field_templates` 这一层覆盖，没有可配置的完整 system prompt、字段问题描述和默认配置。

## 2. 可从 AI subtask plan 借鉴的设计

| 借鉴点 | subtask plan 的做法 | 在 AI improve 的用法 |
| --- | --- | --- |
| 一个时刻只聚焦一个字段 | 左侧竖向 tab，右侧只渲染当前页卡片 | 横向 Status tab 下，纵向 Field tab；右侧只显示当前字段 |
| 选择状态贴着导航 | 每个 tab 行右侧一个 `OK` checkbox，已接受有填充态 | 每个有建议的字段行带 `OK` checkbox |
| 单一选择模型 | 不再另设一层勾选列表 | 删除顶部扁平 target 网格和每行 Apply，只保留 field rail 上 `OK` |
| 底部动作带数量 | `Save 2 accepted & plan again` | `Apply 2 fields` / `Generate 13 fields` |
| 次级信息折叠 | rationale 藏在 `Details`；question 只在当前 gap 页 | reason/kind 放当前字段页；Questions 折叠一行；Prompt 移到次级屏幕 |
| 两段式状态 | `Fill the gaps` → `Review the split` | `Review` →（可选）`Fields` / `Prompt` / `Prompt settings` 次级屏 |
| 编辑已接受项的状态变化 | 编辑已接受 gap 答案会取消 OK | 编辑 Suggested 会取消该字段 OK，需要重新勾选 |
| 上下文变更保护 | 任务改动则阻止创建，要求重新生成 | 改 status 的 Fields 后旧结果 stale，必须重新生成才能 Apply；Apply 沿用 before 冲突检查 |
| 紧凑弹窗宽度 | 680px，小字号、紧凑行距 | 主弹窗收窄到约 780px；窄屏退化单列 |

不照搬的地方：AI improve 不需要「保存后继续 plan」的回环；Apply 成功即可关闭弹窗。

## 3. 两级 Tab：横向 Status + 纵向 Field

### 3.1 横向 Status tabs

弹窗顶部一排横向 status tab，顺序沿用 workflow 阶段（与 `workflow.mjs` / `stageName` 一致）：

```text
[Backlog] [Defining ★] [In progress] [Blocked] [Delivering] [Archived]
```

- 每个横向 tab 对应一个 status 下需要明确/优化的字段集合。
- 默认字段配置来自 `stage_defaults[status]`，建议进一步由 Git-tracked 默认配置
  `prompts/task-ai-enrichment.json` 的 `status_defaults` 提供（代码中的 `STAGE_FOCUS` 作为兜底）：
  - Backlog：Title, Description, Pain, Value, Verify
  - Defining：Title, Description, Pain, Value, Scope, Deliverable, Criteria, Who, Verify
  - In progress：Defining + Ship, Approach, Find, Risk
  - Blocked：Defining + Attention note, Stuck, Dependency
  - Delivering / Archived：Defining + Verify, Fit, Next
- 打开时默认选中任务当前 status（带 ★ / `Current` 标记），并自动用该 status 默认字段生成建议。
- 切换横向 tab 只切换"看哪个 status 的字段集合 / 结果"，不自动消耗生成：
  - 本次会话已为该 status 生成过 → 直接恢复 summary/questions/建议；
  - 未生成 → 右侧显示当前字段的 Current + `Not generated for In progress yet.`，
    底部主按钮 `Generate 13 fields`；点击后才调用模型。
- 每个 status 的结果在弹窗会话内独立缓存（summary/questions/changes/accepted）；
  `Apply N fields` 统计所有 status tab 中已接受且未应用的字段，一次保存。
- tab 上显示字段数小徽标（如 `Defining 9`）；当前 status 带 ★。

### 3.2 纵向 Field tabs（当前 status 内）

```text
Fields · Defining (9)
✓ Title
✓ Description
○ Pain           no change
✓ Value
□ Scope
○ Deliverable    no change
...
```

- 纵向 tab 列出当前 status 默认配置里的全部字段（不是只列模型返回的字段），
  让用户始终知道"这个阶段需要明确哪些字段"。
- 行状态：
  - 有建议 + 未接受：普通行，`OK` 未勾选；
  - 有建议 + 已接受：填充态 + ✓；
  - 无建议：muted 行，无 checkbox，标 `no change`；
  - 未生成该 status：所有字段 muted，无 checkbox。
- 编辑 Suggested 文本取消该字段 `OK`，需要重新勾选。
- 默认接受规则：`wording` / `evidence` 初始勾选，`proposal`（新要求）初始不勾选。
- 点击任意字段，右侧显示详情（见 §4）。

## 4. 字段详情：Field question 必须在 Current / Suggested 之前

用户先要知道"这个字段要回答什么问题"，再看当前值和 AI 建议。详情页固定三层：

```text
Criteria                                  Makes evidence explicit
What observable evidence proves acceptance?      ← field question / 基本描述
├ Current ──────────────────┬ Suggested ───────────────────────┤
│ Provide a report           │ The report lists one option, ...  │
└────────────────────────────┴──────────────────────────────────┘
Reason: Make the output useful for selecting an option...
[Regenerate this field]
```

- 字段 question 来自 prompt 配置的 `fields[field].question`（默认配置随仓库提供；
  缺失时回退到代码内置默认问题）。
- 无建议时仍显示 question + Current + `No useful change suggested for Criteria.`；
  未生成时显示 question + Current + 未生成提示。
- 字段行 tooltip / `aria-describedby` 也带 question，便于快速识别。
- 默认问题（全部 18 个字段，可直接作为默认配置内容）：

| Field | Question（这个字段要回答什么） |
| --- | --- |
| Title | What is the task in one concise, actionable line? |
| Description | What context or next small step helps someone start? |
| Attention note | What action or risk needs attention now? |
| Pain | Who is blocked by what, and what is the negative impact? |
| Value | Who benefits, what change, and what value? |
| Scope | What is in scope, and what is explicitly out? |
| Deliverable | What usable output will be provided, for whom? |
| Criteria | What observable evidence proves acceptance? |
| Who | Who owns it, and who supports which part? |
| Ship | What does this step deliver, advancing which outcome? |
| Approach | What approach is used, and what is tested first? |
| Find | What was learned, and how did it change the plan? |
| Risk | What could go wrong, and how is it mitigated? |
| Stuck | Where is it blocked, and why? |
| Dependency (wait) | What input or condition is needed, from whom, to resume? |
| Verify | Does it meet Scope, Deliverable and Criteria, with what evidence? |
| Fit | How well are Pain and Value addressed, and what gaps remain? |
| Next | What is the next follow-up action, and who owns it? |

- 这些 question 同时会作为字段定义注入模型 prompt（见 §5），保证 UI 说明和模型理解一致。

## 5. Prompt 配置：从代码抽离 + 默认配置

### 5.1 配置内容

把现在硬编码在 `task_enrichment.py` 中的 prompt 文本、字段问题/说明、输出模板、
每个 status 的默认字段集合，迁移到 Git-tracked 的
`prompts/task-ai-enrichment.json`（可用 `KANBAN_AI_PROMPTS_PATH` 覆盖）。
仓库内直接提供完整的**默认配置**，开箱即用；缺失字段/文件时回退到 `ai_prompts.default_config()`。

建议 schema（v2；旧 v1 的 `global_instructions` / `field_instructions` / `field_templates`
读取时自动迁移到新结构，保存写 v2）：

```json
{
  "schema_version": 2,
  "system_prompts": {
    "task": "You review one task ... (default whole-task review system prompt)",
    "field": "You improve exactly one field ... (default single-field system prompt)"
  },
  "global_instructions": "",
  "fields": {
    "title": {
      "question": "What is the task in one concise, actionable line?",
      "instructions": "Concise, specific, actionable; keep identifiers unchanged.",
      "template": null
    },
    "checks.criteria": {
      "question": "What observable evidence proves acceptance?",
      "instructions": "Keep criteria observable and tied to the deliverable.",
      "template": "Accept when [observable evidence] meets [agreed standard]."
    }
    // ...全部 18 个字段都有默认条目
  },
  "status_defaults": {
    "backlog": ["title", "description", "checks.pain", "checks.value", "checks.verify"],
    "defining": ["title", "description", "checks.pain", "checks.value", "checks.scope",
                 "checks.deliverable", "checks.criteria", "checks.who", "checks.verify"],
    "in_progress": ["...", "checks.ship", "checks.approach", "checks.find", "checks.risk"],
    "blocked": ["...", "attention_note", "checks.stuck", "checks.wait"],
    "delivering": ["...", "checks.verify", "checks.fit", "checks.next"],
    "archived": ["...", "checks.verify", "checks.fit", "checks.next"]
  }
}
```

- `system_prompts.task` 用于 whole-task review，`system_prompts.field` 用于单字段弹窗
  （两者输出 JSON 结构不同，保留两个模板）；`fields[field].instructions` 和
  `global_instructions` 追加到对应 prompt。
- `fields[field].template` 即现有 shadow comment 输出形状（`title` 没有 bracket template，
  用 `instructions` 的简洁标题规则）。
- `status_defaults` 提供每个 status 的默认字段集合；`Fields…` 屏幕的 "Reset defaults"
  恢复到这里，`GET /api/ai/settings` 的 `stage_defaults` 也从这里投影。
- **仍由代码锁定的部分**（不可通过配置绕过，Prompt settings 里以只读 "Locked rules" 展示）：
  字段 allowlist 与长度上限、输出 JSON schema、字段检查/大小限制、no-tool / no-URL-fetch /
  no-agent-execution、untrusted task text 不得覆盖指令、禁止状态/日期/关系/Agreement 自动修改。
  服务端在组装 prompt 时始终把锁定契约拼在可编辑 system prompt 之后，所以改坏 prompt 文本
  最多影响质量，不会破坏响应解析或安全边界。
- 字段 `question` 也会进入服务端组装的字段元数据（以及 `GET /api/ai/settings` 的 field contract），
  前端无需另建一份文案。
- `prompt_revision` 继续按整个有效配置计算，响应和 Prompt preview 都带 revision，
  方便判断某次建议由哪版配置生成。

### 5.2 Prompt settings 界面

入口：header `⋯` → `Prompt settings…`（或 `View prompt` 屏幕里的 `Prompt settings…`）。
做成次级屏幕/独立弹窗，不占用 AI improve 主流程：

```text
┌─ Prompt settings                                                × ─┐
│ [System prompt] [Fields] [Status defaults]                         │  ← 横向分组
├────────────────────────────────────────────────────────────────────┤
│ System prompt · Whole-task review                                  │
│ ┌────────────────────────────────────────────────────────────────┐ │
│ │ You review one task ... (editable default text)                │ │
│ └────────────────────────────────────────────────────────────────┘ │
│ Locked contract appended by server (read-only)                     │
│ • Output JSON schema ... • No tools ... • Field allowlist ...      │
│ [Reset to default]                                                 │
├────────────────────────────────────────────────────────────────────┤
│ Saved in prompts/task-ai-enrichment.json · Revision abc123         │
│ [Close]                                        [Save prompt config]│
└────────────────────────────────────────────────────────────────────┘
```

- **System prompt** 分组：`Whole-task review` 和 `Single-field` 两个可编辑 textarea；
  旁边显示只读 locked contract；每项 `Reset to default` 恢复默认文案。
- **Fields** 分组：字段选择（下拉或左侧列表，和 AI improve 的 field rail 保持一致）；
  显示该字段的 `question`、`instructions`、`template`（title/attention_note 特殊说明），
  每字段 `Reset this field`；可编辑并 `Save`。提供 "Reset all fields" 可选。
- **Status defaults** 分组：6 个 status 各一行字段多选（复用 Fields 的紧凑 checkbox 网格），
  显示"默认字段数"；`Reset all defaults` 恢复仓库默认。
- **Global instructions**（可放在 System prompt 分组的底部或独立折叠）：现有全局补充指令。
- 保存：写工作树文件（不自动 Git commit），保持现有提示；校验失败保留编辑内容并显示错误；
  成功显示新 revision/path。缺失文件或字段时后端使用默认值并标明来源（Default / Custom）。
- `View prompt` 屏幕显示**最终组装后的** System prompt 和 User prompt（含当前 status targets、
  字段 question、模板、editable instructions、locked contract），并自动带 `prompt_revision`。
- 每次字段详情自动显示 `question`；可在 question 旁放小 "Edit field guide" 链接，
  直接打开 Prompt settings 并选中当前字段（可选）。

### 5.3 默认配置与迁移

- 仓库 `prompts/task-ai-enrichment.json` 提交完整默认配置（v2），即使用户不编辑也能工作；
  Prompt settings 里所有自定义项相对默认值可 reset。
- 读取 `schema_version: 1` 文件时迁移：
  - `global_instructions` → 原样保留；
  - `field_instructions[field]` → `fields[field].instructions`；
  - `field_templates[field]` → `fields[field].template`；
  - 缺失的 `question` / `system_prompts` / `status_defaults` 用内置默认填充；
  - 下次保存写 v2。
- 后端 `ai_prompts.default_config()` 返回完整默认配置；`normalize_config` 校验字段 ID、
  文本长度、template 的 Attention category、`status_defaults` 只允许 allowlist 字段与已知 status；
  非法配置给出 `invalid_configuration` 并阻止生成（沿用现有错误处理，不静默忽略）。
- 现有 `global_instructions` / `field_instructions` / `field_templates` 的测试与 API
  保持兼容；新增字段通过 `GET /api/ai/prompts` / `PUT /api/ai/prompts` 返回，`GET /api/ai/settings`
  返回字段 question 投影。

## 6. 主流程与状态机

```text
open
  ├─ loading settings → setup（未配置/配置错误，保留草稿，可跳设置）
  └─ 默认选中 task.status 横向 tab → generating（默认字段 = status_defaults[status]）
        ├─ review(status 有结果)
        │     ├─ 切换横向 status tab（有缓存显示；无缓存显示 Generate 空态）
        │     ├─ 切换纵向 field tab / 勾选 OK / 编辑 Suggested（取消该字段 OK）
        │     ├─ Regenerate（当前字段或当前 status 已接受字段）→ direction dialog → generating
        │     ├─ Fields… → fields(status)（改后该 status 结果 stale，必须 Regenerate）
        │     ├─ ⋯ → View prompt（当前 status 的最终 prompt）
        │     ├─ ⋯ → Prompt settings（编辑 system prompt / fields / status defaults）
        │     └─ Apply N fields → applying → saved（关闭） | save_failed（保留草稿 + 报错）
        ├─ review(empty)：当前 status 无建议 → summary + 空态 + Regenerate / Fields…
        └─ failed：错误行 + Regenerate / AI settings…
```

- 现有请求身份、取消、防乱序、session guard、`valuesApplied` 失败恢复全部沿用。
- 每次生成/重生成只针对当前 status tab 的 targets；响应继续按 `request_id/task_id` 校验。
- Apply 使用所有 status tab 已接受的字段（`updates`/`expected` 合并），一次批量调用现有
  `applyEnrichment`；任何字段 before 已变则整批拒绝并给出错误；成功后关闭弹窗。
- 单字段 ✨ 弹窗：无 status / field tab，直接显示 question + Current/Suggested，
  footer `Regenerate` + `Apply`；Prompt settings 入口保持一致。

## 7. 视觉与响应式

- 主弹窗宽度 `min(780px, calc(100vw - 28px))`，最大高度 `min(86dvh, ...)`；
  header、横向 status tabs、footer 固定，body 滚动。
- 桌面：横向 status tabs 一排可横向滚动；下方 `grid-template-columns: minmax(138px, 172px) minmax(0, 1fr)`。
- ≤ 760px：field rail 变为横向可滚动 tab 条（仍带 OK）；Current/Suggested 上下堆叠。
- 字段详情顶部固定 `question` 行，颜色 `muted`，字号 11–12px，不抢占 Current/Suggested。
- 复用现有颜色 token、边框圆角与 `.field-hint`；不引入新组件库。
- 键盘：status tabs / field tabs 均 `tablist` + 方向键；`OK` checkbox 可聚焦；
  Esc 在次级屏先返回 Review。

## 8. 实现落点与验证

| 文件 | 改动 |
| --- | --- |
| `prompts/task-ai-enrichment.json` | 升级为 v2 默认配置：`system_prompts`、`fields`（question/instructions/template）、`status_defaults`、`global_instructions` |
| `ai_prompts.py` | schema v2 normalize/validate、默认配置、v1 迁移、reset/default 支持、revision |
| `task_enrichment.py` | system prompt、字段 question、模板、status defaults 从配置读取（带代码兜底）；锁定契约仍由服务端拼接 |
| `main.py` | `/api/ai/settings` 暴露字段 question / 默认配置来源；`/api/ai/prompts` 读写 v2 |
| `static/js/ai-prompts.mjs` | Prompt settings 支持 System prompt / Fields / Status defaults / Global 分组、reset、只读 locked rules |
| `static/js/task-enrich.mjs` | 状态机新增 status 维度与 fields/prompt/prompt-settings 视图；每 status 缓存、accepted 集合、批量 Apply/Generate；字段详情显示 question；保留所有 guard |
| `static/index.html`、`static/board.css` | 重构 `#task-enrich-dialog`：横向 status tabs、field rail、detail、Fields/Prompt 次级屏；Prompt settings 分组与只读区 |
| `tests/test_ai_prompts.py`、`tests/test_task_enrichment.py` | v2 默认配置、v1 迁移、校验失败保留、question 进入 prompt、status_defaults、锁定契约不可绕过 |
| `tests/task-enrich-browser.mjs`、`tests/task-enrich.test.mjs` | status tab 切换/缓存、field tab 切换、question 显示、编辑取消 OK、批量 Apply、冲突拒绝、Fields 改后重生成、未生成 status 的 Generate、Prompt settings 保存/reset |
| `docs/task-ai-enrichment.md`、`README.md` | 同步交互与 Prompt 配置说明 |

验证重点：默认配置无需任何编辑即可生成；所有 18 个字段都有 question 并显示在 Current/Suggested 之前；
Prompt settings 修改后 `prompt_revision` 变化、View prompt 反映最终组装文本；
非法配置/缺失配置正确报错或回退；现有后端/Node/browser 回归保持通过。

## 9. 待确认决策（附建议）

1. **非当前 status 首次打开**：显示空态 + `Generate N fields` 显式触发（建议，避免切 tab 意外花钱）；
   还是切换即自动生成。
2. **默认接受规则**：`wording`/`evidence` 默认勾选、`proposal` 默认不勾（建议）；或全部默认不勾。
3. **Apply 跨 status 汇总**：建议汇总所有已访问 status 的 accepted 一次保存；或只应用当前 status。
4. **Prompt 配置拆分**：保留 `system_prompts.task` 与 `system_prompts.field` 两个模板（建议，输出契约不同）；
   还是合并成一个共享 system prompt。
5. **可编辑边界**：system prompt/字段说明可编辑，但输出 JSON schema / allowlist / no-tool / 尺寸限制
   由服务端锁定并追加（建议）；还是连契约也允许修改（不建议，会破坏解析与安全）。
6. **默认配置存储**：继续用 Git-tracked `prompts/task-ai-enrichment.json`（建议，可 diff/commit）；
   还是迁移到用户私有配置目录。默认配置随仓库提供，文件缺失/字段缺失回退内置默认。
7. **Status defaults 是否也放进 Prompt settings**：建议放进同一配置与界面（`Status defaults` 分组），
   这样"每个 status 的默认优化字段"也是可见可改的默认配置。
