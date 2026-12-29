export const AGENT_TABS = [
  { id: "launch", label: "Launch agent" },
  { id: "review", label: "Result review" },
  { id: "run", label: "Run detail" },
  { id: "templates", label: "Templates" },
];

/** Keep the four-step Agent flow tabs visually and semantically synchronized. */
export function setActiveAgentTab(dialog, active) {
  if (!dialog) return;
  for (const button of dialog.querySelectorAll("[data-agent-tab]")) {
    const selected = button.dataset.agentTab === active;
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  }
}
