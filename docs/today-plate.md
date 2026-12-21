# 今日盘子与自检

> **父子状态独立（2026-12-21）：** 父子 Today 引用仍互斥，兄弟子任务可分别加入。任务状态变化只更新自身；归档父任务不会清除仍在进行的子任务的 Today 引用或小时数。子任务从 Today 拖回另一 Board 状态列会保留归属、确认自身状态变化，并移除自身 Today 引用。

> **当前规则（2026-12-21，以下为历史设计）：** 状态值统一为 `backlog` / `defining` / `in_progress` / `blocked` / `delivering` / `archived`。Today 引用与任务状态、归属独立，子任务可单独加入。Delivering 按执行工作已完成处理，不计入待处理压力，但保留已分配小时数直到移除或归档。归档前检查 Verify/Fit/Next，hover 模式允许跳过。最新完整规则以 README 为准。

记录于 2026-12-10。这是当前需求，尚未改界面。

盘子是「今天打算主动推进的任务集合」。Backlog、Input、In progress、Blocked、Deliver 都能入盘。Archived 不能入盘。拖进 Archived 时，卡片同时出盘。入盘门槛在拖入盘子时触发，不要求任务先走到 Input。

只有一级任务能入盘。子任务跟着父任务换列，不单独进盘子。父任务留在盘里时，引用还在。删掉正在盘子里的卡，引用一起消失。

卡片状态和盘子是两件事。状态决定卡片停在哪一列、自带哪一组词。盘子只规划今天的精力，不改变任务状态，也不把卡片从原列挪走。

## 状态列上的词

卡片只走 Backlog → Input → In progress → Blocked → Deliver。前进要答目标列的词。后退不用再答。离开 Backlog 要先答 Pain、Keep。词是英文，hover 是一句英文自问。答过的词留在卡片上。

| 位置 | 词 | Hover 自问 |
| --- | --- | --- |
| Backlog | Pain | What goes wrong if nobody does it? |
| Backlog | Keep | Why is this worth keeping? |
| Input | Class | Is this an idea / suggestion / decided work? |
| Input | Scope | What is inside this scope, and what is not? |
| Input | Done | What counts as done for this task? |
| Input | Time | How much time can this get this week? |
| Input | Who | Who does it, and who else is needed? |
| In progress | Ship | What can you hand over when this step is done? |
| In progress | Find | What finding have we learned so far? |
| In progress | Risk | Where is this most likely to stall? |
| Blocked | Stuck | What is it stuck on? |
| Blocked | Wait | Who or what is it waiting for? |
| Blocked | When | Which day will you look at it again? |
| Deliver | Check | Are all deliverables ready? |
| Deliver | Sent | Did it go out, and did they take it? |
| Deliver | Fit | Did this solve the original problem? |
| Deliver | Next | What is the one follow-up? |

Class 三选一：idea / suggestion / decided work。Trade 三选一：delay / cut scope / add resource。Check 是 Yes / No。When 是一个日期。其余是一句短文。

Archived 仍是 Deliver 之后的收起列，没有这组词。

## 不属于状态列

这三组不跟着卡片横向流转，也不会让每张卡答二十多题。

### 入盘门槛

挑选进今日盘子前，拖入盘子、松开时弹一次。不是每次打开卡片都弹。

| 词 | Hover |
| --- | --- |
| Fit | Does it fit today’s plate capacity? |
| Conflict | Does it conflict with existing commitments? |
| Start | What is the main risk if we start this now? |

Fit、Conflict 用 Yes/No。Start 是一句简答。Fit 选 No，或 Conflict 选 Yes，或 Start 空着，算没通过。关掉弹窗就是不入盘。已经在盘里的卡再拖一次，不弹这三问。没通过时放回原列；若允许强制入盘，也可以仍然加入。强制入盘的开关在页面右上角，Settings 里也能关。容量不限。

通过后，盘子里出现这张卡的引用。这组回答绑在「这一次入盘记录」上，不写进卡片的永久字段。出盘后再拖入，重新答一遍。若落点列和当前列不同，先过入盘三问，再过那一列的自检。任一不过，卡片留在原列，不入盘。

### 范围变更

和在不在盘子里无关。改了 Scope 并保存，或点了卡片上的 Scope Changed，才弹出。

| 词 | Hover |
| --- | --- |
| Change | What changed in scope? |
| Trade | What trade-off: delay / cut scope / add resource? |
| Confirm | Who approved this change? |

回答追加为这条任务的一条变更日志，不打断横向流转。任务若正在盘子里，盘子里高亮这条变更；不在盘子里也照常记下。

### 今日盘子汇总

一天结束，用户点 Close Today Plate，才弹出。问的是整张盘子，不是单张卡。

| 词 | Hover |
| --- | --- |
| Agree | What did we agree today? |
| Open | What remains unconfirmed? |
| Watch | What will we review next? |

存成当日一条复盘，挂在盘子的时间线上，可回看。不写到任何任务卡片上。收盘同时清空并关闭盘子。不因此锁定卡片，也不禁止当天再打开。

## 四种操作

盘子里的卡片是引用。下面四下都作用在同一张卡上，但改的不是同一组数据。

| 操作 | 怎么做 | 状态列 | 这一列的词 | 这次入盘记录 | 范围日志 |
| --- | --- | --- | --- | --- | --- |
| 入盘 | 从盘子外拖进盘子里的某一列，松开 | 落在哪一列就换到哪一列；同一列则不动 | 列变了才要答目标列 | 新建一条，答 Fit / Conflict / Start | 不动 |
| 出盘 | 从盘子里拖到盘子外 | 落在盘子外的某一列上就换列；没落在列上则不动 | 列变了才要答目标列 | 这条结束，卡离开盘子；回答留在当天记录里 | 保留 |
| 盘中换列 | 在盘子里拖到另一列。盘子外的列上拖，效果相同 | 换到相邻一列 | 前进要答目标列；没答完就停在原列 | 仍挂在同一次入盘上，不重新问入盘三问 | 保留 |
| 盘中改内容 | 点开卡片改标题、备注、日期、优先级、压力，或当前列的词 | 不动 | 改哪格存哪格 | 不改写 Fit / Conflict / Start | 只有改了 Scope，或点了 Scope Changed，才追加 |

落在盘子里还是盘子外，决定在不在盘。落在某一列上，决定状态。两件事一次拖拽可以同时发生。Deliver 里的卡可以先入盘，再直接拖到盘子外的 Archived，这一下就是出盘，同时归档。Archived 没有自检词。若这一列换不过去，状态留在原地，引用也留在盘子里。

出盘本身不另弹自问。拖到盘子外又落到另一列，才走那一列的自检。同一天再拖进来，算新的一次入盘。

盘中换列之后，引用还在盘子里，浅色 Today 还在，并出现在盘子里的新列。后退不重问。自检没通过时，列不变，引用也不消失。

盘中改内容写进卡片本身。列上那张卡和盘子里的引用一起变。入盘三问是松开拖拽时的记录，要改它们，先出盘再入盘。

## 界面与操作

主视图上下两排，列对齐，交互相同：上面是全部卡片，下面 Today Plate 只放今天选中的引用。两排都是 Backlog、Input、In progress、Blocked、Deliver。

卡片的状态以它落在哪一列为准，上面那排和盘子里一起移动。引用带浅色 Today 标记。点开它，填的仍是当前状态那一组词。

范围变更在卡片右上角用小三角标出，hover 可看变更记录。入盘记录在卡片侧边收成一行，例如 “Added to plate 2026-12-10”，默认收起。出盘后这一行改成当天已移出，不继续出现在盘子里。

## Action log

这张卡上的字段只要有一次真的改动，就追加一行。没改的字段不记。一次保存改了多个字段，就记多行。不记理由。

| 列 | 内容 |
| --- | --- |
| field_name | 被改的字段名，例如 `status`、`title`、`Scope` |
| origin_state | 改之前的值。新建时为空 |
| new_state | 改之后的值 |
| timestamp | 本地时间，人能直接读，例如 `2026-12-10 19:27` |

入盘三问和当日收盘记在盘子上，不进这张卡的 action log。范围变更的 Change、Trade、Confirm 写进卡里时，各自记一行。日志挂在这张卡上，新的在前。

## Settings

- 入盘校验：开或关；是否允许强制跳过
- ScopeShift：改 Scope 时自动弹出，或只手动触发
- 自检：hover 预览，或流转时强制弹出

## 一天的例子

1. 一张卡在 Blocked，Stuck、Wait、When 已经填好。
2. 今天要推进它，拖到底部 Today Plate。
3. 松开后答 Fit、Conflict、Start。通过后进入盘子。
4. 在盘子里把它从 Blocked 拖到 In progress，触发 Ship、Find、Risk。上面那一排的卡跟着到 In progress。
5. 改标题或原来的答案，只更新卡片。Fit / Conflict / Start 不变。
6. 范围要改，修改 Scope，弹出 Change、Trade、Confirm，记一条变更。盘子里的引用高亮这条变更。
7. 今天不做了，把引用拖到盘子外。卡仍在 In progress，已填的词还在。当天再拖回来，重新答入盘三问。
8. 傍晚点 Close Today Plate，填 Agree、Open、Watch，盘子清空并关闭。
9. 明天它仍在 In progress。还要做的话，再次拖入盘子，重新答当天的入盘三问。
