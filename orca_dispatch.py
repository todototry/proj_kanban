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
import sqlite3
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


ARTIFACT_STORE_VERSION = 1
RUN_ARTIFACTS_DIR = "runs"
RUN_ARTIFACTS_FILE = "artifacts.json"


def _run_storage_segment(value, label="run"):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", value):
        raise Refusal(f"Invalid {label} for artifact storage")
    if value in {".", ".."} or "/" in value or "\\" in value:
        raise Refusal(f"Invalid {label} for artifact storage")
    return value


def _artifact_identity(directory, run_or_id, project_id=None, target_key=None):
    if isinstance(run_or_id, dict):
        run = run_or_id
    else:
        run_id = run_or_id
        run = get_run_record(directory, run_id)
        if run is None:
            raise Refusal("Unknown run for artifact storage")
    run_id = _run_storage_segment(run.get("id"), "run ID")
    project_segment = _run_storage_segment(run.get("project_id") or project_id or "unassigned", "project ID")
    target = run.get("target") if isinstance(run.get("target"), dict) else {}
    target_value = target.get("key") if target.get("key") is not None else (target_key or "unassigned")
    target_segment = _run_storage_segment(target_value, "target key")
    return run, run_id, project_segment, target_segment


def run_artifacts_path(directory, run_or_id, project_id=None, target_key=None):
    """Path: ``runs/<project_id>/<run_id>/<target_key>/artifacts.json``.

    Run-scoped isolation keeps same file keys/labels from different runs apart;
    project and target directories keep browsing grouped while each run freezes
    the target identity that actually launched it.
    """
    _run, run_id, project_segment, target_segment = _artifact_identity(
        directory, run_or_id, project_id=project_id, target_key=target_key
    )
    return (Path(directory) / RUN_ARTIFACTS_DIR / project_segment / run_id
            / target_segment / RUN_ARTIFACTS_FILE)


def load_run_artifacts(directory, run_or_id, required=False, project_id=None, target_key=None):
    """Load one run's adopted-artifact manifest from the run-scoped directory."""
    path = run_artifacts_path(directory, run_or_id, project_id=project_id, target_key=target_key)
    if not path.is_file():
        if required:
            raise Refusal("Run artifact record is missing")
        return None
    try:
        manifest = read_json(path)
    except Refusal:
        raise
    if (not isinstance(manifest, dict) or manifest.get("version") != ARTIFACT_STORE_VERSION
            or not isinstance(manifest.get("artifacts"), list)):
        raise Refusal("Invalid run artifact record")
    return manifest


def write_run_artifacts(directory, run, artifacts, adopted_at=None):
    """Persist adopted artifacts for one run under ``runs/<project_id>/<run_id>/<target_key>/``.

    Existing records for the same run are retained and merged by artifact id, so
    re-running or updating a run cannot drop earlier adopted outputs. Other runs
    keep separate directories, including when they use identical file keys/labels.
    """
    _run, run_id, _project_segment, _target_segment = _artifact_identity(directory, run)
    path = run_artifacts_path(directory, run)
    existing = load_run_artifacts(directory, run) or {
        "version": ARTIFACT_STORE_VERSION,
        "run_id": run_id,
        "project_id": run.get("project_id"),
        "task_id": run.get("task_id"),
        "artifacts": [],
    }
    target = run.get("target") if isinstance(run.get("target"), dict) else {}
    records = []
    known = {item.get("id"): item for item in existing.get("artifacts", []) if isinstance(item, dict)}
    ordered = list(existing.get("artifacts", []))
    for artifact in artifacts or []:
        if not isinstance(artifact, dict):
            continue
        record = copy.deepcopy(artifact)
        record.setdefault("run_id", run_id)
        record.setdefault("task_id", run.get("task_id"))
        record.setdefault("project_id", run.get("project_id"))
        record.setdefault("target_key", target.get("key"))
        record.setdefault("template_id", run.get("template_id"))
        artifact_id = record.get("id")
        if artifact_id and artifact_id in known:
            idx = next((i for i, item in enumerate(ordered) if isinstance(item, dict) and item.get("id") == artifact_id), None)
            if idx is not None:
                ordered[idx] = record
            known[artifact_id] = record
        else:
            ordered.append(record)
            if artifact_id:
                known[artifact_id] = record
        records.append(record)
    manifest = {
        "version": ARTIFACT_STORE_VERSION,
        "run_id": run_id,
        "plan_id": run.get("plan_id"),
        "project_id": run.get("project_id"),
        "task_id": run.get("task_id"),
        "task_title": run.get("task_title"),
        "template_id": run.get("template_id"),
        "template_label": run.get("template_label"),
        "target": {"key": target.get("key"), "path": target.get("path")},
        "branch": run.get("branch"),
        "worktree_path": run.get("worktree_path"),
        "updated_at": adopted_at or timestamp(),
        "artifacts": ordered,
    }
    atomic_json(path, manifest)
    return manifest


def list_task_artifacts(directory, task_id):
    """Aggregate adopted artifacts for a task from every run manifest."""
    collected = []
    seen = set()
    for run in list_run_records(directory, task_id=task_id):
        manifest = load_run_artifacts(directory, run) if isinstance(run, dict) and run.get("id") else None
        if not manifest:
            continue
        for artifact in manifest.get("artifacts", []):
            if not isinstance(artifact, dict):
                continue
            artifact_id = artifact.get("id")
            key = artifact_id or f"{manifest.get('run_id')}:{len(collected)}"
            if key in seen:
                continue
            seen.add(key)
            item = copy.deepcopy(artifact)
            item.setdefault("run_id", manifest.get("run_id"))
            item.setdefault("task_id", task_id)
            item.setdefault("project_id", manifest.get("project_id"))
            item.setdefault("template_id", manifest.get("template_id"))
            if manifest.get("target", {}).get("key") and not item.get("target_key"):
                item["target_key"] = manifest["target"].get("key")
            collected.append(item)
    return collected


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


def task_hints(task):
    """Non-blocking hints: incomplete or complete task metadata never gates a launch."""
    hints = []
    if task.get("status") in COMPLETE:
        hints.append("Task is already delivered or archived; launching is allowed but does not change its status.")
    checks = task.get("checks") if isinstance(task.get("checks"), dict) else {}
    missing = [key for key in AGREEMENT if not isinstance(checks.get(key), str) or not checks[key].strip()]
    if missing:
        hints.append("Task information is incomplete (missing: " + ", ".join(missing) + "). This is only a note, not a gate.")
    elif checks.get("class") != "decided":
        hints.append("Work is not marked as decided; this is only a note, not a gate.")
    return hints


def task_context(state, project_id, task_id, artifacts=None):
    project = next((p for p in state.get("projects", []) if p.get("id") == project_id), None)
    if not project:
        raise Refusal("Project no longer exists")
    task = next((t for t in project.get("tasks", []) if t.get("id") == task_id), None)
    if not task:
        raise Refusal("Task no longer exists in the selected project")
    fields = ("id", "title", "description", "alias", "status", "priority", "parent_id", "checks", "attention_action",
              "attention_note", "deadline", "started_at", "estimate_hours", "ticket_url", "progress")
    snapshot = {key: copy.deepcopy(task.get(key)) for key in fields}
    snapshot["artifacts"] = copy.deepcopy(list(artifacts or [])[-5:])
    relatives = [t for t in project.get("tasks", []) if t.get("id") == task.get("parent_id") or t.get("parent_id") == task_id]
    family = [{key: t.get(key) for key in ("id", "title", "status", "parent_id", "checks")} for t in relatives]
    return {"project_id": project_id, "project": project.get("name", project_id), "task": snapshot,
            "family": family, "today": today_entries(project).get(task_id)}


def task_recent_artifacts(directory, task, limit=5):
    if directory is not None:
        try:
            all_artifacts = list_task_artifacts(directory, task.get("id"))
        except Refusal:
            all_artifacts = []
    else:
        all_artifacts = []
    return agent_workflow.recent_artifacts({"artifacts": all_artifacts}, limit=limit)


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
        runs = list_run_records(directory, project_id=project_id, task_id=task_id)
    except Refusal:
        return None
    for run in reversed(runs):
        path, branch = run.get("worktree_path"), run.get("branch")
        if isinstance(path, str) and path and isinstance(branch, str) and branch:
            return branch, path
    return None


def task_worktree_plan(directory, target, project_id, task_id, description, runner, alias=None, is_subtask=False):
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
                    runs = list_run_records(directory)
                except Refusal:
                    runs = []
                return any(run.get("branch") == candidate and (run.get("project_id") != project_id or run.get("task_id") != task_id)
                           for run in runs)

            fallback = f"{alias_branch}-{task_token(task_id)}"
            base = fallback if is_subtask else alias_branch
            branch = base
            if not is_subtask and alias_taken(branch):
                base = fallback
                branch = base
            suffix = 2
            while alias_taken(branch):
                branch = f"{base}-{suffix}"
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
    recent_artifacts = task_recent_artifacts(directory, task, limit=5)
    context = task_context(state, project["id"], task_id, artifacts=recent_artifacts)
    try:
        template_config = agent_workflow.load_config()
        templates = [dict(item) for item in template_config["templates"]]
        templates_error = None
        footer = template_config["footer"]
    except ValueError as exc:
        templates = []
        templates_error = str(exc)
        footer = agent_workflow.DEFAULT_FOOTER
    default_prompt = agent_workflow.compose_prompt(agent_workflow.render_launch_prompt(context, None), footer)
    recommended_template = next((item["id"] for item in templates if item.get("stage") == task.get("status")), None)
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
        active_runs = [public_run(run) for run in list_run_records(directory, task_id=task_id)
                       if (run.get("state") in {"reserved", "worktree_created", "unknown"}
                           or (run.get("state") == "launched" and run.get("final_state") == "working"))]
    except Refusal:
        pass
    return {
        "task": {"id": task["id"], "title": task.get("title", ""), "status": task.get("status"),
                 "project_id": project["id"], "project_name": project.get("name", project["id"])},
        "in_today": task_id in today_entries(project),
        "task_hints": task_hints(task),
        "templates": templates,
        "templates_error": templates_error,
        "task_snapshot": agent_workflow.render_task_snapshot(context),
        "task_status": task.get("status"),
        "template_recommendation": recommended_template,
        "recent_artifacts": recent_artifacts,
        "prompt_footer": footer,
        "default_prompt": default_prompt,
        "result_schema": agent_workflow.RESULT_SCHEMA,
        "fields": list(agent_workflow.TARGET_FIELDS),
        "field_guidance": dict(agent_results.FIELD_GUIDANCE),
        "artifact_kinds": list(agent_workflow.ARTIFACT_KINDS),
        "stages": list(agent_workflow.STAGES),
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
    }


def prepare_plan(state, local_config, directory, task_id, request, runner):
    project, task = find_task(state, task_id)
    if task_id not in today_entries(project):
        raise Refusal("Move this task to Today Focus before launching an agent")
    config = effective_config(state, local_config)
    recent_artifacts = [] if request.get("source_evidence") else task_recent_artifacts(directory, task, limit=5)
    context = task_context(state, project["id"], task_id, artifacts=recent_artifacts)

    template = None
    if request.get("source_evidence"):
        from task_enrichment import validate_source_evidence
        evidence = copy.deepcopy(validate_source_evidence(request["source_evidence"], task_id))
        source_run = get_run_record(directory, evidence["run_id"])
        if not source_run or source_run.get("task_id") != task_id:
            raise Refusal("Result source run does not belong to this task")
        context["source_evidence"] = evidence
    template_id = request.get("template_id")
    template_label = None
    try:
        template_config = agent_workflow.load_config()
        if template_id not in (None, ""):
            template = agent_workflow.template_by_id(template_id, template_config)
            template_id = template["id"]
            template_label = template["label"]
        else:
            template_id = None
        configured_footer = template_config["footer"]
    except ValueError as exc:
        raise Refusal(str(exc)) from exc

    raw_prompt = request.get("prompt")
    if raw_prompt is None:
        raw_prompt = request.get("prompt_body")
    requested_footer = request.get("footer")
    try:
        if requested_footer is not None:
            footer = agent_workflow.validate_footer(requested_footer)
        else:
            footer = configured_footer
        if raw_prompt is None:
            rendered = agent_workflow.render_launch_prompt(context, template)
            prompt = agent_workflow.compose_prompt(rendered, configured_footer)
        else:
            prompt = agent_workflow.validate_launch_prompt(raw_prompt)
    except ValueError as exc:
        raise Refusal(str(exc)) from exc

    name = plan_name(context["task"]["title"], request.get("name"))
    target, binding, _override = select_target(config, project["id"], task_id, request.get("repo"), task=context["task"])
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
        directory, target, project["id"], task_id, name, runner, alias=task_alias_branch(task),
        is_subtask=bool(task.get("parent_id")))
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
            "source": "board", "target": target, "agent": agent,
            "template_id": template_id, "template_label": template_label,
            "template_stage": template.get("stage") if template else None,
            "template_objective": template.get("objective") if template else None,
            "template_target_field": (template.get("target_fields") or [None])[0] if template else None,
            "target_fields": list(template.get("target_fields") or []) if template else [],
            "expected_artifacts": list(template.get("expected_artifacts") or []) if template else [],
            "branch": branch, "worktree_name": worktree_name, "worktree_state": worktree_state,
            "worktree_path": worktree_path, "worktree_backend": "git",
            "base_ref": base_ref, "base_commit": base_commit, "language": "zh-CN",
            "result_schema": agent_workflow.RESULT_SCHEMA,
            "prompt_body": prompt, "prompt_footer": footer, "prompt": prompt}
    if warnings:
        plan["warnings"] = warnings
    plan["dispatch_core"] = 3
    plan["board_source"] = request.get("board_source", "api")
    plan["prompt_hash"] = digest(plan["prompt"])
    plan["input_hash"] = digest(request)
    envelope = {"hash": digest(plan), "plan": plan}
    atomic_json(Path(directory) / "plans" / (plan_id + ".json"), envelope)
    return plan


LEDGER_DB_FILE = "ledger.sqlite3"
LEDGER_SCHEMA_VERSION = 1


def ledger_db_path(directory):
    return Path(directory) / LEDGER_DB_FILE


def _run_store_columns(run):
    decision = run.get("decision") if isinstance(run.get("decision"), dict) else None
    return {
        "id": run.get("id"),
        "project_id": str(run.get("project_id") or ""),
        "task_id": str(run.get("task_id") or ""),
        "plan_id": run.get("plan_id"),
        "state": str(run.get("state") or "unknown"),
        "created_at": run.get("created_at"),
        "updated_at": run.get("updated_at"),
        "decision_status": (decision or {}).get("status"),
        "payload": json.dumps(run, ensure_ascii=False, allow_nan=False),
    }


def _validate_run_record(run):
    if not isinstance(run, dict) or not isinstance(run.get("id"), str) or not run["id"]:
        raise Refusal("Invalid ledger run record")
    if not isinstance(run.get("state", "unknown"), str):
        raise Refusal("Invalid ledger run state")
    return run


def _upsert_run_conn(conn, run):
    _validate_run_record(run)
    values = _run_store_columns(run)
    conn.execute(
        """INSERT INTO runs (id, project_id, task_id, plan_id, state, created_at, updated_at, decision_status, payload)
           VALUES (:id, :project_id, :task_id, :plan_id, :state, :created_at, :updated_at, :decision_status, :payload)
           ON CONFLICT(id) DO UPDATE SET
             project_id=excluded.project_id, task_id=excluded.task_id, plan_id=excluded.plan_id,
             state=excluded.state, created_at=excluded.created_at, updated_at=excluded.updated_at,
             decision_status=excluded.decision_status, payload=excluded.payload""",
        values,
    )


def _import_legacy_ledger(directory, conn):
    imported = conn.execute("SELECT value FROM dispatch_meta WHERE key='legacy_ledger_imported'").fetchone()
    if imported:
        return
    legacy = Path(directory) / "ledger.json"
    if not legacy.is_file():
        return
    try:
        raw = json.loads(legacy.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise Refusal(f"Cannot read legacy ledger.json: {exc}") from exc
    if not isinstance(raw, dict) or raw.get("version") != 1 or not isinstance(raw.get("runs"), list):
        raise Refusal("Invalid legacy ledger; do not replace it")
    count = conn.execute("SELECT COUNT(*) FROM runs").fetchone()[0]
    if count == 0:
        for run in raw["runs"]:
            _upsert_run_conn(conn, run)
    conn.execute("INSERT OR REPLACE INTO dispatch_meta (key, value) VALUES ('legacy_ledger_imported', '1')")


def backup_ledger_database(directory, target_path):
    """Create a consistent SQLite snapshot of ledger.sqlite3 at ``target_path``.

    Uses SQLite's online backup API so WAL/uncheckpointed transactions are included.
    Returns the snapshot sha256, or ``None`` when the board has never created a ledger DB.
    """
    source_path = ledger_db_path(directory)
    if not source_path.is_file():
        return None
    target_path = Path(target_path)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(prefix=".ledger-backup-", suffix=".sqlite3", dir=target_path.parent)
    os.close(fd)
    try:
        source = sqlite3.connect(str(source_path), timeout=30.0)
        destination = sqlite3.connect(temporary)
        try:
            source.execute("PRAGMA busy_timeout=30000")
            source.backup(destination)
        finally:
            destination.close()
            source.close()
        os.replace(temporary, target_path)
        return hashlib.sha256(target_path.read_bytes()).hexdigest()
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


_INITIALIZED_DATABASES = set()


@contextmanager
def _ledger_db(directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    path = ledger_db_path(directory).resolve()
    key = str(path)
    first_open = key not in _INITIALIZED_DATABASES or not path.exists()
    conn = sqlite3.connect(str(path), timeout=30.0)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA busy_timeout=30000")
        if first_open:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA synchronous=FULL")
            with conn:
                conn.execute("CREATE TABLE IF NOT EXISTS dispatch_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
                conn.execute(
                    """CREATE TABLE IF NOT EXISTS runs (
                         seq INTEGER PRIMARY KEY AUTOINCREMENT,
                         id TEXT NOT NULL UNIQUE,
                         project_id TEXT NOT NULL DEFAULT '',
                         task_id TEXT NOT NULL DEFAULT '',
                         plan_id TEXT,
                         state TEXT NOT NULL DEFAULT 'unknown',
                         created_at TEXT,
                         updated_at TEXT,
                         decision_status TEXT,
                         payload TEXT NOT NULL
                       )"""
                )
                conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_project_task ON runs(project_id, task_id)")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_task ON runs(task_id)")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_plan ON runs(plan_id)")
                conn.execute("CREATE INDEX IF NOT EXISTS idx_runs_state ON runs(state)")
                _import_legacy_ledger(directory, conn)
            _INITIALIZED_DATABASES.add(key)
        yield conn
    finally:
        conn.close()


def _row_to_run(row):
    try:
        run = json.loads(row["payload"])
    except ValueError as exc:
        raise Refusal(f"Invalid stored run payload for {row['id']}: {exc}") from exc
    if not isinstance(run, dict):
        raise Refusal("Invalid stored run payload")
    return run


def list_run_records(directory, *, project_id=None, task_id=None, task_ids=None, plan_id=None, state_in=None, id=None):
    """Query runs from SQLite. Returns exact stored run dictionaries in insertion order."""
    clauses, params = [], []
    if id is not None:
        clauses.append("id = ?")
        params.append(id)
    if project_id is not None:
        clauses.append("project_id = ?")
        params.append(str(project_id))
    if task_id is not None:
        clauses.append("task_id = ?")
        params.append(str(task_id))
    if task_ids is not None:
        ids = [str(item) for item in task_ids]
        if not ids:
            return []
        clauses.append("task_id IN (" + ",".join("?" for _ in ids) + ")")
        params.extend(ids)
    if plan_id is not None:
        clauses.append("plan_id = ?")
        params.append(plan_id)
    if state_in is not None:
        states = [str(item) for item in state_in]
        if not states:
            return []
        clauses.append("state IN (" + ",".join("?" for _ in states) + ")")
        params.extend(states)
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    with _ledger_db(directory) as conn:
        rows = conn.execute("SELECT payload FROM runs" + where + " ORDER BY seq ASC", params).fetchall()
    return [_row_to_run(row) for row in rows]


def get_run_record(directory, run_id):
    if not isinstance(run_id, str) or not run_id:
        return None
    matches = list_run_records(directory, id=run_id)
    return matches[0] if matches else None


def save_run_record(directory, run):
    _validate_run_record(run)
    with _ledger_db(directory) as conn:
        with conn:
            _upsert_run_conn(conn, run)
    return run


def load_ledger(directory, **filters):
    """SQLite-backed compatibility accessor returning the previous ledger shape."""
    return {"version": 1, "runs": list_run_records(directory, **filters)}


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
    _, current_task = find_task(state, plan["task_id"])
    recent_artifacts = [] if plan.get("context", {}).get("source_evidence") else task_recent_artifacts(directory, current_task, limit=5)
    current_context = task_context(state, plan["project_id"], plan["task_id"], artifacts=recent_artifacts)
    if plan.get("context", {}).get("source_evidence"):
        # This is frozen evidence, not mutable task content or an adoption.
        current_context["source_evidence"] = copy.deepcopy(plan["context"]["source_evidence"])
    if plan.get("source") == "board" and not current_context.get("today"):
        raise Refusal("Move this task to Today Focus before launching an agent")
    if plan.get("config_hash") != digest(config) or plan.get("context_hash") != digest(current_context):
        raise Refusal("Approved plan is stale; prepare and approve a new plan")
    if plan.get("dispatch_core") != 3:
        raise Refusal("Prepared plan format is outdated; prepare a new plan")
    context = plan["context"]
    try:
        expected_prompt = agent_workflow.validate_launch_prompt(plan.get("prompt", ""))
    except ValueError as exc:
        raise Refusal(str(exc)) from exc
    if (expected_prompt != plan.get("prompt_body") or plan.get("prompt_hash") != digest(plan.get("prompt"))):
        raise Refusal("Approved prompt changed; prepare again")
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
        if list_run_records(directory, plan_id=plan["id"]):
            raise Refusal("This plan was already attempted; inspect its ledger receipt, never launch it again")
        previous_runs = list_run_records(directory, project_id=plan["project_id"], task_ids=family_ids)
        live_index, live_checked = {}, False
        for previous in previous_runs:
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
               "task_id": plan["task_id"], "agent": plan["agent"]["id"],
               "agent_model": plan["agent"].get("model"), "agent_effort": plan["agent"].get("effort"),
               "state": "reserved", "created_at": timestamp(), "updated_at": timestamp(), "target": target,
               "context_hash": plan["context_hash"], "receipts": []}
        for key in ("prompt", "prompt_body", "prompt_footer", "prompt_hash", "input_hash", "template_id", "template_label",
                    "template_stage", "template_objective", "template_target_field", "target_fields", "expected_artifacts",
                    "base_ref", "base_commit", "result_schema"):
            if plan.get(key) is not None:
                run[key] = plan[key]
        run["dispatch_core"] = plan.get("dispatch_core")
        save_run_record(directory, run)

        def save():
            run["updated_at"] = timestamp()
            save_run_record(directory, run)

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
            "final_state", "result_collected_at", "phase", "prompt", "prompt_body", "prompt_footer", "prompt_mode", "prompt_hash", "input_hash",
            "operation_type", "source_run_id", "round_goal", "focus_fields", "task_stage",
            "template_id", "template_label", "template_stage", "template_objective", "template_target_field",
            "target_fields", "expected_artifacts", "agent_model", "agent_effort",
            "base_ref", "base_commit", "decision", "result_schema", "dispatch_core")
    result = {key: run.get(key) for key in keys if run.get(key) is not None}
    result["state"] = run.get("state", "unknown")
    for key in ("agent_model", "agent_effort", "template_id", "template_label",
                "template_stage", "template_objective", "template_target_field", "base_ref", "base_commit", "prompt_footer"):
        result.setdefault(key, run.get(key))
    result["target_fields"] = list(run.get("target_fields") or run.get("focus_fields") or [])
    result["expected_artifacts"] = list(run.get("expected_artifacts") or [])
    result["result_schema"] = run.get("result_schema") if run.get("result_schema") is not None else None
    decision = agent_results.normalize_decision(run.get("decision"))
    result["decision"] = decision
    result["decision_status"] = decision.get("status") if decision else "pending"
    result["adopted_fields"] = agent_results.decision_adopted_fields(decision)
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
    runs = list_run_records(directory, project_id=project_id, task_id=task_id)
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
        candidate_message = None
        if agent:
            item.update({
                "live_state": agent.get("state"),
                "live_title": agent.get("title"),
                "live_updated_at": agent.get("updatedAt"),
            })
            if (agent.get("state") in {"done", "failed"} and isinstance(agent.get("lastAssistantMessage"), str)
                    and agent["lastAssistantMessage"].strip() and not run.get("final_message")):
                remembered.append((run.get("id"), agent["lastAssistantMessage"], agent.get("state")))
                candidate_message = agent["lastAssistantMessage"]
        elif run.get("final_message"):
            item["live_state"] = run.get("final_state")
        if not candidate_message and isinstance(run.get("final_message"), str):
            candidate_message = run.get("final_message")
        parsed = None
        state_for_parse = (agent.get("state") if agent else None) or (run.get("final_state") if run.get("final_state") == "done" else None)
        if state_for_parse == "done" and candidate_message:
            parsed, _issue = agent_results.parse_result(candidate_message, "done")
        item["result_parsed"] = parsed is not None
        item["result_hash"] = agent_results.result_digest(parsed) if parsed else None
        item["result_schema"] = (parsed.get("schema") if parsed else None) or run.get("result_schema") or (item.get("decision") or {}).get("schema")
        decision = item.get("decision") or {}
        fields_map = decision.get("fields") if isinstance(decision.get("fields"), dict) else {}
        artifacts_map = decision.get("artifacts") if isinstance(decision.get("artifacts"), dict) else {}
        if parsed:
            fallback_fields = len(parsed.get("field_proposals") or [])
            fallback_artifacts = len(parsed.get("artifacts") or [])
        else:
            fallback_fields = 0
            fallback_artifacts = 0
        item["fields_total"] = len(fields_map) if fields_map else fallback_fields
        item["artifacts_total"] = len(artifacts_map) if artifacts_map else fallback_artifacts
        item["fields_adopted"] = sum(1 for entry in fields_map.values() if isinstance(entry, dict) and entry.get("status") == "adopted")
        item["fields_conflict"] = sum(1 for entry in fields_map.values() if isinstance(entry, dict) and entry.get("status") == "conflict")
        item["artifacts_adopted"] = sum(1 for entry in artifacts_map.values() if isinstance(entry, dict) and entry.get("status") == "adopted")
        item["fieldsAdopted"] = item["fields_adopted"]
        item["fieldsTotal"] = item["fields_total"]
        item["artifactsAdopted"] = item["artifacts_adopted"]
        item["artifactsTotal"] = item["artifacts_total"]
        kinds = []
        if parsed:
            for artifact in parsed.get("artifacts") or []:
                if artifact.get("kind") and artifact["kind"] not in kinds:
                    kinds.append(artifact["kind"])
        item["artifact_kinds"] = kinds
        item.pop("final_message", None)
        item.pop("last_message", None)
        item.pop("prompt", None)
        item.pop("prompt_body", None)
        item["active"] = (run.get("state") in {"reserved", "worktree_created", "unknown"}
                          or (run.get("state") == "launched" and item.get("live_state") == "working"))
        if orca_error and run.get("state") == "launched" and not agent:
            item["live_error"] = orca_error
        output.append(item)
    if remembered:
        try:
            with locked(directory):
                for run_id, message, state in remembered:
                    target = get_run_record(directory, run_id)
                    if target is not None and not target.get("final_message"):
                        target["final_message"] = message
                        target["final_state"] = state
                        save_run_record(directory, target)
        except Refusal as exc:
            return {"runs": output, "orca_error": orca_error, "collection_error": f"Result collection could not be saved: {exc}"}
    return {"runs": output, "orca_error": orca_error} if orca_error else {"runs": output}


def _snapshot_result(directory, run, live_state, entries):
    messages = [entry.get("text", "") for entry in entries
                if isinstance(entry, dict) and entry.get("kind") == "message" and entry.get("role") == "assistant"
                and isinstance(entry.get("text"), str) and entry.get("text").strip()]
    final_message = messages[-1] if messages else None
    collected_at = timestamp()
    snapshot = {"run_id": run.get("id"), "collected_at": collected_at, "state": live_state, "entries": entries}
    atomic_json(Path(directory) / "results" / (run.get("id") + ".json"), snapshot)
    effective_collected_at = collected_at
    with locked(directory):
        target = get_run_record(directory, run.get("id"))
        if target is not None:
            previous_state = target.get("final_state")
            if final_message:
                target["final_message"] = final_message
            if live_state:
                target["final_state"] = live_state
            if not target.get("result_collected_at") or (
                    live_state in {"done", "failed"} and previous_state not in {"done", "failed"}):
                target["result_collected_at"] = collected_at
            effective_collected_at = target.get("result_collected_at") or collected_at
            save_run_record(directory, target)
    return final_message, effective_collected_at


def get_run_detail(directory, run_id, runner):
    run = get_run_record(directory, run_id)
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
    state = live.get("state") if live["available"] and live.get("state") is not None else run.get("final_state")
    result, issue = parse_run_result(directory, run, detail.get("final_message"), state)
    structured = copy.deepcopy(result) if result else None
    if structured:
        for index, artifact in enumerate(structured.get("artifacts") or []):
            if isinstance(artifact, dict):
                artifact["index"] = index
    detail["structured_result"] = structured
    detail["result_issue"] = issue
    detail["result_hash"] = agent_results.result_digest(result) if result else None
    detail["result_parsed"] = result is not None
    detail["result_schema"] = (result.get("schema") if result else None) or detail.get("result_schema")
    decision = agent_results.normalize_decision(run.get("decision"))
    detail["decision"] = decision
    detail["decision_status"] = (decision or {}).get("status") or "pending"
    detail["adopted_fields"] = agent_results.decision_adopted_fields(decision)
    detail["result_adoptable"] = result is not None and detail["decision_status"] == "pending"
    detail["legacy"] = run.get("dispatch_core") != 3
    try:
        manifest = load_run_artifacts(directory, run) if run.get("id") else None
        detail["adopted_artifacts"] = copy.deepcopy(manifest.get("artifacts", [])) if manifest else []
    except Refusal:
        detail["adopted_artifacts"] = []
    changes = run_changes(directory, run, runner)
    detail["changes"] = changes
    detail["changed_files"] = changes.get("files", [])
    detail["commits"] = changes.get("commits", [])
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
        for key in ("template_id", "template_label", "template_stage", "template_objective", "template_target_field",
                    "target_fields", "expected_artifacts", "base_ref", "base_commit", "result_schema", "prompt_footer"):
            if plan.get(key) is not None:
                values[key] = plan.get(key)
        agent = plan.get("agent") if isinstance(plan.get("agent"), dict) else {}
        if agent.get("model") is not None:
            values["agent_model"] = agent["model"]
        if agent.get("effort") is not None:
            values["agent_effort"] = agent["effort"]
        continuation = plan.get("context", {}).get("continuation")
        if continuation:
            values.update(source_run_id=continuation.get("run_id"), round_goal=continuation.get("round_goal"))
        return {key: value for key, value in values.items() if value is not None and run.get(key) is None}
    except (Refusal, TypeError, KeyError, AttributeError):
        return {}


def _load_plan(directory, run):
    if not valid_plan_id(run.get("plan_id")):
        return None, "Legacy run has no matching frozen plan; the report remains readable but cannot be adopted."
    path = Path(directory) / "plans" / (run["plan_id"] + ".json")
    if not path.is_file():
        return None, "Frozen plan unavailable; the report remains readable but cannot be adopted."
    try:
        envelope = read_json(path)
    except Refusal:
        return None, "Frozen plan is unreadable; saved report remains available but cannot be adopted."
    plan = envelope.get("plan")
    if not isinstance(plan, dict) or envelope.get("hash") != digest(plan):
        return None, "Frozen plan integrity failed; the report cannot be adopted."
    return plan, None


def parse_run_result(directory, run, message=None, state=None):
    """Parse the run's final kanban.result.v2/v1 and add launch-time before text."""
    if run.get("dispatch_core", 0) != 3:
        return None, "Legacy run output is read-only and not adoptable. Start a new run for result adoption."
    plan, plan_issue = _load_plan(directory, run)
    if plan_issue:
        return None, plan_issue
    message = message if message is not None else run.get("final_message")
    state = state if state is not None else run.get("final_state")
    result, issue = agent_results.parse_result(message, state)
    if result is None:
        return None, issue
    launch_task = (plan or {}).get("context", {}).get("task") or {}
    proposals = []
    for proposal in result.get("field_proposals", []):
        enriched = copy.deepcopy(proposal)
        enriched["before"] = agent_results.field_value(launch_task, enriched["field"])
        proposals.append(enriched)
    result = {**result, "field_proposals": proposals}
    if result.get("schema") == agent_results.LEGACY_RESULT_SCHEMA and proposals:
        result["before"] = proposals[0]["before"]
    return result, None


def run_changes(directory, run, runner):
    """Read-only branch/worktree summary for run detail; failures are shown, not fatal."""
    base = run.get("base_commit")
    path = run.get("worktree_path")
    summary = {"files": [], "commits": []}
    if not isinstance(path, str) or not path or not Path(path).is_dir():
        return summary
    try:
        if isinstance(base, str) and re.fullmatch(r"[0-9a-f]{40,64}", base):
            code, out, _ = runner.git(path, "diff", "--numstat", base, "--")
            if code == 0:
                for line in out.splitlines():
                    parts = line.split("\t")
                    if len(parts) == 3:
                        added, removed, name = parts
                        summary["files"].append({"status": "M", "path": name,
                                                 "additions": int(added) if added.isdigit() else None,
                                                 "deletions": int(removed) if removed.isdigit() else None})
            code, log, _ = runner.git(path, "log", "--format=%H%x09%h%x09%s", base + "..HEAD")
            if code == 0:
                for line in log.splitlines():
                    parts = line.split("\t", 2)
                    if len(parts) == 3:
                        summary["commits"].append({"sha": parts[0], "short": parts[1], "subject": parts[2]})
        code, status, _ = runner.git(path, "status", "--porcelain=v1")
        if code == 0:
            listed = {item["path"] for item in summary["files"]}
            for line in status.splitlines():
                if len(line) < 4:
                    continue
                name = line[3:].strip()
                if " -> " in name:
                    name = name.split(" -> ", 1)[1]
                if name in listed:
                    continue
                code_letter = line[:2].strip() or "?"
                summary["files"].append({"status": code_letter, "path": name, "additions": None, "deletions": None})
    except Exception as exc:  # read-only summary must never hide saved output
        summary["error"] = str(exc)
    return summary


def activate_run(directory, run_id, runner):
    """Ask Orca's window to reveal the run's terminal tab or worktree workspace.

    The stored worktree may have been removed after the agent finished. In that case we
    resolve the current worktree from the saved Orca session handle with `agent show`
    before falling back to the original worktree id. Saved output remains available in
    this run's local result snapshot even when no live Orca window can be opened.
    """
    run = get_run_record(directory, run_id)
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
