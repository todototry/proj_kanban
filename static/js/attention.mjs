/** One attention category and its note, independent of execution status. */
export const ATTENTION_ACTIONS = [
  { id: "none", label: "None", hint: "No special action needed." },
  { id: "clarify", label: "Clarify", hint: "Clarify [question] to determine [next step]." },
  { id: "align", label: "Align", hint: "Align with [who] on [scope, approach or responsibility]." },
  { id: "solve", label: "Solve", hint: "Solve [technical or execution problem] to move forward." },
  { id: "follow_up", label: "Follow up", hint: "Follow up with [who] for [needed input]." },
  { id: "at_risk", label: "At Risk", hint: "[risk] may affect [due date or acceptance goal]; respond with [next action]." },
];
// The shared history contains two concepts, including their old field names.
export const ATTENTION_FIELDS = ["attention_action", "attention_note", "stress_type", "block_reason"];
const LEGACY_ACTIONS = { normal: "none", unclear: "clarify", challenge: "solve", "挑战性": "solve", wait: "follow_up", hindrance: "follow_up", "阻碍性": "follow_up", "at-risk": "at_risk" };

export function attentionActionOf(value) {
  return ATTENTION_ACTIONS.some(item => item.id === value) ? value : Object.hasOwn(LEGACY_ACTIONS, value) ? LEGACY_ACTIONS[value] : "at_risk";
}

/** Canonical fields win; aliases are read only for pre-upgrade snapshots. */
export function attentionState(task) {
  const action = Object.hasOwn(task, "attention_action") ? task.attention_action : Object.hasOwn(task, "stress_type") ? task.stress_type : "normal";
  return {
    attention_action: task.delivery_risk === true ? "at_risk" : attentionActionOf(action),
    attention_note: Object.hasOwn(task, "attention_note") ? task.attention_note || "" : task.block_reason || "",
  };
}

export function attentionNotePrompt(action) {
  return ATTENTION_ACTIONS.find(item => item.id === attentionActionOf(action)).hint.split("\n")[0];
}
