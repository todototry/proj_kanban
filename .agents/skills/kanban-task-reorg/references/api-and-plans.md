# API 与方案操作

脚本只依赖 Python 标准库。默认服务 `http://127.0.0.1:12345`，可用 --api 改已有
loopback 端口；禁 remote、凭据、代理与重定向，不自动启动服务。API 读取可能正常备份
或迁移，不能承诺零磁盘副作用；本脚本不直接读写个人存储。

## 能力

| 命令/操作 | API | 记录与限制 |
| --- | --- | --- |
| read | GET /api/state | 只返回选定投影；默认每页 30，不加载历史正文 |
| history | GET /api/history | 分页定向读取；--field 是输出过滤，不代表服务端过滤 |
| history --relations | GET /api/history | 紧凑输出关联父子变更与当时名称快照，可查已删除 ID |
| create | POST /api/tasks | 顶层 backlog/defining；初始 title/status/非空 checks 等事件 |
| patch | PATCH /api/tasks/{id} | 精确文本白名单，record_log=true，保留其他 checks |
| reparent | POST /api/tasks/{id}/move | parent_id 查询参数，状态不变，update_subtasks=false |
| preview | 无 | 校验计划/批准子集，不联网 |
| apply / verify | 上述 + OpenAPI/history status | 原值、历史、副作用核对；verify 不写入 |

apply/verify 要求 split history，用请求级事件核对来源。legacy 支持 read/history/preview，
但新卡创建没有同等请求 lineage，故拒绝写入，不擅自 Separate history。
这不是要求所有用户现在迁移；仅是安全自动写入的前提。

没有 merge/split 端点；以 create/patch/reparent 组合，但无自动删除来源卡、迁移旧历史、
转移 Today/里程碑/联系人。新版父子关系已有三方关联历史；依赖接口仍不记录依赖变更，
本工具不写依赖，只报告建议。不能把“父子关系可审计”推广成所有关系都可审计。
不得把技术 history 当完整审计或已获接受的证据。

## 父子关系历史

```sh
python3 .agents/skills/kanban-task-reorg/scripts/task_reorg.py history --task task_parent --relations
```

查询子任务、原父、新父或已删除任务 ID 均走 `/api/history`，无需当前任务仍存在。
父子变更仍是 `field_changed`：子任务 field=parent_id、原父=Subtask moved out、
新父=Subtask moved in。关联信息在 **metadata.parent_change**，不是 payload 中。
同一次变更共有 operation_id，记录 child/old_parent/new_parent 的 ID 与当时标题、
source_project/target_project 和 reason。reparent/attach/detach/create/project_transfer
解释不同历史来源；本 skill 只执行已批准的同项目 reparent，不自动迁移。

`--relations` 按 operation_id 合并所查询实体的记录，保留事件引用、时间和完整冻结快照，
不输出无关字段历史。单任务查询只有该任务事件，不声称查询了所有参与方。
旧 parent_id 事件没有快照时明确 snapshot_available=false，保留原始 before/after，
不根据现有结构重建历史。--field 与 --relations 同用时先过滤字段；分页完整性仍报告。

写后 verify 要求本请求子任务事件及原/新父的应有事件具有同一快照和 operation_id，
并核对准确 ID、项目、原因与 before/after。attach/detach 为两方，reparent 为三方。
任何父事件缺失、快照不同或只剩旧单字段日志，都不算新版关系历史核对成功。
使用快照名称而非当前标题，因此后续重命名不改变历史解释。

## Plan v1

下面是虚构示例，只有 read 得到真实原值并经用户批准后才能用于 apply。

```json
{
  "version": 1,
  "plan_id": "reorg-example-round",
  "operations": [
    {
      "id": "new_parent",
      "kind": "create",
      "project_id": "project_example",
      "body": {
        "title": "交付可供接收方使用的导出功能",
        "status": "defining",
        "description": "整合实现与验证；来源任务保持独立记录。",
        "checks": {
          "scope": "本轮导出约定字段，不包括导入。",
          "deliverable": "可使用的导出功能。",
          "criteria": "接收方按约定样例核对字段与读取结果。"
        }
      }
    },
    {
      "id": "attach_child",
      "kind": "reparent",
      "project_id": "project_example",
      "task_id": "task_export",
      "before_parent_id": null,
      "after_parent_id": "$new_parent",
      "status": "defining"
    },
    {
      "id": "clarify_child",
      "kind": "patch",
      "project_id": "project_example",
      "task_id": "task_export",
      "changes": {
        "checks.scope": {"before": "导出", "after": "实现约定字段的导出；整体验收由父任务承担。"}
      }
    }
  ]
}
```

- Plan 只含 version/plan_id/operations，1–50 项；operation ID 在本轮唯一固定。
- create 的 body 必须显式 title 和 status=backlog/defining，支持 description、
  attention_note、普通 checks；不允许初始关系/日期/优先级/进度/联系人/Decide。
  默认参数由 API 给定：priority=2、progress=0、无日期/父任务/Today。
  所有新增工作与接受条件必须展示批准，不用“创建”泛泛授权填入未经确认要求。
- patch 只允许 title、description、attention_note 和普通文本 checks（pain/value/who/
  scope/deliverable/criteria/ship/approach/find/risk/stuck/wait/verify/fit/next）。
  每个 before 是准确原文，after 是最终批准完整文本。限制：title 200、note 500、其余 4000。
  不支持 class/when/状态/关系/联系人等字段。关系不能塞进 PATCH。
- reparent 必须给真实 status、准确 before_parent_id/after_parent_id；null 表示顶层。
  脚本发送空 parent_id 查询值来解除关系（不发送该参数意味着保留原关系）。
  只能挂到同项目顶层父任务，不能自包含或把有子任务的任务直接嵌套。
- `$operation_id` 引用前面 create 的新任务，create 也必须显式批准；不自动扩大批准集。
  创建应直接给最终内容，避免后续修改创建字段导致恢复核对不再匹配。
  原任务的多项变更须按依赖顺序排列；全体预检模拟顺序，实际仍逐项独立事务。
- 相同完整操作产生稳定 X-Mutation-ID。恢复沿用 plan/operation/正文，不换 ID，
  不按同名标题猜新卡；用 request_id 对应初始 title 事件恢复真实新 ID。
  对已完成同稿 apply 只核对不写入；若当前值匹配但无本 plan 历史，明确核对不完整。

## 日期副作用

关系调整会汇总父日期，可能顺延有日期的依赖任务。必须展示/批准每项**实际自动变化**：

```json
"effects": [{
  "task_id": "task_parent",
  "changes": {
    "started_at": {"before": null, "after": "2027-01-04"},
    "deadline": {"before": null, "after": "2027-01-08"}
  }
}]
```

effects 是该操作的批准范围，不是 PATCH 请求，不直接改日期；只支持 Start/Due 的
准确 before/after。脚本纯函数预测当前 API 的汇总和 finish-to-start 顺延，与 effects
完全不同即在写前拒绝并打印预测差异，不能自行采用预测作为批准。写后核对值和事件。
可引用前面已批准的新父 ID。effects 为实际变化，不加入无变化行。
业务规则升级后仍由 API 最终执行；预测不是服务端锁，副作用复核不替代并发保护。

create/reparent 固有排序变化已在 preview warnings 中披露；script 不指定 index。
有效 Today 中任一家族相关引用会阻止 reparent，需单独获准处理 Today；不能因梳理
自动失活引用。其他项目、任务文本、状态、日期、milestone、Today 等非批准变化会
使核对失败；不回滚、停止后续。

## 命令与恢复

```sh
python3 .agents/skills/kanban-task-reorg/scripts/task_reorg.py preview < /path/to/private-plan.json
python3 .agents/skills/kanban-task-reorg/scripts/task_reorg.py apply --approve new_parent --approve attach_child --ack-no-atomic-guard < /path/to/private-plan.json
python3 .agents/skills/kanban-task-reorg/scripts/task_reorg.py verify --approve new_parent --approve attach_child < /path/to/private-plan.json
```

Agent 将自然语言批准映射为 operation IDs；flag 本身不是授权。preview/verify 无 --approve
时检查全稿，但不意味着批准 apply。stdin 默认不落盘；--plan 只读用户指定私有方案文件。
不把个人内容通过脚本自动保存入 repo，不读 .env* 作为 plan。

成功输出含任务 ID、字段/history 核对、效果核对、非批准变化、新建 IDs；不返回整个
变更后看板或历史正文。请求超时/HTTP 错误后只读核对，没有自动重发。
无法证明本请求结果即 unknown/stopped，剩余操作 not_attempted；禁止宣布整轮成功。
verify 可先核查未知结果。再试必须用户明确批准恢复同稿，不能重开 create 制造副本。
PATCH 改 scope/deliverable/criteria/who 可能建立基线或 pending，均不代表已获同意。
