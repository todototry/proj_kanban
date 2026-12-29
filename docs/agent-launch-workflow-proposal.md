# Agent Launch design (current implementation)

The earlier phase/status proposal in this repository was superseded. The implemented design
uses one editable complete Prompt plus an optional global template library and one result
contract; see [Launch agents from Today](today-agent-launch.md) for behavior and API details.

Key points:

- No investigate/enrich/implement phases, no status→phase defaults, no read-only/edit modes
  or readiness gates blocking launch. Task status and incomplete fields are hints only.
- One Git-tracked flat template file `config/agent-prompts.json` (`id`, `label`, `hint`,
  `target_field`, `prompt`), result schema `kanban.result.v1`, target-field whitelist validated
  by the server. Settings → Agent templates and launch Manage templates… edit the same library.
- The launch dialog auto-renders the task snapshot into an editable full Prompt. A template
  only prefills Request / Task / Output text (Request first, explicit `Task description`)
  followed by the configured footer; changing the footer updates the editable Complete Prompt
  and the exact text sent is that Prompt.
- `kanban.result.v1` is parsed only from a trailing JSON block of a done run. Missing or
  invalid blocks remain ordinary reports and are not adoptable. Adoption writes only the
  whitelisted target field atomically after checking the launch-time original, records
  history with the run ID/template/time, and conflicts instead of overwriting when the field
  changed since launch. Not adopting leaves the task unchanged.
- Historical phase-based runs and old result blocks remain readable without conversion.
