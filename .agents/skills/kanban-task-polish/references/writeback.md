# 可复用的 API 写回

`scripts/task_patch.py` 仅通过 loopback 看板 API 写入批准的文本字段，不改 JSON 文件。
Agent 将聊天中的批准转换成精确 plan，不要求用户了解 JSON 或 CLI。

## 本地 API 与浏览器的边界

`task_patch.py` 直接通过 HTTP 调用本地看板，不依赖浏览器或浏览器登录态。
本地 loopback API 写回无需加载 `web-access` 或浏览器 skill，不运行 Chrome/CDP
依赖检查，不启动 proxy，不打开 tab，也不要求 remote debugging 授权。
即使浏览器不可用，只要已有看板 API 可访问，仍可使用脚本；API 不可访问时报告问题，
不要为写回自动启动/重启看板或浏览器。

标准路径是：文件只读 → 脚本 `preview` → 明确批准后 `apply` → `verify`。
GET/PATCH 的正常备份/迁移副作用与非原子原值检查仍须说明。外部联网、消息发送或
真实网页操作是独立动作，须另行获得相应授权并加载适用 skill；不能借本地写回例外执行。

## Plan

```json
{
  "version": 1,
  "plan_id": "polish-round-example",
  "tasks": [{
    "project_id": "project_example",
    "task_id": "task_example",
    "groups": {
      "表达润色": {"title": {"before": "Old title", "after": "Clearer title"}},
      "内容补强": {"checks.criteria": {"before": "", "after": "An agreed example passes the documented check."}}
    }
  }]
}
```

- before/after 是用户批准的准确文本，不是摘要或未经批准的二次改写。
- 修改类型直接使用“表达润色”“内容补强”“证据整理”。工具验证结构，不自动判断语义。
- 聊天中的“只改表达”“整理已有信息”“新增或改变要求，待确认”分别映射为
  “表达润色”“证据整理”“内容补强”。展示标签不直接传给工具；按旧分类名称批准仍有效。
  映射只转换名称，不改变已批准的字段、before/after 或批准范围。
- 同一字段不得跨类型重复。字段白名单为 title、description、attention_note、普通文本
  checks；不包含 class、when、状态、日期、priority、关系或 alignment 操作。
- plan_id 每轮唯一且稳定，批准后的同稿重试沿用；改正文/原值或重开一轮必须重新批准。
- 默认 stdin，不持久化。需要跨会话保存时只用用户指定私有/忽略位置；不存进 Git。
  技能创建本身不授权保存用户任务内容。

## 使用

```sh
# 所有修改的本地预览，不读写 API。
python3 .agents/skills/kanban-task-polish/scripts/task_patch.py preview < /path/to/private-plan.json

# “只采用表达润色”：仅写该类型。工具 flag 不能代替真实批准。
python3 .agents/skills/kanban-task-polish/scripts/task_patch.py apply --approve task_example:表达润色 --ack-no-atomic-guard < /path/to/private-plan.json

# “写回第 1 条”：将编号解析为 Task ID，采用该任务表中明确列出的新值。
python3 .agents/skills/kanban-task-polish/scripts/task_patch.py apply --approve task_example --ack-no-atomic-guard < /path/to/private-plan.json
# “只写回 Criteria”：仅采用该字段。
python3 .agents/skills/kanban-task-polish/scripts/task_patch.py apply --approve task_example:checks.criteria --ack-no-atomic-guard < /path/to/private-plan.json

# 复核已批准内容，不发送 PATCH。
python3 .agents/skills/kanban-task-polish/scripts/task_patch.py verify --approve task_example < /path/to/private-plan.json
```

可以重复 --approve 选择多任务。没有 approve 时 apply 在任何网络调用前拒绝。
Agent 负责将用户自然语言映射到 Task/类型/字段。用户不需要记工具参数或类型代码。
preview/verify 未指定 approve 时查看全稿，不构成批准。--api 可设置已有 loopback 端口；
禁止 remote URL、凭据、proxy、redirect。不自动启动或重启个人板。

## 安全与结果

1. apply 验证当前 `/openapi.json` 并读取 `/api/state`。先预检全部批准项的身份与原值，
   每条写前再检查；任何值既不是 before 也不是 after 都停止，不覆盖。未批准字段
   不发入 PATCH，checks 使用服务的合并机制。多任务不是原子批次，失败后停止剩余项。
2. 当前 API 没有通用 atomic compare-and-set，客户端检查仍有竞态窗口。提前说明并
   避免并发编辑；`--ack-no-atomic-guard` 不创建锁。若 In progress 缺 Start date，
   服务文本更新会自动补日期，工具拒绝写入，避免产生未批准副作用。
3. 每个准确 plan/批准字段集生成稳定 X-Mutation-ID，record_log=true。HTTP 错误或
   超时后只复读、不自动重发。缺少结果/receipt 证据时报告 unknown 并停止；不要换 ID
   盲目重试。Legacy 的历史没有等同 split 的请求 receipt，不能保证同等重放安全。
4. 复读目标值、历史变化、未批准字段及 Today；仅输出核对摘要，不打印全板/全历史。
   实际 PATCH 后 history 缺失、结果未知或核对不一致都不是完整成功。已为目标值则不
   PATCH，返回 already_matches_no_write，也不宣称本轮写入；相关历史缺失会明确标记。
   Today 比较规划内容，将服务补齐的空 entries 默认值视作等价，旧 closed/reviews 字段忽略，
   但实际引用、小时数、关闭状态或复盘变化仍报告异常。
5. `first_definition_baseline_not_consent` 表示首次填写建立基线；
   `awaiting_alignment_not_consent` 表示有 pending。都不证明利益相关方同意。
   不自动提交 agreement alignment。文本写入不等于执行完成。
6. 若检测到非批准字段变化，报告（可能有并发编辑或服务副作用），不回滚别人的工作。

选择器测试证明范围/只读行为；task_patch 专项测试需单独验证 preview、批准过滤、
最小 PATCH、原值冲突、超时无盲重试、历史核对与副作用。所有测试只用临时数据和
伪客户端/隔离 ASGI，不向个人板发送测试请求。
