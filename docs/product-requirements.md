# 项目看板 — 可复现需求说明

> **Task Detail 尺寸（2026-12-28）：** 详情默认最大 1280 × 820px，距视口边缘至少 12px；可拖动右下角同时调整宽高，最小 640 × 420px（小屏以可用视口为限）。标题与保存栏固定可见，内容区随尺寸伸缩并保留滚动。当前页面内再次打开任务沿用调整后的尺寸，刷新页面恢复默认；底部 Reset size 仅在调整尺寸后显示，恢复默认后立即隐藏，不修改任务或保存草稿。

> **父子任务独立进展（2026-12-21，优先于下文旧联动规则）：** `parent_id` 只表达归属。移动、完成、重新打开或归档父任务／子任务只改自身状态与进度，不覆盖父子或兄弟任务。新子任务默认 Defining、0%。父卡与详情实时汇总 Delivering／Archived 子任务数量，手动 100% 不算交付；全部完成仅提示父任务可整体复核。父任务进入 Delivering 时提示未完成子任务；在已 Delivering／Archived 父任务下重新打开子任务，提示检查父状态，不自动修改。跨列拖拽保留父子关系，子任务始终在父卡展开区中显示自身状态，并在自身列显示带父名称的引用。只有明确 Make top-level 才脱离；拖拽现有子任务不隐式重新挂载。原有日期汇总、单层嵌套、删除父任务连同子任务和 Today 互斥占位规则保留。

> **状态统一（2026-12-21，优先于下文旧规则）：** Task 状态为 `backlog` / `defining` / `in_progress` / `blocked` / `delivering` / `archived`，与页面阶段名称一致。旧 `todo` / `doing` / `done` 及任务状态历史在加载时迁移，保留原有进度、父子关系与历史时间。Defining 离开前必须明确问题定义；Delivering 表示本人执行工作已完成，进入时进度自动为 100%，统计、逾期、Today 压力和 Gantt 均按 done 处理，但协作角色的验收可能仍在进行。Verify/Fit/Next 在 Delivering 中可继续填写，在进入 Archived 前检查，不再作为进入 Delivering 的前置条件。Archived 表示验收后关闭。`gate_mode=hover` 允许绕过必填检查；检查点验证填写内容，不自动判断外部团队是否批准。父子状态联动规则本轮不变。

> **Milestone / Gantt revision 3 (2026-12-13):** 点击 milestone 信息块展开/收起关联任务，基础信息始终显示；Milestones / tasks 标题栏提供独立的 Manage 和 ＋，管理层内也可新增。右上角设置统一承载选任务、编辑、完成、显隐、历史及删除确认，内容在同一层切换，不叠加弹窗。关联任务按既有状态顺序、开始日期升序排列，父子成组、子任务缩进；子任务日期变化后父任务日期自动汇总为最早开始与最晚结束，进度不汇总。移除任务行 × 和手工排序箭头，拖到 Independent schedule 仅移除来源 milestone 关联，保留其他关联、任务及日期。

> **Milestone / Gantt revision 2 (2026-12-13):** Gantt reads and edits task Start date / Due date directly; no new task date fields or separate Dates editor are used. Task pool reuses familiar status columns and whole draggable cards. Explicit milestone groups accept association-only drops; common-area drops open a chooser. Undated tasks display an honest today placeholder. Manage milestones handles Open/Completed, search and persisted show/hide; completion hides by default, with no prominent Cancel/Reopen actions. [Milestone planning](milestone-planning.md) and README are authoritative over older descriptions below. No cross-project overview is included.

> **Task-checks / Bandwidth update (2026-12-11):** The current UI calls `todo` **Define**, with Scope/Deliverable/Criteria as required entry definitions; Decide/Who remain optional. Backlog uses Pain/Value. In progress requires Ship on entry and reviews Find/Risk when leaving for Blocked/Deliver. Blocked uses Stuck/Dependency/Follow-up, with Stuck/Follow-up required. Deliver requires Verify/Fit/Next and displays the current task definitions. Time is removed as a task tag. Due date/estimated effort remain task properties. Today entries require positive Bandwidth hours, editable after entry; Settings sets shared daily capacity across projects (default 6h). The header shows allocated/capacity hours and percentage alongside stress. Completed entries keep allocations until removed; missing legacy allocations are explicitly shown. Existing answers/history are retained during compatible field migration. Scope-change follow-up design is still pending; no new Scope dialog, approval workflow or save gate is introduced. This update and README supersede older rules below.

这份说明描述 **当前已经跑起来的产品**，依据是 `main.py`、`static/index.html`、`start.sh` 和 `README.md`。目标是：拿着这一份，在另一处用任意技术栈做出同样的本地看板。

界面上的英文词保持原样。列名、自检词、按钮文案都按这里写。

> **最新变更（Priority / Progress / Today）：** 下文旧版相关规则以本段和 `README.md` 为准。Priority 为 Very high / High / Medium / Low（数值 0 / 1 / 2 / 3，旧值不变）；卡片只用左边框表达优先级，正文保留标题、Obstacle、Due date、检查标签，底部显示完成进度及蓝紫色 Today 标记，不显示 Stress。每个 Task / Subtask 都有独立的 0–100% 完成字段；日期有效时用灰绿/砖红表达是否符合线性预期，容许 5 个百分点偏差，缺失或无效日期用灰色。Stress 四档为 0–3 / 4–5 / 6–8 / 9–10，只在详情和 Today 汇总出现。Subtask 可单独加入 Today，不解除挂载、不单独改变父任务列状态；父子条目不能重复占位，替换必须显式确认。折叠父卡显示子任务 Today 数量，Today 子卡直接显示父标题。

有两处「用户看见的」和「直接调接口会接受的」不完全一样，正文里单独标了。复现时以 **界面规则** 为准；接口那一节写的是现在服务端实际接受的范围。

---

## 1. 产品是什么

一个人在自己电脑上用的项目看板。

- 一个项目一张板。
- 上面一排是全部任务，按列横排。
- 下面一排是 **Today Plate**：今天打算推进的任务引用，列和上面对齐。
- 卡片可以在列之间拖。前进要先回答那一列的英文词。后退不用再答。
- 状态（停在哪一列）和「在不在今天的盘子里」是两件事，一次拖拽可以同时改变。
- 数据是本机一个 JSON 文件。不登录、不连外网、不用数据库。

它不是协作工具，不是甘特图。代码里留了 `started_at`、`estimate_hours`、`deadline`、`updated_at`，方便以后做甘特，当前界面不做。

## 2. 运行边界

- 只监听 `127.0.0.1`。默认端口 `12345`，可用环境变量 `PORT` 换。
- 启动：有虚拟环境就直接起服务；没有就创建 `.venv` 并安装 FastAPI、Uvicorn，然后启动。
- 浏览器打开 `http://127.0.0.1:12345`。页面由服务直接返回，不要缓存。
- 第一次启动若没有 `data.json`：有 `data.example.json` 就复制一份，否则写成 `{"projects": []}`。
- `data.json` 和 `backups/` 不进版本库。
- 所有写操作在一把进程内锁里完成。先写同目录临时文件，再原子替换 `data.json`，避免写到一半。
- JSON 解析失败或顶层不是 `{ "projects": [...] }` 时，返回 500，并且不写入。
- 读到旧数据时自动迁移一次（见第 5 节），有变化就写回。
- 跨域全部放开。接口响应带 `Cache-Control: no-store`。
- `/favicon.ico` 返回 204。`/docs` 可以是框架自带的接口文档，不是产品功能。

## 3. 界面总布局

整页三块，从上到下，占满视口，页面本身不滚动。

1. **顶栏（项目标签）**
   - 左侧：已有项目做成一排标签。点标签切换当前项目。当前标签白底、字重更重。
   - 标签名过长省略，悬停可见全名。
   - 双击 **当前** 标签，原地变成输入框改名。回车或失焦保存；Esc 取消。空名字或没改则还原。
   - 在任意标签上右键：确认后删除该项目及其全部任务。
   - 标签右侧一个窄输入框，占位符是 `+`。聚焦后变宽。回车新建项目，并立刻切到它。
   - 右端：`Force add` 复选框，以及 `Settings` 按钮。
2. **主看板**
   - 出错或提示显示在看板上方，红字。没有内容时不占高度。
   - 四列平时均分宽度：Input、In progress、Blocked、Deliver。
   - Backlog 在最左，默认收成一条竖向窄轨，点开才变成列。
   - Archived 在最右，同样默认收起。
   - 这一排横向滚动，列不换行。
3. **Today Plate**
   - 贴在底部，浅灰底，顶部分隔线。最高大约视口 42% 或 360px。
   - 标题 `Today Plate`。旁边 `Hide` 收起。收起后变成一条可点的条，文案是 `Today Plate`，有任务时带数量，右侧写 `Show`。
   - 把卡片拖到这条收起的条上，盘子自动展开。
   - 右侧 `Clean`：收盘。盘子已关闭时改成 `Open`。
   - 展开时，下面再排一套同样的列（含可展开的 Backlog / Archived）。

记住在浏览器本地、按这个浏览器：

| 键 | 记什么 |
| --- | --- |
| `proj_kanban_project` | 当前项目 id |
| `proj_kanban_backlog` | 值为 `open` 才展开 Backlog，否则收起 |
| `proj_kanban_archive` | 值为 `open` 才展开 Archived |
| `proj_kanban_plate` | 值为 `closed` 才折叠 Today Plate |

刷新后恢复这些，不写进 `data.json`。

## 4. 视觉

浅色、中性、接近笔记软件。不要深色主题，不要大色块按钮。

- 正文 `#37352f`，次要字 `#787774`，分割线 `#e9e9e7`，页面白底。
- 字体：系统界面字体，中文用苹方 / 冬青黑。字号 14px。
- 列底色：Backlog `#f7f7f5`，Input `#eef1f4`，In progress `#e7f0fb`，Blocked `#ffd0c2`（标题 `#9a3412`），Deliver `#e5f6ee`，Archived `#f3f3f1`。
- 卡片白底、细灰边、小圆角。左缘 3px 色条表示优先级：High `#c4554d`（卡片底 `#fff7f6`），Mid `#c4922a`，Low `#4f74a0`（卡片底 `#f6f8fb`）。
- 标题旁有同样颜色的小标签：`High` / `Mid` / `Low`。
- 拖动中的卡片透明度约 0.55。可落入的列背景变成 `#efefee`。将要变成子任务时，目标卡片蓝边。
- 自检词是小胶囊。没填过的字是灰色。这个词在修改记录里出现至少两次（写过又改过）时，词下方多一条下划线。
- 悬停在词上：深色小气泡。没填时是那句英文自问；填过是答案（选项词首字母大写）。
- 对话框圆角 12px，轻阴影。任务编辑对话框宽到约 840px。
- 系统开启「减少动效」时，去掉过渡。

## 5. 数据

顶层：

```json
{
  "projects": [],
  "settings": {
    "plate_check": true,
    "plate_force": false,
    "scope_auto": true,
    "gate_mode": "required"
  }
}
```

`settings` 缺字段时用上面的默认值补齐。只保留这四个键。

### 5.1 项目

| 字段 | 规则 |
| --- | --- |
| `id` | `p_` + 8 位十六进制。冲突就重试，最多 5 次，仍冲突再用更长的 |
| `name` | 去首尾空白，1–80 字 |
| `created_at` | 本地时区 ISO 时间，精度到秒 |
| `tasks` | 数组，缺了当空数组 |
| `plate` | 见第 10 节。缺了就补 `{ "closed": false, "entries": [], "reviews": [] }` |

### 5.2 任务

| 字段 | 规则 |
| --- | --- |
| `id` | `t_` + 8 位十六进制 |
| `title` | 去空白，1–200 字。空标题拒绝保存 |
| `description` | 备注，可多行，不设固定长度上限。默认空。Agent 采纳记录按时间倒序（最新在前）新增并附带 run ID 与时间 |
| `status` | `backlog` `todo` `doing` `blocked` `done` `archived` |
| `stress_type` | `normal` `challenge` `align` `wait`。界面叫 Hold |
| `stress_score` | 整数 0–10，默认 5。越高压力越大 |
| `block_reason` | 最长 500。旧数据会显示在卡片上。当前编辑区没有这一栏 |
| `priority` | `1` High，`2` Mid，`3` Low。缺了或非法当 Mid |
| `parent_id` | 空、缺省或 `""` 都是一级任务。只允许一层 |
| `estimate_hours` | 0–10000 或空。当前界面不编辑 |
| `started_at` | `YYYY-MM-DD` 或空。进入 In progress 且还没有开始日时，自动写成今天 |
| `deadline` | `YYYY-MM-DD` 或空。收起的卡片上写成 `Due M/D` |
| `ticket_url` | 空，或 `http`/`https` 且带主机名，最长 500 |
| `checks` | 自检答案，见第 8 节 |
| `scope_shifts` | 范围变更列表，新的在前。当前界面只负责显示，不负责新建 |
| `action_log` | 变更记录，新的在前 |
| `sort_order` | 非负整数。同一组里有它就按它排 |
| `created_at` / `updated_at` | 本地时区 ISO，秒 |

动作日志一行：

| 字段 | 含义 |
| --- | --- |
| `field_name` | 字段名，如 `title`、`status`、`pain` |
| `origin_state` | 改之前，新建时为空字符串 |
| `new_state` | 改之后 |
| `timestamp` | 本地可读时间 `YYYY-MM-DD HH:MM`，不是 ISO |

值相同不记。一次保存改了多个字段就多行。不记理由。

### 5.3 读旧数据时的换算

只在读入时做，做完写回。

- 有 `control_score`、没有 `stress_score`：`stress_score = 10 - control`，夹在 0–10。然后删掉 `control_score`。
- `stress_type` 为 `挑战性` → `challenge`。
- `hindrance` 或 `阻碍性`：`block_reason` 里含「部门」「人」「同事」则改成 `align`，否则 `wait`。
- 其它无法识别的类型改成 `normal`。

合法别名在写入时也接受：`挑战性`→`challenge`，`阻碍性`/`hindrance`→`wait`。

## 6. 列与名字

内部状态和界面名字：

| 状态 | 界面 | 默认 | 底色感觉 |
| --- | --- | --- | --- |
| `backlog` | Backlog | 收起 | 中性灰 |
| `todo` | Input | 展开 | 冷灰蓝 |
| `doing` | In progress | 展开 | 蓝 |
| `blocked` | Blocked | 展开 | 暖橙，醒目 |
| `done` | Deliver | 展开 | 绿 |
| `archived` | Archived | 收起 | 更淡的灰 |

收起时窄轨竖排文字。有任务就写成 `Backlog 3` 这种。展开后列头有 `Hide`。

列头右侧是这一列的任务数（含子任务）。主看板数全部；盘子里只数「在盘上的一级任务」以及「父任务在盘上的子任务」。

盘子已 Clean 时，下面不再画列，只显示 `Cleaned`。

### 排序

同一父任务下的子任务，或同一列的一级任务，是一组。

1. 有整数 `sort_order` 的排在前面，按这个数升序。没有的排在后面。
2. 没有 `sort_order` 时：Deliver 和 Archived 按 `updated_at` 新的在前；其它列按优先级数字升序（High 在前），再按压力从高到低，再按 `created_at` 从早到晚。

新建或拖进另一列时，插到该组末尾，然后整组重写 `sort_order` 为 0、1、2…。所以一旦拖过或新建过，这一组就不再按优先级自动排。

同一列里拖到空白处，位置不变。当前界面 **不能** 靠拖拽在同列里上下重排；拖到另一张卡的边框上是「变成它的子任务」，不是插到它前面。

## 7. 用户能走的状态路线

界面只允许走到 **相邻** 一列。路线是一条线：

```text
Backlog → Input → In progress → Blocked → Deliver → Archived
```

相邻可以前进，也可以后退一格。跳列直接拒绝，提示 `Move to the next column`。

因此用户不能从 In progress 直接拖到 Deliver，必须先经过 Blocked。也不能从 Input 直接拖到 Blocked。

归档只允许从 Deliver 拖入 Archived。其它列拖向 Archived 被拒绝，提示 `Only a Deliver task can be archived`。Archived 只能拖回 Deliver。

子任务不能单独改列。要换列，拖父任务，子任务跟着走；或者先把子任务拖成一级任务。

### 前进要答词，后退不用

`gate_mode` 为 `required`（默认）时：

- 只在 **向前相邻一列** 时检查。
- 离开 Backlog：Pain、Keep 必须都已填写。
- 进入目标列：那一列的词必须都已填写。
- 向后一列：不检查。

没答完时卡片留在原列。编辑区打开，焦点落在第一道空题上，顶上的提示是这个词的标签。

- 离开 Backlog 时如果 Pain/Keep 还有空的，先打开 Backlog 这组，不先打开目标列。
- 否则打开 **目标列** 的词，让人在卡片还停在原列时把目标列答完。

保存成功且该去的词都已有内容后，刚才那次拖拽自动继续，卡片才挪过去。这次保存可以是：停手约 3 秒后的自动保存、离开输入框、改日期/滑杆/下拉，或关掉编辑区。

`gate_mode` 为 `hover` 时：界面和接口都不因没答词而拦住移动。词仍显示，悬停仍能看到问题或答案。

### 服务端比界面宽的地方

直接调 `PATCH` 或 `/move` 时，服务端还允许这些界面会拦住的跳转：

| 从 | 还能到 |
| --- | --- |
| Input | Blocked（跳过 In progress） |
| In progress | Deliver（跳过 Blocked） |
| Blocked | Input、In progress、Deliver |
| Deliver | In progress（跳过 Blocked） |

服务端在这些「往回走」时也不要求再答词：Blocked 回到 Input 或 In progress；以及在 Backlog / Input / In progress / Deliver / Archived 这条线上往序号更小的状态走。Blocked 进入 Deliver 仍要答 Deliver 的词。

复现产品时不要把这张更宽的表做成拖拽。它只是现有接口没有收紧。

## 8. 每一列的词

词存在任务的 `checks` 里，键是下面的 id。答过的词会留在卡片上，换列也不删。

收起的卡片：当前列的词全部显示（没填的也显示，灰色）。更早的列只显示已经写过的词。打开编辑区时，比当前列更早的列收成一行行词，列名在左。

| 列 | 界面词 | 存储键 | 悬停自问 | 答法 |
| --- | --- | --- | --- | --- |
| Backlog | Pain | `pain` | What goes wrong if nobody does it? | 多行文字，≤4000 |
| Backlog | Keep | `keep` | Why is this worth keeping? | 多行文字 |
| Input | Decide | `class` | Is this still an idea, a suggestion, or work we decided to do? | 三选一：`idea` / `suggestion` / `decided` |
| Input | Scope | `scope` | What is inside this scope, and what is not? | 多行文字 |
| Input | Done | `finish` | What counts as done for this task? | 多行文字 |
| Input | Time | `time` | How much time can this get this week? | 多行文字 |
| Input | Who | `who` | Who does it, and who else is needed? | 多行文字 |
| In progress | Ship | `ship` | What can you hand over when this step is done? | 多行文字 |
| In progress | Approach | `approach` | How will you carry out the work? Describe the current approach and what you will try or validate first. | 多行文字 |
| In progress | Find | `find` | What finding have we learned so far? | 多行文字 |
| In progress | Risk | `risk` | Where is this most likely to stall? | 多行文字 |
| Blocked | Stuck | `stuck` | What is it stuck on? | 多行文字 |
| Blocked | Wait | `wait` | Who or what is it waiting for? | 多行文字 |
| Blocked | When | `when` | Which day will you look at it again? | 日期 `YYYY-MM-DD` |
| Deliver | Check | `check` | Are all deliverables ready? | `yes` / `no` |
| Deliver | Sent | `sent` | Did it go out, and did they take it? | 多行文字 |
| Deliver | Fit | `fit` | Did this solve the original problem? | 多行文字 |
| Deliver | Next | `next` | What is the one follow-up? | 多行文字 |

Archived 没有词。

Decide 在编辑区里是按钮：Idea / Suggestion / Decided。Check 是下拉。When 是日期。其余是大约 4 行的文本框。选项和日期答案最长 200 字；服务端对 When 还会检查它是不是真日期。

点卡片上的词，不打开整张编辑区，只打开这个词自己的小窗：上面是当前内容，下面是这个词的修改记录（时间、原值、新值）。Save 才写入并记一行日志；Cancel 或点遮罩放弃。

旧键如果已经存在，读取和再保存时仍然接受，不要求迁移成新键：`what` `importance` `capacity` `resources` `output` `goal` `reason` `dependency` `resolve_by` `acceptance` `value` `feedback`。未知的键拒绝。

空字符串算「没答」。只有空白也算没答。

In progress 有两个必填项：**Ship**（本步骤交付什么）和 **Approach**（如何执行，以及首先尝试或验证什么）。在必填引导模式下，向前进入 In progress 时两项都必须填写；当前任务仍允许保存草稿和关闭编辑区。Approach 只属于 In progress，不属于 Defining 或 Work agreement。Find 和 Risk 在执行过程中可选，离开 In progress 前往 Blocked 或 Delivering 时须复盘。

## 9. 父子任务

只有一层。一级任务的 `parent_id` 为空。子任务的父任务必须本身是一级任务。

- 新建父任务：只在主看板 Backlog 列底部。占位符 `New task`，回车创建，状态是 Backlog，然后焦点回到这个输入框。盘子里不能新建。
- 新建子任务：父任务已经在 Input，且只在主看板。卡片下方输入框占位符 `Subtask`，回车创建。子任务状态固定为 Input，不能在创建时指定别的列。
- 把一张卡拖到 **另一列的任何位置**：它变成那一列的一级任务（`parent_id` 清空）。若它原来有子任务，子任务一起换到新列，仍挂在它下面。
- 只有还在 **同一列**，并且指针落在另一张卡的矩形里面，松开才变成那张卡的子任务，排在其子任务末尾。
- 已经有子任务的卡不能再挂到别人下面。提示 `Move its subtasks off before nesting this task`。
- 不能把卡拖成自己的子任务。
- 子任务必须和父任务同一列。
- 删父任务会连直接子任务一起删，并再问一次，文案带上子任务数量。
- 子任务不能进 Today Plate。

## 10. Today Plate

盘子是「今天打算推进的一级任务」的引用，不是另一套任务。

一张卡可以停在 Input，同时出现在盘子的 Input 列。上面那张和下面那张是同一条任务。改标题、优先级、词，两处一起变。

引用上多一行浅色 `Today`。

### 10.1 什么时候在盘里

项目上的 `plate`：

```json
{
  "closed": false,
  "entries": [],
  "reviews": []
}
```

一条入盘记录：

| 字段 | 含义 |
| --- | --- |
| `id` | `e_` + 8 位十六进制 |
| `task_id` | 任务 id |
| `active` | 现在还在不在盘里 |
| `fit` | `yes` 或 `no` |
| `conflict` | `yes` 或 `no` |
| `start` | 一句风险，去空白 |
| `forced` | 这次是不是强制放进来的 |
| `at` | 入盘时间 `YYYY-MM-DD HH:MM` |
| `left_at` | 离开时间，离开后才有 |

新记录插在 `entries` 最前。同一任务同时只能有一条 `active: true`。出盘后再拖进来，是一条新记录，要重新答。旧记录留着，但当前界面不展示历史。

入盘三问 **不** 写入任务的 `checks`，也 **不** 写入任务的 action log。

不能入盘：

- 子任务。提示 `Only a top-level task can enter the plate`。
- 状态是 Archived，或这次落点是 Archived。提示 `Archived tasks stay off the plate`。
- 盘子 `closed: true`。提示 `Open the plate first`。
- 已经在盘里。再拖一次不重新提问。

任务变成子任务、被删、或被归档时，它的活跃引用关掉（`active: false`，写上 `left_at`）。删任务时只关引用，不补离开时间。

### 10.2 入盘三问

从盘子外拖进盘子里的某一列，松开时才问。不是打开卡片就问。

| 词 | 界面 | 规则 |
| --- | --- | --- |
| Fit | 下拉，默认 Yes | 必须是 `yes` 才算通过 |
| Conflict | 下拉，默认 No | 必须是 `no` 才算通过 |
| Start | 单行，最长 200 | 不能空。占位：What is the main risk if we start this now? |

对话框标题 `Add to today`，说明 `Answer once, for this entry.` 按钮 Cancel / Add。Cancel、Esc、点遮罩 = 不入盘，卡片不动。

没通过（Fit 为 No，或 Conflict 为 Yes，或 Start 为空）时：

- 若这次请求带了 `force: true`，并且设置里 `plate_force` 为真，仍然入盘，`forced: true`。
- 否则拒绝，提示 `Answer the plate check`。卡片留在原列，不入盘。

`plate_check` 为假：不弹这三问，空答案也可以入盘。

顶栏 `Force add` 勾上时，立刻把 `plate_force` 写成真；取消勾选写成假。下一次入盘请求里的 `force` 就是这个勾选状态。

若落点列和当前列不同：先按第 7 节看能不能换列。不能换（没答完或不是相邻列）就停住，打开缺的词；词补上并保存成功后，再继续入盘流程（那时才弹三问）。三问没通过则列也不变、也不入盘。

入盘成功且列也变了：任务换列，父任务的子任务跟着换列，并成为新列的一级任务（入盘总是一级）。开始日规则同样生效。

### 10.3 出盘、盘中换列

- **出盘**：从盘子里拖到主看板的某一列。不另问三问。列变了才走第 7 节的自检。成功后这条记录 `active: false`，写 `left_at`。列没变则只出盘。
- 盘子那一排的 Archived 算「盘子外面」。Deliver 上、且已在盘里的卡，拖到盘子这排的 Archived：先出盘，再归档。归档失败则引用还在。
- **盘中换列**：在盘子里拖到另一列。不重新问 Fit / Conflict / Start。前进仍要答目标列的词。没通过则列不变，引用还在。
- 主看板上拖一张 **已经在盘里** 的卡去另一列：同样只换列，不出盘，也不重问三问。

容量不限制。

### 10.4 收盘与再打开

点 `Clean`，弹出整盘三问，不是每张卡一问。都可以空着。

| 词 | 占位 |
| --- | --- |
| Agree | What did we agree today? |
| Open | What remains unconfirmed? |
| Watch | What will we review next? |

标题 `Clean today`。说明：One note for the whole plate. The plate then clears.

确认后：

- `reviews` 最前插入 `{ agree, open, watch, at }`。`at` 为本地 `YYYY-MM-DD HH:MM`。
- 所有仍活跃的入盘记录关掉，并写 `left_at`。
- `closed` 设为 true。
- 不锁任务，不改任何任务状态，不改任务上的词。

点 `Open` 只把 `closed` 设回 false。不恢复刚才清掉的引用。当前界面不展示 `reviews` 历史。

## 11. 卡片上还有什么

收起时能看到：

- 优先级色条和 High / Mid / Low 标签，加标题。
- 若有 `block_reason`，标题下灰色一行，过长省略。
- Hold 不是 Normal 时，一枚胶囊：Challenge 绿、Align 蓝、Wait 琥珀。Normal 不显示胶囊。
- 有截止日：`Due 12/11` 这种，月份和日不补零。
- 有工单链接：蓝色 `Ticket`，新标签打开。点它不打开编辑区，也不算拖拽。
- 自检词，见第 8 节。
- 在盘里：一行 `Today`。
- 有范围变更：右上角 `▲`。悬停气泡是最新一条的 `change` 文字。
- `Show Log`：打开这张卡的全部动作日志。列是 Time / Field / Original / New。没有记录时写 `No changes yet.` 日志按时间新的在前。

点卡片其它地方打开编辑区。从按钮、输入框、链接上开始的拖拽要取消，避免一点就拖走。

## 12. 编辑区

点卡片打开居中对话框，大约 840px 宽。背后的卡片仍是摘要。

里面从上到下：

1. 标题，单行，最长 200。
2. **Priority**：High / Mid / Low 按钮。和列进度无关。
3. **Hold**：Normal / Challenge / Align / Wait。悬停说明：
   - Normal：Nothing special in the way
   - Challenge：Hard, and you can push it yourself
   - Align：It needs other people
   - Wait：Waiting on approval, permission, or a system
4. **Stress**：0–10 滑杆，旁边实时数字。
5. **Start** 与 **Due** 两个日期。可以清空。
6. 更早各列已有的词（只读成可点的词，点开第 8 节的单词小窗）。
7. 当前要答的那一组词。若正在等待一次前进，这里显示目标列的词，而不是卡片现在所在列。
8. **Ticket**：URL 输入，占位 `https://`。
9. **Notes**：多行备注，最长 4000，保留换行。
10. 有 `updated_at` 时，底部灰色 `Updated M/D`。
11. `Delete`。再确认。确认框按钮是 Cancel / Delete。

没有单独的「保存」按钮。

### 保存

- 改字后停约 3 秒自动保存。
- 标题、备注、工单、自检文字离开焦点时保存。
- 日期、滑杆、Check 下拉一改变就保存。
- 点 Priority 或 Hold 立刻保存。
- 这些中途保存 **只改数据，不写动作日志**。
- 关掉对话框（Close、Esc、点遮罩）时再保存一次。这一次把「打开对话框时的内容」和「现在的内容」比较，有差别的字段各记一行。中途自动保存过的中间值不单独成行。
- 若这期间用单词小窗改过某个词，那个词已经记过日志，关闭时用更新后的起点比较，避免同一改动记两行。
- 标题被清空：拒绝，提示 `Add a title`，不提交。
- 保存按顺序排队，避免两次 PATCH 交错。
- 日期框被清空的那一下先不提交，等真正的 change。
- 保存失败：顶上显示服务端的 `detail`。编辑区里的字还在。

动作日志里字段显示名：Title、Notes、Priority、Hold、Stress、Start、Due、Ticket、Status、Parent，以及各列的英文词。

## 13. 设置

Settings 对话框：

| 控件 | 存储 | 默认 | 作用 |
| --- | --- | --- | --- |
| Plate check | `plate_check` | 开 | 关则入盘不弹 Fit / Conflict / Start |
| Allow force add | `plate_force` | 关 | 开了，并且入盘请求 `force: true`，三问没过也能进盘 |
| Stage check | `gate_mode` | `required` | `required` = 前进必须答完；`hover` = 只悬停显示，不拦移动 |

顶栏 Force add 和这里的 Allow force add 是同一个 `plate_force`。

`scope_auto` 会存，默认 true。设置框里没有它，当前界面也不读它。

## 14. Scope changes

The current design is documented in [Scope changes and subtasks](scope-change.md). Cards show one amber pending-confirmation notice or a neutral history notice. Details keep basic properties on the left and Work agreement (Scope/Deliverable/Criteria), current checks and all direct subtasks on the right. Changes are reviewed inline; there is no separate action system or scope-child association.

`POST /api/tasks/{id}/scope` retains the legacy payload:

```json
{ "change": "", "trade": "", "confirm": "" }
```

For the legacy payload, nonempty `trade` remains limited to `delay`, `cut scope`, or `add resource`. Legacy notes remain readable and do not prove approval.

New operations are `draft`, `wording`, and `confirm`, with `pending_id`, `expected_scope`, `change`, and `resolution`. Scope writes track one pending net change independently of autosave logs. Confirmation requires a nonempty current scope, change explanation and impact/coordination result; incomplete drafts may be saved and closed. Stale decisions return 409. Wording-only changes stay in ordinary history, not scope events.

Confirmed changes retain before/after and timestamps in `scope_shifts`; `scope_initial` and `scope_reference` support comparison, with unknown legacy initial scope explicitly marked. Follow-up work uses the existing subtask endpoint and parent relationship. Child completion never confirms scope; delivery gates and parent/Today semantics remain unchanged.

## 15. 统计、备份、导出

界面上没有按钮。接口在：

- `GET /api/stats?project_id=`  
  不传则所有项目。本周从周一开始。`week_total` 是 `created_at` 落在本周的任务数。`open_count` 是状态不是 Deliver / Archived 的数量。`blocked_open` 是其中 Blocked 的数量。`open_stress_avg` 是未完成任务压力的平均值，一位小数；没有未完成则为 null。
- `POST /api/backup`  
  把当前 `data.json` 原文写入 `backups/YYYYMMDD-HHMMSS.json`。同一秒已存在则文件名再加上微秒。返回 `{ "file": "backups/...." }`。
- `GET /api/export`  
  下载当前文件，文件名 `data.json`。

## 16. 接口契约

写操作成功后返回 **整份** 状态（全部项目、任务、设置），不是单条。下面的错误文案要保持，界面直接拿来显示。

校验失败用 422，业务拒绝用 400，找不到用 404。

### 项目

- `POST /api/projects` `{ "name" }` → 追加一个空任务项目。
- `PATCH /api/projects/{id}` `{ "name" }` → 改名。
- `DELETE /api/projects/{id}` → 项目和任务一起删。

### 任务

`POST /api/tasks`

```json
{
  "project_id": "p_xxxxxxxx",
  "title": "写下这周真正卡住的地方",
  "description": "",
  "status": "backlog",
  "stress_type": "normal",
  "stress_score": 5,
  "block_reason": "",
  "priority": 2,
  "parent_id": null,
  "estimate_hours": null,
  "started_at": null,
  "deadline": null,
  "ticket_url": ""
}
```

有 `parent_id` 时忽略请求里的 `status`，父任务必须在 Input，新任务也在 Input。没有父任务时，不能直接建成 Archived。新建记 title、status，有工单再记 ticket。然后插到该组末尾。

`PATCH /api/tasks/{id}`

只更新出现的字段。可改：title、description、status、stress_type、stress_score、block_reason、priority、estimate_hours、started_at、deadline、checks、ticket_url。

另外两个控制字段，不会存进任务：

- `record_log`：真才写动作日志。
- `log_origin`：写日志时用的「改之前」。没有就用任务上的当前值。`checks` 按这个起点逐键比较。

`checks` 是合并，不是整块替换。

用 PATCH 改 `status` 时走第 7 节的服务端规则（比拖拽宽）。有父任务时拒绝，文案 `Drag a subtask to change its column`。状态真的变了，直接子任务跟着变，并各记一行 status（仅当 `record_log`）。然后按第 10 节清掉不该再活跃的盘子引用。

进入 `doing` 且请求没带 `started_at`、任务上也没有开始日：写成今天。

`DELETE /api/tasks/{id}` 删除自己和直接子任务，并关掉这些 id 的活跃盘子引用。

`POST /api/tasks/{id}/move?new_status=doing&parent_id=&index=0`

`index` ≥ 0。`parent_id` 空表示变成一级。规则见第 7、9 节。换列或换父都记日志。然后整理盘子引用。

### 盘子

`POST /api/tasks/{id}/plate`

```json
{
  "fit": "yes",
  "conflict": "no",
  "start": "权限可能今天批不下来",
  "new_status": "doing",
  "force": false
}
```

`new_status` 可省略，省略则不换列。换列发生在写入引用之前，走服务端状态规则。成功后插入一条 active 记录。

`POST /api/tasks/{id}/unplate` `{ "new_status": "todo" }`。不在盘里则 400 `This task is not on the plate`。

`POST /api/projects/{id}/plate/close` `{ "agree", "open", "watch" }`。

`POST /api/projects/{id}/plate/open` 无正文。

`PATCH /api/settings` 只更新提交的键。`gate_mode` 只能是 `required` 或 `hover`。

### 其它固定错误文案

| 情况 | 文案 |
| --- | --- |
| 项目不存在 | Project not found |
| 任务不存在 | Task not found |
| 父任务不存在 | Parent task not found |
| 想挂到子任务下面 | Tasks only nest one level |
| 非 Deliver 去归档 | Only a Deliver task can be archived |
| 状态跳得不合法 | This transition is not available; use the next workflow step |
| 词没答完 | Answer this column before leaving it / Answer this column before entering it |
| 工单不是 http(s) | Ticket must be an http or https link |
| 日期非法 | Date must be YYYY-MM-DD |
| 自检选项非法 | Choose one of the listed answers |
| 未知自检键 | Unknown stage check |

## 17. 新建时的默认

界面新建父任务只送项目 id、标题、`status: "backlog"`。其余用默认：Hold = Normal，压力 5，优先级 Mid，无父任务，无日期，无工单，无备注。

界面新建子任务只送项目 id、标题、`parent_id`。

## 18. 用这些场景验收

做完后，不看实现、只操作界面，下面都应成立。

1. 只开本机。换 `PORT` 后地址跟着变。没有 `data.json` 时能从示例起来。
2. 新建两个项目，切换、改名、右键删除。刷新后仍停在上次的项目。
3. Backlog、Archived 默认收起，点开、Hide，刷新后保持。
4. Backlog 回车出现父任务。把它拖进 Input 后，卡下回车出现子任务。在 Backlog 里不能建子任务。
5. 拖到旁边一列，变一级任务；若有子任务，子任务跟着到同一列。同一列里拖进另一张卡的边框，变成子任务。有子任务的卡不能再被收进别人下面。跳列拖不动。
6. 从 Backlog 拖向 Input，Pain 或 Keep 空着：卡片不动，编辑区打开并停在空题。填完并成功保存后，卡片才进入 Input。若 Input 的五个词也空着，在它们写完之前仍不进入。
7. 从 In progress 拖回 Input，不弹新题。
8. 设置改成 Only show on hover 后，空着词也能前进。
9. 只有 Deliver 能进 Archived。Archived 只能回 Deliver。
10. 拖进 Today Plate：先能换列，再答 Fit / Conflict / Start。Fit=No 不进盘。勾上 Force add 且设置允许时，Fit=No 也能进，卡片两处都在。子任务拖不进去。
11. 已在盘里的卡在盘内换列，不再问三问；前进仍要答目标列。拖回主看板则离开盘子，状态落到松开的那一列。
12. Clean 后下面只剩 Cleaned，盘里的卡都出去了，列状态不变。Open 之后盘子是空的，可以再拖。
13. 收起的卡上：优先级颜色、截止日、Ticket 新标签打开且不弹出编辑区、当前列的词、悬停看到问题或答案、改过两次的词有下划线。
14. 编辑区改两行备注，关掉再开，仍是两行。关掉之后动作日志只有净变化，没有每一下自动保存。
15. 点词只开这个词的小窗，能改、能看这个词自己的记录。
16. 删父任务会提示并连子任务一起消失。删掉正在盘里的卡，盘子里也不再出现。
17. 把任务拖进 In progress，原来没有开始日，则开始日变成今天。
18. 旧数据里的 `control_score: 3` 读入后变成压力 7，并且字段消失。

## 19. 明确不做

- 账号、权限、多人同时编辑。
- 把服务暴露到局域网或公网。
- 数据库、队列、对象存储。
- 甘特图、搜索、按优先级筛选、手机上的单列视图。
- 同列里用拖拽上下重排（现在松开在空白处不会换顺序）。
- 在界面上展示收盘历史、历次入盘问答、统计数字、备份和导出按钮。
- 在界面上编辑 `block_reason`、`estimate_hours`，或主动提交范围变更三问。

最后这两项如果要做成早先 `docs/today-plate.md` 里的样子，是新增，不是复现当前屏幕。
