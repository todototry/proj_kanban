# 项目看板

本地看板。一个项目一条板，四列横排。拖动卡片改状态。

数据写在这个目录的 `data.json`。只监听本机，不连外网，不用数据库。

## 启动

```bash
./start.sh
```

浏览器打开 http://127.0.0.1:12345

第一次运行会创建 `.venv` 并安装 FastAPI。之后只启动服务。装好 [just](https://github.com/casey/just) 的话也可以 `just run`。

换端口：`PORT=8080 ./start.sh`

## 怎么用

- 项目在顶部做成一排标签。点标签切换，右侧 + 里回车新建，右键标签删除，双击当前标签可改名。Force add 和 Settings 在这一排的右端。标签下面直接是各列。
- 平时四列横排并均分屏幕宽度：Input、In progress、Blocked、Deliver。Blocked 用暖色。横向拖动改状态。
- Backlog 的开关在看板最左边，默认收起，点开才出现在 Input 左边。Backlog 底部回车只建父任务。
- 父任务拖进 Input 后，卡片下方回车建子任务。拖到另一列的任何位置，都是换到那个状态，并成为这一列的一级任务。只有仍在同一列里、拖进另一张卡片的边框时，才会变成它的子任务。父任务换列时，子任务跟着走。已经有子任务的卡片不能再挂到别的任务下面。删父任务会连子任务一起删。
- Archived 的开关在看板最右边，默认收起。只有 Deliver 里的任务可以拖进去。
- 点开卡片会打开一块较宽的编辑区，文字题和备注可以写多行。每张卡可以填一个 Jira 链接，收起时显示为 Ticket，点链接不会打开编辑区。截止日也会写在收起的卡片上。每一列的问题是一个英文词，收起的卡片上会带着当前列的这些词；空着时鼠标停在词上能看到问题，答过之后停的是你写的答案。前面几列已经写下的词也会留在卡片上。打开卡片时，之前各列收成同样的词。鼠标停在词上看到当前内容；点一下打开这个词，可以改，下面是它自己的修改记录。这个词写过之后又改过，词上会多一道下划线。卡片上不再单独放 Scope changed。拖到下一列如果还没答完，会先打开这些空题；填完并关掉之后，卡片才挪过去。离开 Backlog 要先答 Pain / Keep。再前进要答目标列的词：Input 是 Decide / Scope / Done / Time / Who，In progress 是 Ship / Find / Risk，Blocked 是 Stuck / Wait / When，Deliver 是 Check / Sent / Fit / Next。后退不用再答。路线是 Backlog → Input → In progress → Blocked → Deliver → Archived，一次只走相邻一列。下面一行是 Today Plate，拖进去要答 Fit / Conflict / Start，拖出来就离开。状态和在不在盘可以一次拖拽一起变。
- 每张卡片左缘按优先级着色：High 红、Mid 黄、Low 蓝。标题旁有同样的标记。
- 详情里 Priority 是重要程度：High、Mid、Low。Hold 是这件事卡在哪：Normal 没什么特别阻碍，Challenge 难但自己能推，Align 要别人配合，Wait 卡在审批、权限或系统。Decide 是这件事定了没有：Idea、Suggestion、Decided。列是进度，这三样分开。
- 压力 0–10，越高越重。拖进 In progress 时，如果还没有开始日期，会记下来。
- 删除任务在打开的卡片底部。删除项目是在顶部标签上右键。都会再问一次。
`POST /api/backup` 写 `backups/`。`GET /api/export` 下载 `data.json`。

`data.json` 不进 git。第一次启动若还没有它，会从 `data.example.json` 复制一份示例。

## 接口

| 方法 | 路径 | 作用 |
| --- | --- | --- |
| GET | `/api/state` | 全部项目和任务 |
| POST | `/api/projects` | 新建项目 `{name}` |
| PATCH | `/api/projects/{id}` | 改名 |
| DELETE | `/api/projects/{id}` | 删除项目及其任务 |
| POST | `/api/tasks` | 新建任务 |
| PATCH | `/api/tasks/{id}` | 修改任务 |
| DELETE | `/api/tasks/{id}` | 删除任务 |
| POST | `/api/tasks/{id}/move?new_status=blocked` | 拖拽改状态 |
| GET | `/api/stats?project_id=` | 未完成数量、平均压力 |
| POST | `/api/backup` | 写 `backups/` |
| GET | `/api/export` | 下载 `data.json` |

写操作成功后返回整份数据。交互文档在 http://127.0.0.1:12345/docs 。

状态键是 `backlog`、`todo`、`doing`、`blocked`、`done`、`archived`。类别是 `normal`、`challenge`、`align`、`wait`。开始日和截止日都是 `YYYY-MM-DD` 或空。压力字段是 `stress_score`，0 到 10，越高压力越大。旧的 `control_score` 会按 `10 - 原分` 换算一次。
