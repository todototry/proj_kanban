/** Scope decisions and task execution are independent; never inspect children here. */
export function scopeSummary(task, now = Date.now()) {
  const shifts = task.scope_shifts || [];
  const pending = task.scope_pending || null;
  const cutoff = now - 7 * 86400000;
  const recent = shifts.filter((shift) => shift.confirmed_at && Date.parse(shift.at) >= cutoff).length;
  const initial = task.scope_initial;
  return {
    visible: Boolean(pending || shifts.length), pending: Boolean(pending), recent,
    label: pending ? "Scope changed · Confirm needed" : "Scope changed",
    comparison: initial == null ? "Initial scope unknown" : initial === (task.checks?.scope || "") ? "Matches initial scope" : "Different from initial scope",
  };
}
