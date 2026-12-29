"""Server-side Orca dispatch: frozen plans, repository-local worktrees, and run history.

The board creates worktrees through Git (repo-local `.worktrees/`), registers them with
Orca, then launches an agent with the exact approved prompt. Plans and runs stay in the
ignored `.kanban-dispatch/` directory next to the board data; task data is never written.
"""

from __future__ import annotations

import copy
from contextlib import contextmanager
from datetime import date, datetime, timezone
import fcntl
import fnmatch
import hashlib
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import uuid

import agent_workflow
import agent_results


ALIASES = {"todo": "defining", "doing": "in_progress", "done": "delivering"}
STATUSES = {"backlog", "defining", "in_progress", "blocked", "delivering", "archived"}
COMPLETE = {"delivering", "archived"}
ACTIVE_RUNS = {"reserved", "worktree_created", "launched", "unknown"}
MODES = set(agent_workflow.PHASES)
AGREEMENT = ("class", "who", "scope", "deliverable", "criteria")
NAME_LIMIT = 48
NAME_PATTERN = r"[a-z0-9]+(?:[-/][a-z0-9]+)*"
SAFE_NAME_PATTERN = r"[a-z0-9]+(?:-[a-z0-9]+)*"
WORKTREE_PATH_PATTERN = rf"{SAFE_NAME_PATTERN}(?:/{SAFE_NAME_PATTERN})*"
PLAN_ID_PATTERN = rf"plan-(?:{SAFE_NAME_PATTERN}-)?(?:[0-9a-f]{{8}}|[0-9a-f]{{16}})"


class Refusal(Exception):
    pass


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Refusal(f"Cannot read JSON at {path}: {exc}") from exc


def atomic_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd, temporary = tempfile.mkstemp(prefix=".write-", dir=path.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(value, stream, indent=2, ensure_ascii=False)
            stream.write("\n")
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


@contextmanager
def locked(directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    fd = os.open(directory / "ledger.lock", os.O_RDWR | os.O_CREAT, 0o600)
    with os.fdopen(fd, "a") as stream:
        fcntl.flock(stream, fcntl.LOCK_EX)
        yield


def load_local_config(directory):
    path = Path(directory) / "config.json"
    if not path.exists():
        return {"version": 1, "projects": {}}
    config = read_json(path)
    if not isinstance(config, dict) or config.get("version") != 1 or not isinstance(config.get("projects"), dict):
        raise Refusal("Expected local config version 1 with a projects object")
    return config


def normalize_state(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("projects"), list):
        raise Refusal("Expected board projects array")
    state = copy.deepcopy(raw)
    seen_projects, seen_tasks = set(), set()
    for project in state["projects"]:
        if not isinstance(project, dict) or not isinstance(project.get("id"), str) or project["id"] in seen_projects:
            raise Refusal("Invalid or duplicate project ID")
        seen_projects.add(project["id"])
        if not isinstance(project.get("tasks", []), list):
            raise Refusal("Expected project tasks array")
        for task in project.get("tasks", []):
            if not isinstance(task, dict) or not isinstance(task.get("id"), str) or task["id"] in seen_tasks:
                raise Refusal("Invalid or duplicate task ID")
            seen_tasks.add(task["id"])
            task["status"] = ALIASES.get(task.get("status"), task.get("status", "backlog"))
            if task["status"] not in STATUSES:
                raise Refusal(f"Unknown status on task {task['id']}")
            if not isinstance(task.get("checks", {}), dict):
                raise Refusal(f"Invalid checks on task {task['id']}")
            task.setdefault("checks", {})
            action = task.get("attention_action") if "attention_action" in task else task.get("stress_type", "normal")
            if action not in {"none", "clarify", "align", "solve", "follow_up", "at_risk"}:
                action = "at_risk"
            if task.get("delivery_risk") is True:
                action = "at_risk"
            task["attention_action"] = action
            task["attention_note"] = (task.get("attention_note") or "") if "attention_note" in task else (task.get("block_reason") or "")
    return state


def find_task(state, task_id):
    for project in state.get("projects", []):
        for task in project.get("tasks", []):
            if task.get("id") == task_id:
                return project, task
    raise Refusal("Task no longer exists on the board")


def today_entries(project):
    plate = project.get("plate") or {}
    if plate.get("closed"):
        return {}
    tasks = {task["id"]: task for task in project.get("tasks", [])}
    selected = {}
    for entry in plate.get("entries", []):
        task = tasks.get(entry.get("task_id"))
        if not entry.get("active") or not task or task["status"] == "archived" or task["id"] in selected:
            continue
        if task.get("parent_id") in selected or any(tasks[key].get("parent_id") == task["id"] for key in selected):
            continue
        selected[task["id"]] = entry
    return selected


def effective_config(state, local_config):
    """Saved Project settings replace legacy bindings, including an explicitly empty list."""
    config = copy.deepcopy(local_config or {"version": 1, "projects": {}})
    config.setdefault("projects", {})
    for project in state.get("projects", []):
        if "execution" not in project:
            continue
        execution = project["execution"]
        if not isinstance(execution, dict) or not isinstance(execution.get("targets"), list):
            raise Refusal(f"Invalid saved execution configuration on project {project['id']}; no legacy fallback")
        binding = copy.deepcopy(execution)
        for target in binding["targets"]:
            if not isinstance(target, dict) or not target.get("key") or not target.get("path"):
                raise Refusal("Invalid saved repository association; review Project settings")
            target["confirmed"] = True
        binding["task_overrides"] = {}
        binding["binding_source"] = "project"
        config["projects"][project["id"]] = binding
    return config


def repo_tokens(target):
    return [str(value) for value in [target.get("key"), target.get("name"), *target.get("aliases", [])] if value]


def task_repo_matches(targets, task):
    text = "\n".join(str(task.get(key) or "") for key in ("title", "description"))
    matches = []
    for target in targets:
        tokens = [value for value in [target.get("name"), *target.get("aliases", [])] if value]
        if any(re.search(r"(?<!\w)" + re.escape(token) + r"(?!\w)", text, re.IGNORECASE) for token in tokens):
            matches.append(target)
    return matches


def select_target(config, project_id, task_id, key=None, task=None):
    binding = config.get("projects", {}).get(project_id, {})
    override = binding.get("task_overrides", {}).get(task_id, {})
    targets = binding.get("targets", [])
    wanted = key or override.get("repo")
    selection = "explicit"
    if wanted:
        matches = [target for target in targets if str(wanted).casefold() in [token.casefold() for token in repo_tokens(target)]]
    else:
        matches = task_repo_matches(targets, task) if task else []
        selection = "task_alias"
        if len(matches) > 1:
            raise Refusal("Task mentions multiple repository names/aliases; select an explicit repo")
        if not matches:
            wanted = binding.get("default_target")
            matches = [target for target in targets if target.get("key") == wanted] if wanted else targets
            selection = "default" if wanted else "single_target"
    if len(matches) != 1:
        raise Refusal("No unique repo target; confirm a mapping or select an explicit repo key")
    target = copy.deepcopy(matches[0])
    if target.get("confirmed") is not True:
        raise Refusal("Repo target is an unconfirmed candidate")
    if target.get("environment", "local") != "local":
        raise Refusal("Local Orca targets only; remote targets are not supported")
    path = Path(target.get("path", "")).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise Refusal("Repo path must be an existing absolute directory")
    target["path"] = str(path.resolve())
    target["environment"] = "local"
    target["selection"] = selection
    return target, binding, override


def readiness(task, mode):
    if mode not in MODES:
        return ["Unknown launch phase"]
    if task["status"] in COMPLETE:
        return ["Execution is complete; review delivery rather than dispatch implementation"]
    if mode in {"investigate", "enrich"}:
        return []
    errors = []
    if task["status"] == "blocked":
        errors.append("Blocked: clarify the external dependency or prepare a read-only investigation")
    if task["status"] == "backlog":
        errors.append("Backlog: clarify decided work before implementation")
    checks = task.get("checks", {})
    missing = [key for key in AGREEMENT if not isinstance(checks.get(key), str) or not checks[key].strip()]
    if missing:
        errors.append("Missing work agreement: " + ", ".join(missing))
    if checks.get("class") != "decided":
        errors.append("Work is not marked as decided")
    return errors


def task_context(state, project_id, task_id):
    project = next((p for p in state.get("projects", []) if p.get("id") == project_id), None)
    if not project:
        raise Refusal("Project no longer exists")
    task = next((t for t in project.get("tasks", []) if t.get("id") == task_id), None)
    if not task:
        raise Refusal("Task no longer exists in the selected project")
    fields = ("id", "title", "description", "alias", "status", "priority", "parent_id", "checks", "attention_action",
              "attention_note", "deadline", "started_at", "estimate_hours", "ticket_url", "progress")
    snapshot = {key: task.get(key) for key in fields}
    relatives = [t for t in project.get("tasks", []) if t.get("id") == task.get("parent_id") or t.get("parent_id") == task_id]
    family = [{key: t.get(key) for key in ("id", "title", "status", "parent_id", "checks")} for t in relatives]
    return {"project_id": project_id, "project": project.get("name", project_id), "task": snapshot,
            "family": family, "today": today_entries(project).get(task_id)}


def resolve_orca():
    if os.environ.get("ORCA_CLI_COMMAND"):
        return os.environ["ORCA_CLI_COMMAND"]
    if os.environ.get("ORCA_DEV_REPO_ROOT"):
        return "orca-dev"
    if sys.platform.startswith("linux"):
        return "orca-ide"
    found = shutil.which("orca")
    if found:
        return found
    for candidate in (
        Path("/Applications/Orca.app/Contents/Resources/bin/orca"),
        Path.home() / "Applications" / "Orca.app" / "Contents" / "Resources" / "bin" / "orca",
    ):
        if candidate.is_file() and os.access(candidate, os.X_OK):
            return str(candidate)
    return "orca"


class Runner:
    def __init__(self):
        self.orca_command = resolve_orca()

    def git(self, path, *arguments):
        env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        try:
            process = subprocess.run(["git", "-C", str(path), *arguments], capture_output=True, text=True, timeout=15, env=env)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise Refusal(f"Git preflight failed: {exc}") from exc
        return process.returncode, process.stdout.strip(), process.stderr.strip()

    def orca(self, *arguments):
        try:
            process = subprocess.run([self.orca_command, *arguments, "--environment", "local", "--json"],
                                     capture_output=True, text=True, timeout=90)
        except (OSError, subprocess.TimeoutExpired) as exc:
            raise Refusal(f"Selected Orca executable {self.orca_command}: {exc}; do not retry blindly") from exc
        try:
            reply = json.loads(process.stdout)
        except ValueError as exc:
            raise Refusal(f"Selected Orca executable {self.orca_command} returned no JSON (exit {process.returncode}); inspect before retry") from exc
        if not isinstance(reply, dict):
            raise Refusal("Invalid Orca receipt")
        return reply


def result_of(reply):
    if reply.get("ok") is not True or not isinstance(reply.get("result"), dict):
        raise Refusal("Orca refused or could not confirm the operation; inspect the stored receipt")
    return reply["result"]


def repositories(runner):
    result = result_of(runner.orca("repo", "list"))
    if result.get("truncated"):
        raise Refusal("Orca repo list is truncated; resolve the target manually")
    return [{"id": r["id"], "path": r.get("path"), "name": r.get("displayName"), "kind": r.get("kind")}
            for r in result.get("repos", []) if r.get("kind") == "git"]


def installed_agents(runner):
    result = result_of(runner.orca("agent", "installed"))
    return [{"id": agent.get("id"), "name": agent.get("name") or agent.get("id"), "default": bool(agent.get("default"))}
            for agent in result.get("agents", []) if isinstance(agent, dict) and agent.get("id")]


def require_git_root(path, runner):
    code, root, _ = runner.git(path, "rev-parse", "--show-toplevel")
    if code or Path(root).resolve() != Path(path).resolve():
        raise Refusal("Target must be the exact Git repository root")


def agent_choice(binding, runner, agents=None):
    agents = installed_agents(runner) if agents is None else agents
    wanted = binding.get("agent")
    matches = [a for a in agents if a.get("id") == wanted] if wanted else [a for a in agents if a.get("default")]
    if len(matches) != 1:
        raise Refusal("Select one installed Agent or configure an unambiguous Orca default")
    if binding.get("effort") and not binding.get("model"):
        raise Refusal("Agent effort requires an explicit model")
    return {"id": matches[0]["id"], "model": binding.get("model"), "effort": binding.get("effort")}


def investigation_scope(mode, read_sources=None, brief=""):
    if mode != "investigate":
        if read_sources or brief:
            raise Refusal("Read sources and investigation brief require investigate mode")
        return None
    read_sources = [] if read_sources is None else read_sources
    if not isinstance(read_sources, list) or len(read_sources) > 20:
        raise Refusal("Read sources must be a list of at most 20 explicit local paths")
    if not isinstance(brief, str) or len(brief.encode("utf-8")) > 16_384 or "\0" in brief:
        raise Refusal("Investigation brief must be UTF-8 text of at most 16 KiB")
    sources = []
    for value in read_sources:
        if not isinstance(value, str) or not value or any(ord(char) < 32 for char in value):
            raise Refusal("Invalid read source path")
        path = Path(value)
        if not path.is_absolute() or ".." in path.parts:
            raise Refusal("Read source must be an explicit absolute local path")
        if path == Path(path.anchor) or path == Path.home() or any(
                part in {".git", ".ssh", ".aws"} or part.startswith(".env") for part in path.parts):
            raise Refusal("Read source must be scoped and cannot target credential or Git-internal directories")
        try:
            if path.resolve(strict=True) != path or not (path.is_dir() or path.is_file()):
                raise Refusal("Read source must exist and must not be redirected by symlinks")
        except (OSError, RuntimeError) as exc:
            raise Refusal(f"Cannot validate read source: {value}") from exc
        if value not in sources:
            sources.append(value)
    return {"read_sources": sources, "brief": brief}


def workflow_or_refusal():
    try:
        return agent_workflow.load_workflow()
    except ValueError as exc:
        raise Refusal(str(exc)) from exc


def workflow_digest_or_refusal(workflow=None):
    try:
        return agent_workflow.workflow_digest(workflow)
    except ValueError as exc:
        raise Refusal(str(exc)) from exc


def build_prompt(context, target, mode, investigation=None, extra_instructions="", workflow=None):
    try:
        return agent_workflow.build_prompt(context, target, mode, investigation, extra_instructions, workflow)
    except ValueError as exc:
        raise Refusal(str(exc)) from exc


def recommended_phase(task, workflow):
    readiness_by_phase = {phase: readiness(task, phase) for phase in agent_workflow.PHASES}
    mapped = workflow.get("status_defaults", {}).get(task.get("status"))
    order = []
    for phase in (mapped, "investigate", "enrich", "implement"):
        if phase and phase not in order:
            order.append(phase)
    return next((phase for phase in order if not readiness_by_phase[phase]), None), readiness_by_phase, mapped


def plan_name(title, name=None):
    if name is not None:
        if not isinstance(name, str) or len(name) > NAME_LIMIT or not re.fullmatch(NAME_PATTERN, name):
            raise Refusal("Name must be 1..48 lowercase ASCII letters/digits separated by single hyphens or slashes")
        return name
    slug = re.sub(r"[^a-z0-9]+", "-", (title or "").lower()).strip("-")
    if len(slug) > NAME_LIMIT:
        prefix = slug[:NAME_LIMIT]
        slug = prefix.rsplit("-", 1)[0] if "-" in prefix and slug[NAME_LIMIT] != "-" else prefix.rstrip("-")
    if not slug:
        raise Refusal("Task title has no ASCII name; provide a meaningful English name")
    return slug


def valid_plan_id(value):
    return isinstance(value, str) and len(value) <= NAME_LIMIT + len("plan--") + 16 and re.fullmatch(PLAN_ID_PATTERN, value) is not None


def worktree_location(target, name):
    root = Path(target["path"]).resolve()
    parent = root / ".worktrees"
    if not re.fullmatch(WORKTREE_PATH_PATTERN, name):
        raise Refusal("Invalid worktree name")
    path = parent / name
    if parent.resolve() != parent or path.resolve() != path:
        raise Refusal("Worktree destination must not be redirected by symlinks")
    return str(path)


def worktree_destination(target, name, runner):
    path = worktree_location(target, name)
    if os.path.lexists(path):
        raise Refusal("Worktree destination already exists; do not overwrite or retry blindly")
    return path


def task_token(task_id):
    token = re.sub(r"[^a-z0-9]+", "-", str(task_id).lower()).strip("-")
    return token[:24].rstrip("-") or "task"


def task_branch(description, task_id):
    clean = re.sub(r"[^a-z0-9]+", "-", str(description or "").lower()).strip("-")
    token = task_token(task_id)
    branch = f"task/{clean}-{token}" if clean and clean != "task" else f"task/{token}"
    if len(branch) > 120:
        raise Refusal("Generated branch name is longer than 120 characters; shorten the description")
    return branch


def branch_exists(target, branch, runner):
    code, _, _ = runner.git(target["path"], "show-ref", "--verify", "--quiet", "refs/heads/" + branch)
    return code == 0


def valid_existing_worktree(target, path, branch, runner):
    path_obj = Path(path)
    if path_obj.is_symlink() or not path_obj.is_dir() or path_obj.resolve() != path_obj:
        return False
    code, root, _ = runner.git(path, "rev-parse", "--show-toplevel")
    if code or Path(root).resolve() != path_obj:
        return False
    code, current, _ = runner.git(path, "symbolic-ref", "--short", "HEAD")
    if code or current.strip() != branch:
        return False
    code, common, _ = runner.git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")
    repo_code, repo_common, _ = runner.git(target["path"], "rev-parse", "--path-format=absolute", "--git-common-dir")
    if code or repo_code or not common or not repo_common:
        return False
    return Path(common).resolve() == Path(repo_common).resolve()


def safe_worktree_path(target, path):
    root = Path(target["path"]).resolve()
    base = root / ".worktrees"
    candidate = Path(path)
    if not candidate.is_absolute() or candidate.resolve() != candidate:
        raise Refusal("Stored worktree path must be an exact absolute path without symlink redirection")
    try:
        candidate.relative_to(base)
    except ValueError as exc:
        raise Refusal("Stored worktree path must stay inside the repository .worktrees directory") from exc
    if candidate == base or ".." in candidate.parts:
        raise Refusal("Invalid stored worktree path")
    return str(candidate)


TASK_ALIAS_PATTERN = r"task/[a-z0-9]+(?:-[a-z0-9]+)*"


def task_alias_branch(task):
    alias = task.get("alias") if isinstance(task, dict) else None
    if isinstance(alias, str):
        alias = alias.strip()
        if re.fullmatch(TASK_ALIAS_PATTERN, alias) and len(alias) <= 64:
            return alias
    return None


def previous_task_worktree(directory, project_id, task_id):
    try:
        ledger = load_ledger(directory)
    except Refusal:
        return None
    for run in reversed(ledger.get("runs", [])):
        if run.get("project_id") == project_id and run.get("task_id") == task_id:
            path, branch = run.get("worktree_path"), run.get("branch")
            if isinstance(path, str) and path and isinstance(branch, str) and branch:
                return branch, path
    return None


def task_worktree_plan(directory, target, project_id, task_id, description, runner, alias=None):
    previous = previous_task_worktree(directory, project_id, task_id)
    if previous:
        branch, worktree_path = previous
        worktree_path = safe_worktree_path(target, worktree_path)
        root = Path(target["path"]).resolve()
        worktree_name = Path(worktree_path).relative_to(root / ".worktrees").as_posix()
        if not re.fullmatch(WORKTREE_PATH_PATTERN, worktree_name):
            raise Refusal("Existing task worktree name is not safe to reuse")
    else:
        alias_branch = alias if isinstance(alias, str) and re.fullmatch(TASK_ALIAS_PATTERN, alias.strip()) and len(alias.strip()) <= 64 else None
        if alias_branch:
            alias_branch = alias_branch.strip()

            def alias_taken(candidate):
                if branch_exists(target, candidate, runner) or os.path.lexists(worktree_location(target, candidate)):
                    return True
                plans = Path(directory) / "plans"
                if plans.is_dir():
                    for file in plans.glob("*.json"):
                        try:
                            other = read_json(file).get("plan", {})
                        except Refusal:
                            continue
                        if (isinstance(other, dict) and other.get("branch") == candidate
                                and (other.get("project_id") != project_id or other.get("task_id") != task_id)):
                            return True
                try:
                    ledger = load_ledger(directory)
                except Refusal:
                    ledger = {"runs": []}
                return any(run.get("branch") == candidate and (run.get("project_id") != project_id or run.get("task_id") != task_id)
                           for run in ledger.get("runs", []))

            branch = alias_branch
            if alias_taken(branch):
                branch = f"{alias_branch}-{task_token(task_id)}"
                suffix = 2
                while alias_taken(branch):
                    branch = f"{alias_branch}-{task_token(task_id)}-{suffix}"
                    suffix += 1
            worktree_name = branch
            worktree_path = worktree_location(target, branch)
        else:
            branch = task_branch(description, task_id)
            worktree_name = branch
            worktree_path = worktree_location(target, branch)
    path_exists = os.path.lexists(worktree_path)
    has_branch = branch_exists(target, branch, runner)
    if path_exists:
        if not valid_existing_worktree(target, worktree_path, branch, runner):
            raise Refusal(f"Existing worktree path {worktree_path} does not match branch {branch}; resolve it before launching")
        state = "reuse"
    elif has_branch:
        state = "recreate"
    else:
        state = "create"
    if state == "create":
        worktree_path = worktree_destination(target, worktree_name, runner)
        base_ref, base_commit = default_base(target, runner)
    else:
        code, commit, _ = runner.git(target["path"], "rev-parse", "--verify", f"refs/heads/{branch}^{{commit}}")
        if code or not re.fullmatch(r"[0-9a-f]{40,64}", commit):
            raise Refusal("Cannot resolve the existing task branch commit; resolve it before launching")
        base_ref, base_commit = "refs/heads/" + branch, commit
    return branch, worktree_name, worktree_path, state, base_ref, base_commit


def worktree_ignore_warning(target, path, runner):
    """Remind, rather than block, when the target repository does not ignore .worktrees/."""
    code, _, _ = runner.git(target["path"], "check-ignore", "--quiet", "--", str(path))
    if code == 0:
        return None
    root = Path(target["path"]).resolve()
    return (f"Warning: .worktrees/ is not ignored in {root / '.gitignore'}; the new worktree may appear in git status. "
            f"Add '.worktrees/' to keep the repository clean.")


def default_base(target, runner):
    """Resolve the target project's configured base branch locally, or fall back to the default base.

    Returns a full local ref plus the commit pinned at preparation time. The configured branch is
    never fetched; an unavailable configured branch fails instead of falling back silently.
    """
    configured = target.get("base_branch")
    if isinstance(configured, str) and configured.strip():
        configured = configured.strip()
        if configured.startswith("refs/"):
            candidates = [configured]
        else:
            candidates = ["refs/heads/" + configured, "refs/remotes/" + configured]
        matches = []
        for ref in candidates:
            code, commit, _ = runner.git(target["path"], "rev-parse", "--verify", ref + "^{commit}")
            if code == 0 and re.fullmatch(r"[0-9a-f]{40,64}", commit):
                matches.append((ref, commit))
        if not matches:
            raise Refusal(f"Configured base branch {configured} is not available locally; no fallback or automatic fetch")
        if len(matches) > 1:
            raise Refusal(f"Configured base branch {configured} matches both a local and remote ref; use a full ref such as refs/heads/{configured} or refs/remotes/{configured}")
        return matches[0]
    for ref in ("refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"):
        code, commit, _ = runner.git(target["path"], "rev-parse", "--verify", ref + "^{commit}")
        if code == 0 and re.fullmatch(r"[0-9a-f]{40,64}", commit):
            return ref, commit
    raise Refusal("Cannot resolve a local default base (origin/HEAD, main or master); do not infer a feature base")


def effective_preferences(binding, request):
    """Explicit request fields win over saved project preferences, except blank values."""
    agent = request.get("agent") if request.get("agent") not in (None, "") else binding.get("agent")
    model = request.get("model") if request.get("model") not in (None, "") else binding.get("model")
    effort = request.get("effort") if request.get("effort") not in (None, "") else binding.get("effort")
    return {"agent": agent or None, "model": model or None, "effort": effort or None}


def options_for_task(state, local_config, directory, task_id, runner):
    project, task = find_task(state, task_id)
    config = effective_config(state, local_config)
    binding = config.get("projects", {}).get(project["id"], {})
    targets = []
    for target in binding.get("targets", []):
        targets.append({key: target.get(key) for key in ("key", "name", "aliases", "path", "environment", "base_branch")}
                       | {"default": target.get("key") == binding.get("default_target"),
                          "configured": binding.get("binding_source") == "project"})
    target_error, selected_target, target_selection, selected_path = None, None, None, None
    try:
        selected, _, _ = select_target(config, project["id"], task_id, task=task)
        selected_target = selected["key"]
        target_selection = selected.get("selection")
        selected_path = selected["path"]
    except Refusal as exc:
        target_error = str(exc)
    warnings = []
    if selected_path:
        warning = worktree_ignore_warning({"path": selected_path}, Path(selected_path) / ".worktrees" / "kanban-check", runner)
        if warning:
            warnings.append(warning)
    suggested_name = ""
    alias = task_alias_branch(task)
    if alias:
        suggested_name = alias
    else:
        try:
            suggested_name = plan_name(task.get("title", ""))
        except Refusal:
            suggested_name = "task"
    workflow = workflow_or_refusal()
    recommended_mode, readiness_by_phase, mapped_phase = recommended_phase(task, workflow)
    phases = [
        {"id": phase_id, "label": workflow["phases"][phase_id]["label"],
         "purpose": workflow["phases"][phase_id]["purpose"],
         "action": agent_workflow.PHASE_ACTIONS[phase_id]}
        for phase_id in agent_workflow.PHASES
    ]
    agents, orca_error = [], None
    try:
        agents = installed_agents(runner)
    except Refusal as exc:
        orca_error = str(exc)
    default_agent = None
    if agents:
        wanted = binding.get("agent")
        matches = [a for a in agents if a["id"] == wanted] if wanted else [a for a in agents if a.get("default")]
        if len(matches) == 1:
            default_agent = matches[0]["id"]
    active_runs = []
    try:
        ledger = load_ledger(directory)
        active_runs = [public_run(run) for run in ledger.get("runs", [])
                       if run.get("task_id") == task_id
                       and (run.get("state") in {"reserved", "worktree_created", "unknown"}
                            or (run.get("state") == "launched" and run.get("final_state") == "working"))]
    except Refusal:
        pass
    return {
        "task": {"id": task["id"], "title": task.get("title", ""), "status": task.get("status"),
                 "project_id": project["id"], "project_name": project.get("name", project["id"])},
        "in_today": task_id in today_entries(project),
        "readiness": readiness_by_phase,
        "recommended_phase": recommended_mode,
        "recommended_mode": recommended_mode,
        "mapped_phase": mapped_phase,
        "phases": phases,
        "status_defaults": dict(workflow["status_defaults"]),
        "targets": targets,
        "selected_target": selected_target,
        "target_selection": target_selection,
        "target_error": target_error,
        "has_saved_execution": "execution" in project,
        "agents": agents,
        "default_agent": default_agent,
        "preferences": {"agent": binding.get("agent"), "model": binding.get("model"), "effort": binding.get("effort")},
        "suggested_name": suggested_name,
        "orca_error": orca_error,
        "warnings": warnings,
        "active_runs": active_runs,
        "focus_fields": agent_results.focus_fields(task),
        "field_guidance": dict(agent_results.FIELD_GUIDANCE),
    }


def prepare_plan(state, local_config, directory, task_id, request, runner):
    project, task = find_task(state, task_id)
    if task_id not in today_entries(project):
        raise Refusal("Move this task to Today Focus before launching an agent")
    config = effective_config(state, local_config)
    context = task_context(state, project["id"], task_id)
    add_continuation(context, task, request.get("source_run_id"), request.get("round_goal", ""))
    workflow = workflow_or_refusal()
    name = plan_name(context["task"]["title"], request.get("name"))
    target, binding, _override = select_target(config, project["id"], task_id, request.get("repo"), task=context["task"])
    default_phase, readiness_by_phase, _mapped = recommended_phase(context["task"], workflow)
    mode = request.get("mode") or default_phase
    if mode not in MODES:
        if context["task"]["status"] in COMPLETE:
            raise Refusal("Execution is complete; review delivery rather than dispatch implementation")
        raise Refusal("No launch phase is available for this task")
    issues = readiness_by_phase.get(mode) if mode in readiness_by_phase else None
    if issues is None:
        issues = readiness(context["task"], mode)
    if issues:
        raise Refusal("; ".join(issues))
    investigation = investigation_scope(mode, request.get("read_sources") or [], request.get("investigation_brief") or "")
    try:
        additional_instructions = agent_workflow.validate_extra_instructions(request.get("additional_instructions") or "")
    except ValueError as exc:
        raise Refusal(str(exc)) from exc
    require_git_root(target["path"], runner)
    matches = [r for r in repositories(runner) if Path(r.get("path") or "").resolve() == Path(target["path"])]
    if len(matches) != 1:
        raise Refusal("Target is not uniquely registered as a local Orca Git repo")
    target["orca_repo_id"] = matches[0]["id"]
    agents = installed_agents(runner)
    preferences = effective_preferences(binding, request)
    if preferences["agent"]:
        matches_agent = [a for a in agents if a["id"] == preferences["agent"]]
        if len(matches_agent) != 1:
            raise Refusal("Selected Agent is not installed on this Orca host")
        if preferences["effort"] and not preferences["model"]:
            raise Refusal("Agent effort requires an explicit model")
        agent = {"id": matches_agent[0]["id"], "model": preferences["model"], "effort": preferences["effort"]}
    else:
        agent = agent_choice({"agent": None, "model": preferences["model"], "effort": preferences["effort"]}, runner, agents=agents)
    suffix = uuid.uuid4().hex[:8]
    safe_name = name.replace("/", "-")
    plan_id = f"plan-{safe_name}-{suffix}"
    branch, worktree_name, worktree_path, worktree_state, base_ref, base_commit = task_worktree_plan(
        directory, target, project["id"], task_id, name, runner, alias=task_alias_branch(task))
    warnings = []
    ignore_warning = worktree_ignore_warning(target, worktree_path, runner)
    if ignore_warning:
        warnings.append(ignore_warning)
    if worktree_state == "reuse":
        warnings.append(f"Reusing the existing worktree {worktree_path} on {branch}; files and changes are shared with previous runs.")
    elif worktree_state == "recreate":
        warnings.append(f"Recreating the missing worktree {worktree_path} from existing branch {branch}.")
    plan = {"version": 1, "id": plan_id, "name": name, "title": context["task"]["title"],
            "created_at": timestamp(), "project_id": project["id"], "task_id": task_id,
            "context": context, "context_hash": digest(context), "config_hash": digest(config),
            "workflow_hash": workflow_digest_or_refusal(workflow),
            "source": "board", "target": target, "mode": mode, "phase": mode, "agent": agent,
            "branch": branch, "worktree_name": worktree_name, "worktree_state": worktree_state,
            "worktree_path": worktree_path, "worktree_backend": "git",
            "base_ref": base_ref, "base_commit": base_commit, "language": "zh-CN"}
    if warnings:
        plan["warnings"] = warnings
    if additional_instructions:
        plan["additional_instructions"] = additional_instructions
    if investigation is not None:
        plan["investigation"] = investigation
    custom = request.get("prompt_body")
    if custom is not None and mode != "investigate":
        raise Refusal("Custom prompt body is supported for Investigate only")
    try:
        if mode == "investigate":
            plan["focus_fields"] = agent_results.focus_fields(task, request.get("focus_fields"))
        elif request.get("focus_fields") is not None:
            raise ValueError("Focus fields are supported for Investigate only")
        plan.update(agent_workflow.prompt_parts(context, target, mode, investigation,
                                               additional_instructions, plan_id, custom, workflow, plan.get("focus_fields")))
    except ValueError as exc:
        raise Refusal(str(exc)) from exc
    plan["dispatch_core"] = 2
    plan["board_source"] = request.get("board_source", "api")
    plan["prompt_hash"] = digest(plan["prompt"])
    plan["input_hash"] = digest(request)
    if len(plan["prompt"].encode("utf-8")) > 100_000:
        raise Refusal("Prompt exceeds 100 KB")
    envelope = {"hash": digest(plan), "plan": plan}
    atomic_json(Path(directory) / "plans" / (plan_id + ".json"), envelope)
    return plan


def load_ledger(directory):
    path = Path(directory) / "ledger.json"
    ledger = read_json(path) if path.exists() else {"version": 1, "runs": []}
    if not isinstance(ledger, dict) or ledger.get("version") != 1 or not isinstance(ledger.get("runs"), list):
        raise Refusal("Invalid ledger; do not replace it")
    return ledger


def private_receipt(value):
    if isinstance(value, dict):
        return {key: private_receipt(item) for key, item in value.items()
                if not any(word in key.lower() for word in ("remoteurl", "password", "token", "secret", "apikey"))}
    if isinstance(value, list):
        return [private_receipt(item) for item in value]
    return value


def safe_feature(path, branch_prefix, target, runner):
    code, branch, _ = runner.git(path, "symbolic-ref", "--short", "HEAD")
    patterns = ["main", "master", "release", "release/*", *target.get("productive_branches", [])]
    if code or not branch.startswith(branch_prefix) or any(fnmatch.fnmatchcase(branch, pattern) for pattern in patterns):
        raise Refusal("Created checkout is not the requested non-productive feature branch")
    code, upstream, error = runner.git(path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
    if code == 0:
        for key in ("remote", "merge"):
            unset_code, _, _ = runner.git(path, "config", "--unset-all", f"branch.{branch}.{key}")
            if unset_code not in {0, 5}:
                raise Refusal("Could not remove the new branch's upstream configuration")
        code, upstream, error = runner.git(path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
    if code == 0 or "no upstream configured" not in error:
        raise Refusal("Cannot prove the new feature branch has no upstream; Agent not launched")
    return branch


def dispatch_plan(plan_id, state, local_config, directory, runner):
    if not valid_plan_id(plan_id):
        raise Refusal("Invalid plan ID")
    envelope = read_json(Path(directory) / "plans" / (plan_id + ".json"))
    plan = envelope.get("plan") if isinstance(envelope, dict) else None
    if not isinstance(plan, dict) or envelope.get("hash") != digest(plan) or plan.get("id") != plan_id:
        raise Refusal("Prepared plan was modified; prepare again")
    config = effective_config(state, local_config)
    current_context = task_context(state, plan["project_id"], plan["task_id"])
    if plan.get("context", {}).get("continuation"):
        _, current_task = find_task(state, plan["task_id"])
        previous = plan["context"]["continuation"]
        add_continuation(current_context, current_task, previous["run_id"], previous["round_goal"])
    if plan.get("source") == "board" and not current_context.get("today"):
        raise Refusal("Move this task to Today Focus before launching an agent")
    if plan.get("config_hash") != digest(config) or plan.get("context_hash") != digest(current_context):
        raise Refusal("Approved plan is stale; prepare and approve a new plan")
    context = plan["context"]
    workflow = None
    if "workflow_hash" in plan:
        workflow = workflow_or_refusal()
        if plan.get("workflow_hash") != workflow_digest_or_refusal(workflow):
            raise Refusal("Agent workflow config changed; prepare and approve a new plan")
    if plan.get("dispatch_core") == 2:
        validated = investigation_scope(plan["mode"], (plan.get("investigation") or {}).get("read_sources", []),
                                        (plan.get("investigation") or {}).get("brief", ""))
        try:
            expected = agent_workflow.prompt_parts(context, plan["target"], plan["mode"], validated,
                plan.get("additional_instructions", ""), plan_id,
                plan["prompt_body"] if plan.get("prompt_mode") == "custom" else None, workflow, plan.get("focus_fields"))
        except ValueError as exc:
            raise Refusal(str(exc)) from exc
        if any(plan.get(key) != value for key, value in expected.items()) or plan.get("prompt_hash") != digest(plan["prompt"]):
            raise Refusal("Approved prompt changed; prepare again")
    elif "investigation" in plan:
        approved = plan["investigation"]
        if plan.get("mode") != "investigate" or not isinstance(approved, dict):
            raise Refusal("Invalid approved investigation scope")
        validated = investigation_scope(plan["mode"], approved.get("read_sources"), approved.get("brief"))
        expected = build_prompt(context, plan["target"], plan["mode"], validated,
                                plan.get("additional_instructions", ""), workflow)
        if validated != approved or plan["prompt"] != expected:
            raise Refusal("Approved investigation scope/prompt changed; prepare again")
    family_ids = {context["task"]["id"], *[t["id"] for t in context["family"]]}
    target = plan["target"]
    require_git_root(target["path"], runner)
    matches = [r for r in repositories(runner) if r["id"] == target["orca_repo_id"]
               and Path(r.get("path") or "").resolve() == Path(target["path"]).resolve()]
    if len(matches) != 1:
        raise Refusal("Orca repository identity changed; prepare again")
    worktree_state = plan.get("worktree_state", "create")
    if plan.get("worktree_backend") == "git":
        if worktree_state == "reuse":
            safe_worktree_path(target, plan.get("worktree_path", ""))
            if not valid_existing_worktree(target, plan["worktree_path"], plan["branch"], runner):
                raise Refusal("Approved existing worktree is no longer available on the expected branch; prepare again")
        else:
            destination = worktree_location(target, plan["worktree_name"])
            if worktree_state == "create":
                destination = worktree_destination(target, plan["worktree_name"], runner)
            if plan.get("worktree_path") != destination:
                raise Refusal("Approved worktree path does not match the repository-local destination")
            commit = plan.get("base_commit", "")
            if not re.fullmatch(r"[0-9a-f]{40,64}", commit):
                raise Refusal("Invalid approved base commit")
            if worktree_state == "recreate":
                code, resolved, _ = runner.git(target["path"], "rev-parse", "--verify", f"refs/heads/{plan['branch']}^{{commit}}")
            else:
                code, resolved, _ = runner.git(target["path"], "rev-parse", "--verify", commit + "^{commit}")
            if code or resolved != commit:
                raise Refusal("Approved base commit is unavailable; prepare again")
    with locked(directory):
        ledger = load_ledger(directory)
        live_index, live_checked = {}, False
        for previous in ledger["runs"]:
            if previous.get("plan_id") == plan["id"]:
                raise Refusal("This plan was already attempted; inspect its ledger receipt, never launch it again")
            if previous.get("project_id") != plan["project_id"] or previous.get("task_id") not in family_ids:
                continue
            state = previous.get("state")
            if state in {"reserved", "worktree_created", "unknown"}:
                raise Refusal("Task or related parent/child already has an active or unknown dispatch")
            if state == "launched":
                if not live_checked:
                    try:
                        live_index = live_agent_index(runner)
                    except Refusal:
                        live_index = {}
                    live_checked = True
                sid = _session_id(previous.get("agent_handle"))
                agent = live_index.get(sid) if sid else None
                live_state = agent.get("state") if agent else previous.get("final_state")
                if live_state == "working":
                    raise Refusal("An agent for this task or a related parent/child is still working; wait for it to finish before launching another run")
        run = {"id": "run-" + uuid.uuid4().hex[:16], "plan_id": plan["id"], "project_id": plan["project_id"],
               "plan_name": plan.get("name"), "task_title": context["task"]["title"],
               "task_id": plan["task_id"], "mode": plan.get("mode"), "agent": plan["agent"]["id"],
               "state": "reserved", "created_at": timestamp(), "updated_at": timestamp(), "target": target,
                "context_hash": plan["context_hash"], "receipts": []}
        for key in ("prompt", "prompt_body", "prompt_mode", "prompt_hash", "input_hash", "phase"):
            if key in plan:
                run[key] = plan[key]
        run["operation_type"] = agent_workflow.PHASE_ACTIONS[plan["mode"]]
        run["task_stage"] = context["task"]["status"]
        if plan.get("context", {}).get("continuation"):
            run["source_run_id"] = plan["context"]["continuation"]["run_id"]
            run["round_goal"] = plan["context"]["continuation"]["round_goal"]
        if plan.get("focus_fields"):
            run["focus_fields"] = plan["focus_fields"]
        ledger["runs"].append(run)

        def save():
            run["updated_at"] = timestamp()
            atomic_json(Path(directory) / "ledger.json", ledger)

        save()
        try:
            if plan.get("worktree_backend") == "git":
                state = plan.get("worktree_state", "create")
                if state == "reuse":
                    path = plan["worktree_path"]
                    if not valid_existing_worktree(target, path, plan["branch"], runner):
                        raise Refusal("Approved existing worktree is no longer available; inspect before any retry")
                    run["receipts"].append({"kind": "git_worktree_reuse", "path": path, "branch": plan["branch"]})
                    save()
                    safe_feature(path, plan["branch"], target, runner)
                    reply = runner.orca("worktree", "show", "--worktree", "id:" + target["orca_repo_id"] + "::" + path)
                elif state == "recreate":
                    path = worktree_location(target, plan["worktree_name"])
                    Path(path).parent.mkdir(parents=True, exist_ok=True)
                    code, _, _ = runner.git(target["path"], "-c", "core.hooksPath=/dev/null", "worktree", "add",
                                            "--no-track", path, plan["branch"])
                    run["receipts"].append({"kind": "git_worktree_recreate", "exit_code": code, "path": path,
                                            "branch": plan["branch"]})
                    save()
                    if code:
                        raise Refusal("Git worktree recreation failed; inspect the reservation and checkout before any retry")
                    safe_feature(path, plan["branch"], target, runner)
                    reply = runner.orca("worktree", "show", "--worktree", "id:" + target["orca_repo_id"] + "::" + path)
                else:
                    path = worktree_destination(target, plan["worktree_name"], runner)
                    Path(path).parent.mkdir(parents=True, exist_ok=True)
                    code, _, _ = runner.git(target["path"], "-c", "core.hooksPath=/dev/null", "worktree", "add",
                                            "--no-track", "-b", plan["branch"], path, plan["base_commit"])
                    run["receipts"].append({"kind": "git_worktree_create", "exit_code": code, "path": path,
                                            "branch": plan["branch"], "base_commit": plan["base_commit"]})
                    save()
                    if code:
                        raise Refusal("Git worktree creation failed; inspect the reservation and checkout before any retry")
                    safe_feature(path, plan["branch"], target, runner)
                    reply = runner.orca("worktree", "show", "--worktree", "id:" + target["orca_repo_id"] + "::" + path)
            else:
                reply = runner.orca("worktree", "create", "--repo", "id:" + target["orca_repo_id"],
                                    "--name", plan.get("worktree_name", plan["branch"].replace("/", "-")),
                                    "--branch", plan["branch"], "--no-parent", "--setup", "skip")
            run["receipts"].append(private_receipt(reply))
            save()
            result = result_of(reply)
            workspace = result.get("worktree", result)
            worktree_id = workspace.get("id")
            path = workspace.get("path")
            if not isinstance(worktree_id, str) or not worktree_id.startswith(target["orca_repo_id"] + "::"):
                raise Refusal("Worktree receipt lacks an exact repository/worktree ID")
            path = path or worktree_id.split("::", 1)[1]
            if not Path(path).is_absolute() or path != worktree_id.split("::", 1)[1] or Path(path).resolve() == Path(target["path"]):
                raise Refusal("Worktree receipt does not identify a new absolute checkout")
            if plan.get("worktree_backend") == "git" and path != plan["worktree_path"]:
                raise Refusal("Orca worktree receipt differs from the approved repository-local path")
            run["worktree_id"], run["worktree_path"], run["state"] = worktree_id, path, "worktree_created"
            save()
            require_git_root(path, runner)
            original_code, original_common, _ = runner.git(target["path"], "rev-parse", "--path-format=absolute", "--git-common-dir")
            code, new_common, _ = runner.git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")
            if code or original_code or not original_common or Path(original_common).resolve() != Path(new_common).resolve():
                raise Refusal("New checkout is not a worktree of the approved repository")
            run["branch"] = safe_feature(path, plan["branch"], target, runner)
            save()
            args = ["agent", "launch", "--agent", plan["agent"]["id"], "--worktree", "id:" + worktree_id, "--prompt", plan["prompt"]]
            for key in ("model", "effort"):
                if plan["agent"].get(key):
                    args += ["--" + key, plan["agent"][key]]
            reply = runner.orca(*args)
            run["receipts"].append(private_receipt(reply))
            save()
            result = result_of(reply)
            launch = result.get("launch", result)
            outcome, prompt = launch.get("outcome", {}), launch.get("prompt", {})
            if not outcome.get("handle") or outcome.get("kind") not in {"structured", "terminal"} or prompt.get("outcome") not in {"journaled", "handed-to-terminal"}:
                raise Refusal("Agent launch/prompt delivery unproven; inspect Orca before any retry")
            run.update(state="launched", agent_handle=outcome["handle"], agent_kind=outcome["kind"], prompt_outcome=prompt["outcome"])
            save()
            return run
        except Exception as exc:
            run.update(state="unknown", error=str(exc))
            save()
            raise Refusal(f"Dispatch {run['id']} requires reconciliation: {exc}. Reservation retained; no automatic retry.") from exc


def public_run(run):
    keys = ("id", "plan_id", "project_id", "plan_name", "task_id", "task_title", "mode", "agent",
            "state", "created_at", "updated_at", "worktree_id", "worktree_path", "branch",
            "agent_handle", "agent_kind", "prompt_outcome", "error", "final_message",
            "final_state", "result_collected_at", "phase", "prompt", "prompt_body", "prompt_mode", "prompt_hash", "input_hash",
            "operation_type", "source_run_id", "round_goal", "focus_fields", "task_stage")
    result = {key: run.get(key) for key in keys if run.get(key) is not None}
    result["state"] = run.get("state", "unknown")
    return result


def _session_id(handle):
    if not isinstance(handle, str):
        return None
    if handle.startswith("orca_session_id:"):
        return handle.split(":", 1)[1]
    if handle.startswith("structured-agent-session-"):
        return handle[len("structured-agent-session-"):]
    match = re.search(r"([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$", handle)
    return match.group(1) if match else None


def _agent_selector(handle):
    sid = _session_id(handle)
    if sid:
        return "orca_session_id:" + sid
    return handle if isinstance(handle, str) and handle.startswith("orca_session_id:") else None


def _agent_worktree_ids(runner, handle):
    selector = _agent_selector(handle)
    if not selector:
        return []
    result = result_of(runner.orca("agent", "show", selector))
    places = result.get("places") if isinstance(result.get("places"), list) else [result]
    ids = []
    for place in places:
        if isinstance(place, dict) and isinstance(place.get("worktreeId"), str) and place["worktreeId"]:
            if place["worktreeId"] not in ids:
                ids.append(place["worktreeId"])
    return ids


def live_agent_index(runner):
    reply = runner.orca("agent", "list")
    result = result_of(reply)
    agents = result.get("agents", [])
    index = {}
    for agent in agents:
        if not isinstance(agent, dict):
            continue
        sid = agent.get("orcaSessionId")
        if sid:
            index[sid] = agent
    return index


def list_runs(directory, runner=None, project_id=None, task_id=None, include_live=True):
    ledger = load_ledger(directory)
    runs = [run for run in ledger.get("runs", [])
            if (project_id is None or run.get("project_id") == project_id)
            and (task_id is None or run.get("task_id") == task_id)]
    runs.sort(key=lambda item: item.get("created_at") or "", reverse=True)
    live_index, orca_error = {}, None
    if include_live and runner is not None and any(run.get("agent_handle") for run in runs):
        try:
            live_index = live_agent_index(runner)
        except Refusal as exc:
            orca_error = str(exc)
    output = []
    remembered = []
    for run in runs:
        item = public_run(run)
        sid = _session_id(run.get("agent_handle"))
        agent = live_index.get(sid) if sid else None
        if agent:
            item.update({
                "live_state": agent.get("state"),
                "live_title": agent.get("title"),
                "live_updated_at": agent.get("updatedAt"),
                "last_message": agent.get("lastAssistantMessage"),
            })
            if (agent.get("state") in {"done", "failed"} and isinstance(agent.get("lastAssistantMessage"), str)
                    and agent["lastAssistantMessage"].strip() and not run.get("final_message")):
                remembered.append((run.get("id"), agent["lastAssistantMessage"], agent.get("state")))
        elif run.get("final_message"):
            item["last_message"] = run.get("final_message")
            item["live_state"] = run.get("final_state")
        item["active"] = (run.get("state") in {"reserved", "worktree_created", "unknown"}
                          or (run.get("state") == "launched" and item.get("live_state") == "working"))
        if orca_error and run.get("state") == "launched" and not agent:
            item["live_error"] = orca_error
        output.append(item)
    if remembered:
        try:
            with locked(directory):
                stored = load_ledger(directory)
                changed = False
                for run_id, message, state in remembered:
                    target = next((entry for entry in stored.get("runs", []) if entry.get("id") == run_id), None)
                    if target is not None and not target.get("final_message"):
                        target["final_message"] = message
                        target["final_state"] = state
                        target["result_collected_at"] = timestamp()
                        changed = True
                if changed:
                    atomic_json(Path(directory) / "ledger.json", stored)
        except Refusal:
            pass
    return {"runs": output, "orca_error": orca_error} if orca_error else {"runs": output}


def _snapshot_result(directory, run, live_state, entries):
    messages = [entry.get("text", "") for entry in entries
                if isinstance(entry, dict) and entry.get("kind") == "message" and entry.get("role") == "assistant"
                and isinstance(entry.get("text"), str) and entry.get("text").strip()]
    final_message = messages[-1] if messages else None
    collected_at = timestamp()
    snapshot = {"run_id": run.get("id"), "collected_at": collected_at, "state": live_state, "entries": entries}
    atomic_json(Path(directory) / "results" / (run.get("id") + ".json"), snapshot)
    with locked(directory):
        ledger = load_ledger(directory)
        target = next((item for item in ledger.get("runs", []) if item.get("id") == run.get("id")), None)
        if target is not None:
            if final_message:
                target["final_message"] = final_message
            if live_state:
                target["final_state"] = live_state
            target["result_collected_at"] = collected_at
            atomic_json(Path(directory) / "ledger.json", ledger)
    return final_message, collected_at


def get_run_detail(directory, run_id, runner):
    ledger = load_ledger(directory)
    run = next((item for item in ledger.get("runs", []) if item.get("id") == run_id), None)
    if not run:
        raise Refusal("Unknown dispatch run")
    detail = public_run(run)
    detail.update(frozen_run_metadata(directory, run))
    handle = run.get("agent_handle")
    live = {"available": False, "state": None, "entries": [], "error": None}
    if handle:
        kind = run.get("agent_kind")
        try:
            if kind == "terminal":
                reply = runner.orca("terminal", "read", "--terminal", handle, "--limit", "50")
            else:
                reply = runner.orca("agent", "read", _agent_selector(handle) or handle, "--limit", "40")
            result = result_of(reply)
            raw_entries = result.get("entries", [])
            entries = []
            for entry in raw_entries if isinstance(raw_entries, list) else []:
                if not isinstance(entry, dict):
                    continue
                if entry.get("kind") == "message":
                    entries.append({"kind": "message", "role": entry.get("role"), "text": entry.get("text", "")})
                elif entry.get("kind") == "tool":
                    entries.append({"kind": "tool", "name": entry.get("name"), "state": entry.get("state")})
            live = {"available": True, "state": result.get("state"), "kind": result.get("kind") or kind,
                    "entries": entries, "error": None}
            if entries:
                final_message, collected_at = _snapshot_result(directory, run, live["state"], entries)
                if final_message:
                    detail["final_message"] = final_message
                detail["result_collected_at"] = collected_at
                detail["final_state"] = live["state"]
        except Refusal as exc:
            live["error"] = str(exc)
    detail["live"] = live
    detail["active"] = (run.get("state") in {"reserved", "worktree_created", "unknown"}
                        or (run.get("state") == "launched" and live.get("state") == "working"))
    result, issue = final_result(directory, run, detail.get("final_message"),
                                 live.get("state") if live["available"] else run.get("final_state"))
    detail.update(structured_result=result, result_issue=issue, result_hash=digest(result) if result else None)
    if result:
        plan = read_json(Path(directory) / "plans" / (run["plan_id"] + ".json"))["plan"]
        detail["field_assessments"] = agent_results.field_assessments(result, plan["context"]["task"], plan.get("focus_fields"))
    return detail


def frozen_run_metadata(directory, run):
    """Read missing historical annotations from its frozen plan; never rewrite a run."""
    if not valid_plan_id(run.get("plan_id")):
        return {}
    path = Path(directory) / "plans" / (run["plan_id"] + ".json")
    if not path.is_file():
        return {}
    try:
        envelope = read_json(path)
        plan = envelope.get("plan")
        if not isinstance(plan, dict) or envelope.get("hash") != digest(plan):
            return {}
        values = {"task_stage": plan.get("context", {}).get("task", {}).get("status")}
        continuation = plan.get("context", {}).get("continuation")
        if continuation:
            values.update(source_run_id=continuation.get("run_id"), round_goal=continuation.get("round_goal"))
        return {key: value for key, value in values.items() if value is not None and run.get(key) is None}
    except (Refusal, TypeError, KeyError, AttributeError):
        return {}


def add_continuation(context, task, run_id, goal):
    if not run_id:
        return
    review = task.get("agent_review")
    if not isinstance(review, dict) or review.get("run_id") != run_id or review.get("status") != "reviewed":
        raise Refusal("Review this result explicitly before preparing a continuation")
    if not isinstance(goal, str) or not goal.strip() or len(goal) > 4000:
        raise Refusal("Provide this round's goal before continuing")
    context["continuation"] = copy.deepcopy(review) | {"round_goal": goal}


def final_result(directory, run, message=None, state=None):
    if run.get("mode") != "investigate":
        return None, "Structured adoption is available for Investigate results only."
    if not valid_plan_id(run.get("plan_id")):
        return None, "Legacy run has no matching frozen plan. Start a new Investigate run."
    path = Path(directory) / "plans" / (run["plan_id"] + ".json")
    if not path.is_file():
        return None, "Frozen plan unavailable; report remains readable, but cannot be adopted."
    try:
        envelope = read_json(path)
    except Refusal:
        return None, "Frozen plan is unreadable; saved report remains available but cannot be adopted."
    plan = envelope.get("plan")
    if not isinstance(plan, dict) or envelope.get("hash") != digest(plan):
        return None, "Frozen plan integrity failed; cannot adopt this result."
    return agent_results.parse_final(message if message is not None else run.get("final_message"),
                                     state if state is not None else run.get("final_state"), plan)

def activate_run(directory, run_id, runner):
    """Ask Orca's window to reveal the run's terminal tab or worktree workspace.

    The stored worktree may have been removed after the agent finished. In that case we
    resolve the current worktree from the saved Orca session handle with `agent show`
    before falling back to the original worktree id. Saved output remains available in
    this run's local result snapshot even when no live Orca window can be opened.
    """
    ledger = load_ledger(directory)
    run = next((item for item in ledger.get("runs", []) if item.get("id") == run_id), None)
    if not run:
        raise Refusal("Unknown dispatch run")
    attempts, errors, seen = [], [], set()

    def add(via, args):
        key = (via, args)
        if key not in seen:
            seen.add(key)
            attempts.append((via, args))

    handle = run.get("agent_handle")
    if run.get("agent_kind") == "terminal" and isinstance(handle, str) and handle:
        add("terminal", ("terminal", "switch", "--terminal", handle))
    if isinstance(handle, str) and handle:
        try:
            for worktree_id in _agent_worktree_ids(runner, handle):
                add("session-worktree", ("worktree", "activate", "--worktree", "id:" + worktree_id))
        except Refusal as exc:
            errors.append(f"agent show: {exc}")
    if isinstance(run.get("worktree_id"), str) and run["worktree_id"]:
        add("worktree", ("worktree", "activate", "--worktree", "id:" + run["worktree_id"]))
    if not attempts and not errors:
        raise Refusal("This run has no Orca worktree or terminal handle to open")
    for via, args in attempts:
        try:
            reply = runner.orca(*args)
            result = result_of(reply)
            return {"activated": True, "via": via, "receipt": private_receipt(result)}
        except Refusal as exc:
            errors.append(f"{via}: {exc}")
    saved = " Saved output remains available when you refresh this run." if run.get("final_message") or run.get("result_collected_at") else " Refresh may still read the Orca session; the session handle is shown in this run."
    raise Refusal("Could not open this run in Orca (the worktree may have been removed): " + "; ".join(errors) + "." + saved)
