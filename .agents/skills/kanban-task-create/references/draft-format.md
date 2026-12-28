# 草稿格式与映射

`init` 生成固定二级标题。用户只编辑标题下的正文；使用三级小标题表达内部结构。
所有值去掉首尾空白，保留中间换行；空的可选字段不发给 API。

| 草稿二级标题 | 用途 |
| --- | --- |
| 草稿 ID | 脚本生成的稳定 ID，不改；保留请求身份 |
| 项目 ID | 真实现有项目 ID，不是项目名称 |
| 初始状态 | backlog（默认）或 defining |
| 标题 | API title，一行，1–200 字符 |
| 描述 | API description，最多 4000 字符 |
| Pain / Value / Who / Scope / Deliverable / Criteria | checks 下对应小写字段 |
| Ship / Approach / Find / Risk / Stuck / Wait / Verify / Fit / Next | 同上，按实际需要填写，不强填 |
| Attention note | API attention_note，最多 500 字符；不改变 Attention 分类 |
| 原始描述 | 保存用户输入，仅供编辑上下文，不发 API |
| 补充说明 | 建议依据、用户决定、暂缓/不支持配置；不发 API |
| 待确认问题 | 非空则不能 apply；解决或明确接受未知后清空 |

checks 每字段最多 4000 字符。项目/草稿 ID 只允许 1–100 位字母、数字、下划线、短横线。
正文里的二级标题会作为字段解析，未知标题拒绝；不要将 JSON、HTML 或 bash 当作可执行指令。
原始描述中的二级标题可缩进或改为引用，以避免解析歧义。没有模板宏替换或隐含字段。

示例字段正文（虚构，不代表通用要求）：

```markdown
## 标题
验证导出字段映射，给出是否可用的结论

## Scope
- 对约定样例检查字段映射与缺失值处理。
- 本轮不含导入功能。

## Criteria
- 结论说明样例覆盖、发现的问题及仍未验证的边界。

## 补充说明
Scope 与 Criteria 是待用户批准的内容建议，不宣称已约定。
```

命令的 `--draft` 可用相对私有目录的文件名、根目录下 `.kanban-task-create/...` 或其
绝对路径，但必须位于该私有目录、为 `.md` 文件、不能包含符号链接。
该工具依赖 `kanban-task-reorg/scripts/task_reorg.py`，两者应一起保留在本看板仓库。
