# Project board

A personal workspace for executing tasks and planning key project outcomes.

## Language

**Project**: A workspace containing its own tasks and milestones. Planning relationships never span projects.

**Task**: A piece of work with an execution stage, completion progress and optional schedule.

**Attention category**: A task's current main attention label: None, Clarify, Align, Solve, Follow up or At Risk. The first five describe the needed action; At Risk signals a threat to the due date or acceptance goal. It is independent of execution stage, stress and schedule indicators. Choosing Solve does not mean the problem is solved; choosing At Risk does not make the task Blocked.

**Attention note**: A task's current explanation of its concern, next action, responsible person and optional delivery risk. It remains separate from delivery reflection and stakeholder-specific communication notes.

**Task definition**: A task's problem, desired value and work agreement, retained across execution stages. Clarifying or revising the definition does not itself change the task's stage.

**Defining**: The stage for clarifying the problem, scope, deliverable, acceptance criteria and responsibility before execution starts.

**In progress**: The stage in which the agreed work is being executed.

**Delivering**: The task owner's execution work is complete and ready for delivery. It counts as done for workload statistics and timelines, with 100% execution progress; acceptance by collaborating roles may still be pending. Verify, Fit and Next support delivery reflection and acceptance follow-up.

**Archived**: A task closed after acceptance, retained for history rather than daily execution.

**Subtask**: A task contained by one parent task. Ownership does not bind their stages: each task has independent execution progress and delivery. Its milestone associations are independent; its schedule contributes to its parent's date range. Delivering or reopening a subtask does not change its parent or siblings.

**Parent-directed status synchronization**: An explicit, one-time choice to move a parent and its direct subtasks to the same execution stage. Only the parent's required stage answers apply; subtask answers remain independent. A subtask may later move independently without losing ownership, and follow again on a subsequent parent-directed synchronization.

**Subtask completion summary**: The number of a parent's direct subtasks in Delivering or Archived, out of all its direct subtasks. All subtasks being delivered invites overall parent review, but does not complete the parent automatically. A percentage of 100 alone does not count as delivery.

**Milestone**: A key outcome with a target date and explicit achievement criteria. It is not a task or an execution stage.

**Milestone association**: A reference identifying a task that supports a milestone. A task may support multiple milestones; an association is not a dependency or a copy of the task.

**Schedule**: A task's existing Start date and Due date, viewed on a timeline. It is not a separate set of task dates.

**Parent schedule**: The date range spanning its subtasks' earliest known Start date and latest known Due date. Undated subtasks do not invent dates; an existing manual parent schedule remains until the child dates are explicitly cleared.

**Undated task**: A task without a complete Start date/Due date range. A timeline placeholder does not imply those dates have been set.

**Hidden milestone**: A milestone omitted from the current planning display without removing its outcome, history or task associations. Visibility is independent of completion.

**Today**: A collection of task references with daily effort allocations, independent of milestone planning.

**Agent phase**: The authorized kind of work for a round: Investigate (read-only discovery), Enrich (read-only task-definition proposals), or Implement (agreed implementation). A phase is not a task stage, and a default phase recommendation does not authorize a launch.

**Agent round**: One explicitly approved goal and conversation, with its own execution outcome and result. Several rounds may work on one task; ending a round does not complete or advance the task.

**Prepared Agent plan**: A frozen statement of one round's target, instructions and authorization, awaiting explicit approval. Preparing a plan is not starting the Agent or changing a task's stage.

**Result review**: A human decision about an Agent's final claims, confirmed facts, rejected options and remaining questions. Review is distinct from accepting the task's delivery.

**Field adoption**: An explicit human choice to write selected proposed values into that task's existing fields. Review can occur without adoption; adoption does not change stage, Today, progress or agreement confirmation by itself.

**Round continuation**: A new round with its own goal and approval, inheriting a selected, confirmed summary of prior work rather than the whole conversation. It is not an automatic phase or task-stage transition.
