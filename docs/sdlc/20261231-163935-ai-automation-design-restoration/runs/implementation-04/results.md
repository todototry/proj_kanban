# Regression results 04

Execution: failed. Backend ran 671 tests, with one failure and two errors (668 passing); Node 221/222. Exact commands/timestamps/exits: logs/execution.json.

Backend issues were test assertions using typed-artifact fields as top-level projection fields, and a byte-level baseline captured before fixture migrations. Node failure exposed legacy cached Today review compatibility. The subsequent implementation-05 run corrects these and passes without removing stale/selection validation. Original logs and hashes remain preserved.
