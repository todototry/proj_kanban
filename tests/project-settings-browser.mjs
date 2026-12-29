import { createProjectSettings } from "../static/js/project-settings.mjs";

/** Native UI tests use a fake store/request, never the personal server or real Orca. */
export function registerProjectSettingsTests(test, assert, equal) {
  const $ = (id) => document.getElementById(id);
  const dialog = $("project-settings-dialog"), form = $("project-settings-form");
  let project, mutations = [], failure = null, candidates = [];
  const store = {
    project(id) { return project?.id === id ? project : null; },
    async mutate(path, options) {
      mutations.push({ path, options: structuredClone(options) });
      if (failure) throw failure;
      project = { ...project, execution: structuredClone(options.body.execution) };
      return { projects: [project] };
    },
  };
  const settings = createProjectSettings({ store, request: async (path) => {
    if (path === "/api/orca/agents") return { agents: [{ id: "chosen-agent", name: "Chosen Agent", default: true }], error: null };
    return { targets: structuredClone(candidates) };
  } });
  const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
  const initial = () => ({ id: "settings-test", name: "Project settings checks", tasks: [{ id: "keep", title: "Keep original Task", status: "blocked" }], plate: { entries: [{ task_id: "keep", active: true, bandwidth: 1 }] } });
  const repo = (key, name, aliases) => ({ key, name, aliases, path: `/test/${key}`, environment: "local", run_instructions: "Use existing runtime", verification: ["Report actual tests"], productive_branches: [] });
  const field = (key, name) => document.querySelector(`[data-repo-key="${key}"] [data-repo-field="${name}"]`);
  const input = (node, value) => { node.value = value; node.dispatchEvent(new Event("input", { bubbles: true })); };
  async function reset(next = initial()) {
    if (dialog.open) dialog.close();
    await tick();
    project = structuredClone(next); mutations = []; failure = null; candidates = [];
    settings.open(project.id);
    await tick();
  }

  test("Project settings import is draft-only and uses one optional default without editable keys", async () => {
    await reset();
    candidates = [repo("service", "Service", ["CPS"]), repo("benchmark", "Benchmark", ["bench"])];
    $("project-repo-import").click(); await tick();
    equal(mutations.length, 0);
    equal(document.querySelectorAll("[data-repo-key]").length, 2);
    assert($("project-no-default").checked, "Import must not choose a default");
    assert(!form.querySelector('input[name="key"], input[data-repo-field="key"]'), "No internal key editor");
    form.querySelector('input[name="repo_default"][value="service"]').click();
    form.querySelector('input[name="repo_default"][value="benchmark"]').click();
    equal(form.querySelectorAll('input[name="repo_default"]:checked').length, 1);
    input(field("service", "name"), "Renamed Service");
    input(field("service", "aliases"), "CPS, CPS-service");
    input(field("service", "base_branch"), " origin/main ");
    input(field("service", "run_instructions"), "RUN_GUIDANCE");
    input(field("service", "test_instructions"), "TEST_GUIDANCE");
    form.requestSubmit(); await tick();
    equal(mutations.length, 1);
    const saved = mutations[0].options.body;
    equal(saved.expected_execution, null);
    equal(saved.execution.default_target, "benchmark");
    equal(saved.execution.targets[0].key, "service");
    equal(saved.execution.targets[0].aliases, ["CPS", "CPS-service"]);
    equal(saved.execution.targets[0].base_branch, "origin/main");
    equal(saved.execution.targets[0].run_instructions, "RUN_GUIDANCE");
    equal(saved.execution.targets[0].verification, ["TEST_GUIDANCE"]);
    equal(project.tasks, initial().tasks);
    assert(!dialog.open, "Successful save closes settings");
  });

  test("Project settings failed save keeps draft and expected snapshot, then retry saves it", async () => {
    const next = initial(); next.execution = { targets: [repo("service", "Service", ["CPS"])], default_target: "service", agent: null, model: null, effort: null };
    await reset(next);
    const expected = structuredClone(next.execution);
    input(field("service", "name"), "Changed name");
    input(field("service", "base_branch"), "develop");
    assert([...form.elements.agent.options].some((option) => option.value === "chosen-agent"), "Installed agents populate the dropdown");
    form.elements.agent.value = "chosen-agent";
    form.elements.agent.dispatchEvent(new Event("change", { bubbles: true }));
    failure = new Error("Simulated save failure");
    form.requestSubmit(); await tick();
    assert(dialog.open, "Failed save must stay open");
    equal(field("service", "name").value, "Changed name");
    equal(field("service", "base_branch").value, "develop");
    equal(form.elements.agent.value, "chosen-agent");
    equal(mutations[0].options.body.expected_execution, expected);
    assert($("project-settings-error").textContent.includes("Simulated save failure"), "Failure is visible");
    failure = null;
    form.requestSubmit(); await tick();
    equal(mutations.length, 2);
    equal(mutations[1].options.body, mutations[0].options.body);
    assert(!dialog.open, "Retry can finish the save");
  });

  test("Project settings guards dirty close and clearing a default repo preserves Tasks/Today", async () => {
    const next = initial(); next.execution = { targets: [repo("service", "Service", ["CPS"])], default_target: "service" };
    await reset(next);
    input(field("service", "name"), "Unsaved edit");
    assert(!settings.requestClose(), "Dirty close is prevented");
    assert(!$("project-settings-discard").hidden, "Discard must be explicit");
    equal(mutations.length, 0);
    $("project-settings-keep").click();
    document.querySelector('[data-repo-key="service"] button').click();
    assert($("project-no-default").checked, "Removing the default clears it");
    form.requestSubmit(); await tick();
    equal(mutations[0].options.body.execution.targets, []);
    equal(mutations[0].options.body.execution.default_target, null);
    equal(project.tasks, next.tasks);
    equal(project.plate, next.plate);
  });
}
