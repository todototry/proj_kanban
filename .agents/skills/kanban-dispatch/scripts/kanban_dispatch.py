#!/usr/bin/env python3
"""Read-only board planning and explicitly approved local Orca handoffs."""

import argparse
import copy
from contextlib import contextmanager
from datetime import date, datetime, timezone
import errno
import fcntl
import fnmatch
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
import uuid


ROOT = Path(__file__).resolve().parents[4]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import agent_workflow
import orca_dispatch as dispatch_core
import json_store

ALIASES = {"todo": "defining", "doing": "in_progress", "done": "delivering"}
STATUSES = {"backlog", "defining", "in_progress", "blocked", "delivering", "archived"}
COMPLETE = {"delivering", "archived"}
ACTIVE_RUNS = {"reserved", "worktree_created", "launched", "unknown"}
AGREEMENT = ("class", "who", "scope", "deliverable", "criteria")
NAME_LIMIT = 48
NAME_PATTERN = r"[a-z0-9]+(?:-[a-z0-9]+)*"
PLAN_ID_PATTERN = rf"plan-(?:{NAME_PATTERN}-)?[0-9a-f]{{16}}"
ATTENTION_ALIASES = {"normal": "none", "unclear": "clarify", "challenge": "solve", "挑战性": "solve",
                     "wait": "follow_up", "hindrance": "follow_up", "阻碍性": "follow_up", "at-risk": "at_risk"}


Refusal = dispatch_core.Refusal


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


def load_config(path):
    config = read_json(path)
    if not isinstance(config, dict) or config.get("version") != 1 or not isinstance(config.get("projects"), dict):
        raise Refusal("Expected config version 1 with a projects object")
    return config


def load_source_config(path):
    """Page-configured projects do not require a legacy registry file for standard sources."""
    if Path(path).exists():
        return load_config(path)
    if Path(path).expanduser().resolve() != (ROOT / ".kanban-dispatch" / "config.json").resolve():
        raise Refusal("Custom config is missing; provide an existing config or use the board defaults")
    return {"version": 1, "board_file": str(ROOT / "data.json"), "api_url": "http://127.0.0.1:12345", "projects": {}}


def normalize_state(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("projects"), list):
        raise Refusal("Expected board projects array")
    state = copy.deepcopy(raw)
    projects, all_tasks = set(), set()
    for project in state["projects"]:
        if not isinstance(project, dict) or not isinstance(project.get("id"), str) or project["id"] in projects:
            raise Refusal("Invalid or duplicate project ID")
        projects.add(project["id"])
        if not isinstance(project.get("tasks", []), list):
            raise Refusal("Expected project tasks array")
        for task in project.get("tasks", []):
            if not isinstance(task, dict) or not isinstance(task.get("id"), str) or task["id"] in all_tasks:
                raise Refusal("Invalid or duplicate task ID")
            all_tasks.add(task["id"])
            task["status"] = ALIASES.get(task.get("status"), task.get("status", "backlog"))
            if task["status"] not in STATUSES:
                raise Refusal(f"Unknown status on task {task['id']}")
            if not isinstance(task.get("checks", {}), dict):
                raise Refusal(f"Invalid checks on task {task['id']}")
            task.setdefault("checks", {})
            action = task.get("attention_action") if "attention_action" in task else task.get("stress_type", "normal")
            if action not in {"none", "clarify", "align", "solve", "follow_up", "at_risk"}:
                action = ATTENTION_ALIASES.get(action, "at_risk")
            if task.get("delivery_risk") is True:
                action = "at_risk"
            task["attention_action"] = action
            task["attention_note"] = (task.get("attention_note") or "") if "attention_note" in task else (task.get("block_reason") or "")
    return state


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api_base(value):
    parsed = urllib.parse.urlsplit(value or "")
    if (parsed.scheme not in {"http", "https"} or parsed.hostname not in {"127.0.0.1", "localhost", "::1"}
            or parsed.username or parsed.password or parsed.query or parsed.fragment or parsed.path not in {"", "/"}):
        raise Refusal("API URL must be a credential-free loopback HTTP(S) origin")
    try:
        parsed.port
    except ValueError as exc:
        raise Refusal("Invalid API port") from exc
    return value.rstrip("/")


def fetch_json(url):
    # Never route personal board content through system proxy settings.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(urllib.request.Request(url, headers={"Accept": "application/json"}), timeout=5) as response:
        payload = response.read(16 * 1024 * 1024 + 1)
        if len(payload) > 16 * 1024 * 1024:
            raise Refusal("Board API response exceeds 16 MiB")
        try:
            return json.loads(payload)
        except ValueError as exc:
            raise Refusal("Invalid JSON from board API") from exc


def load_board(config, source="auto"):
    warnings = []
    if source != "file":
        base = api_base(config.get("api_url", "http://127.0.0.1:12345"))
        try:
            state = normalize_state(fetch_json(base + "/api/state"))
            workflow = fetch_json(base + "/api/workflow")
            if not isinstance(workflow, dict) or not isinstance(workflow.get("transitions"), dict):
                raise Refusal("Invalid workflow response; do not infer server transition gates")
            return state, workflow, "api", ["Board GETs may create daily backups or persist server migrations."]
        except urllib.error.HTTPError as exc:
            exc.close()
            raise Refusal(f"Board API HTTP {exc.code}; no file fallback (check server/backup failures)") from exc
        except urllib.error.URLError as exc:
            reason = exc.reason
            connection_failure = isinstance(reason, (ConnectionRefusedError, TimeoutError)) or (
                isinstance(reason, OSError) and reason.errno in {errno.ECONNREFUSED, errno.ETIMEDOUT})
            if source == "api" or not connection_failure:
                raise Refusal(f"Board API connection failed: {reason}") from exc
            warnings.append("Board connection unavailable; using the configured file snapshot.")
        except TimeoutError as exc:
            if source == "api":
                raise Refusal("Board API timed out") from exc
            warnings.append("Board API timed out; using the configured file snapshot.")
    path = Path(config.get("board_file", "")).expanduser()
    if not path.is_absolute() or not path.is_file():
        raise Refusal("Configured board_file must be an existing absolute file")
    store = json_store.JsonStore(path)
    if store.journal_path.exists():
        raise Refusal("Pending board/history transaction: use the board API for locked recovery; file mode will not repair personal state")
    raw = read_json(path)
    try:
        if "history_ref" in raw:
            if not store.history_path.is_file():
                raise Refusal("Matching history.json is missing; restore the pair or use the board API")
            json_store.validate_pair(raw, read_json(store.history_path))
        elif store.history_path.exists():
            raise Refusal("Unpaired history.json exists; use the board API or restore a complete pair")
        if store.journal_path.exists():
            raise Refusal("Board/history publication changed during file read; use the board API")
    except json_store.StoreError as exc:
        raise Refusal(str(exc)) from exc
    return normalize_state(raw), None, "file", warnings


def valid_hours(value):
    return isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) and 0 < value <= 24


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


def calendar(value):
    try:
        return date.fromisoformat(value) if isinstance(value, str) else None
    except ValueError:
        return None


def priority(task):
    value = task.get("priority", 2)
    return value if type(value) is int and 0 <= value <= 3 else 2


def effective_config(state, local_config):
    """An explicit saved Project config (including empty) replaces all old project mappings."""
    config = copy.deepcopy(local_config)
    for project in state["projects"]:
        if "execution" not in project:
            continue
        execution = project["execution"]
        if not isinstance(execution, dict) or not isinstance(execution.get("targets"), list):
            raise Refusal(f"Invalid saved execution configuration on project {project['id']}; no legacy fallback")
        binding = copy.deepcopy(execution)
        for target in binding["targets"]:
            if not isinstance(target, dict) or not target.get("key") or not target.get("path"):
                raise Refusal("Invalid saved repository association; review Project settings")
            # Saving the Project page is the association confirmation. It is not launch approval.
            target["confirmed"] = True
        binding["task_overrides"] = {}  # Round-two Task overrides are not yet provided; never revive old routing.
        binding["binding_source"] = "project"
        config["projects"][project["id"]] = binding
    return config


def repo_tokens(target):
    return [str(value) for value in [target.get("key"), target.get("name"), *target.get("aliases", [])] if value]


def task_repo_matches(targets, task):
    text = "\n".join(str(task.get(key) or "") for key in ("title", "description"))
    matches = []
    for target in targets:
        # Internal identities are explicit selectors, not words to infer from task prose.
        tokens = [value for value in [target.get("name"), *target.get("aliases", [])] if value]
        if any(re.search(r"(?<!\w)" + re.escape(token) + r"(?!\w)", text, re.IGNORECASE) for token in tokens):
            matches.append(target)
    return matches


def select_target(config, project_id, task_id, key=None, task=None):
    binding = config["projects"].get(project_id, {})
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
        raise Refusal("Round one supports local Orca targets only; remote target refused")
    path = Path(target.get("path", "")).expanduser()
    if not path.is_absolute() or not path.is_dir():
        raise Refusal("Repo path must be an existing absolute directory")
    target["path"] = str(path.resolve())
    target["environment"] = "local"
    target["selection"] = selection
    return target, binding, override


def analyze(state, config, day=None):
    config = effective_config(state, config)
    day = day or date.today()
    rows, allocated, unallocated = [], 0.0, 0
    for project in state["projects"]:
        entries = today_entries(project)
        for entry in entries.values():
            if valid_hours(entry.get("bandwidth")):
                allocated += entry["bandwidth"]
            else:
                unallocated += 1
        for task in project.get("tasks", []):
            complete = task["status"] in COMPLETE
            due = calendar(task.get("deadline"))
            followup = calendar(task.get("checks", {}).get("when"))
            reasons = []
            if task["id"] in entries:
                reasons.append("today")
            if not complete:
                if priority(task) <= 1:
                    reasons.append("very_high" if priority(task) == 0 else "high")
                if task["status"] == "blocked":
                    reasons.append("blocked")
                if task.get("attention_action") == "at_risk":
                    reasons.append("at_risk")
                if due and (due - day).days <= 3:
                    reasons.append("overdue" if due < day else "due_soon")
            if not reasons:
                continue
            mapping_error, target = None, None
            binding = config["projects"].get(project["id"], {})
            try:
                target, _, _ = select_target(config, project["id"], task["id"], task=task)
            except Refusal as exc:
                mapping_error = str(exc)
            issues = dispatch_core.task_hints(task)
            action = "review_delivery" if complete else "launch"
            rows.append({
                "project_id": project["id"], "project": project.get("name", project["id"]),
                "task_id": task["id"], "title": task.get("title", ""), "status": task["status"],
                "description": task.get("description", ""), "parent_id": task.get("parent_id"),
                "priority": priority(task), "reasons": reasons, "action": action,
                "deadline": task.get("deadline"), "follow_up": task.get("checks", {}).get("when"),
                "bandwidth": entries.get(task["id"], {}).get("bandwidth"),
                "estimate_hours": task.get("estimate_hours"), "attention_action": task.get("attention_action"),
                "attention_note": task.get("attention_note", ""), "checks": task.get("checks", {}),
                "target": target, "mapping_error": mapping_error, "task_hints": issues,
                "mapping_source": binding.get("binding_source", "legacy-local"),
                "repo_candidates": [{key: candidate.get(key) for key in ("key", "name", "aliases", "path", "environment", "confirmed")}
                                    for candidate in binding.get("targets", [])],
                "can_prepare": not mapping_error,
                "_sort": (0 if "today" in reasons else 1, 0 if followup and followup <= day and task["status"] == "blocked" else 1,
                          0 if due and due <= day and not complete else 1, priority(task),
                          due.isoformat() if due else "9999", project["id"], task["id"]),
            })
    rows.sort(key=lambda item: item["_sort"])
    for row in rows:
        del row["_sort"]
    capacity = state.get("settings", {}).get("daily_bandwidth", 6.0)
    if not valid_hours(capacity):
        capacity = 6.0
    allocated = round(allocated, 10)
    return {"day": day.isoformat(), "capacity": capacity, "allocated": allocated,
            "remaining": round(capacity - allocated, 10), "unallocated_entries": unallocated,
            "over_capacity": allocated > capacity + 1e-9, "tasks": rows,
            "projects": [{"id": p["id"], "name": p.get("name"), "task_count": len(p.get("tasks", []))} for p in state["projects"]]}


def task_context(state, project_id, task_id):
    project = next((p for p in state["projects"] if p["id"] == project_id), None)
    if not project:
        raise Refusal("Project no longer exists")
    task = next((t for t in project.get("tasks", []) if t["id"] == task_id), None)
    if not task:
        raise Refusal("Task no longer exists in the selected project")
    # Do not copy arbitrary history, stakeholder catalogs, siblings or the entire board.
    fields = ("id", "title", "description", "status", "priority", "parent_id", "checks", "attention_action",
              "attention_note", "deadline", "started_at", "estimate_hours", "ticket_url", "progress")
    snapshot = {key: task.get(key) for key in fields}
    relatives = [t for t in project.get("tasks", []) if t["id"] == task.get("parent_id") or t.get("parent_id") == task_id]
    family = [{key: t.get(key) for key in ("id", "title", "status", "parent_id", "checks")} for t in relatives]
    return {"project_id": project_id, "project": project.get("name", project_id), "task": snapshot,
            "family": family, "today": today_entries(project).get(task_id)}


def resolve_orca():
    if os.environ.get("ORCA_CLI_COMMAND"):
        return os.environ["ORCA_CLI_COMMAND"]
    if os.environ.get("ORCA_DEV_REPO_ROOT"):
        return "orca-dev"
    return "orca-ide" if sys.platform.startswith("linux") else "orca"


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


def require_git_root(path, runner):
    code, root, _ = runner.git(path, "rev-parse", "--show-toplevel")
    if code or Path(root).resolve() != Path(path).resolve():
        raise Refusal("Target must be the exact Git repository root")


def agent_choice(binding, runner):
    agents = result_of(runner.orca("agent", "installed")).get("agents", [])
    wanted = binding.get("agent")
    matches = [a for a in agents if a.get("id") == wanted] if wanted else [a for a in agents if a.get("default")]
    if len(matches) != 1:
        raise Refusal("Select one installed Agent or configure an unambiguous Orca default")
    if binding.get("effort") and not binding.get("model"):
        raise Refusal("Agent effort requires an explicit model")
    return {"id": matches[0]["id"], "model": binding.get("model"), "effort": binding.get("effort")}


def plan_name(title, name=None):
    """Keep human meaning in names without treating task text as paths or shell code."""
    if name is not None:
        if not isinstance(name, str) or len(name) > NAME_LIMIT or not re.fullmatch(NAME_PATTERN, name):
            raise Refusal("Plan --name must be 1..48 lowercase ASCII letters/digits separated by single hyphens")
        return name
    slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
    if len(slug) > NAME_LIMIT:
        prefix = slug[:NAME_LIMIT]
        slug = prefix.rsplit("-", 1)[0] if "-" in prefix and slug[NAME_LIMIT] != "-" else prefix.rstrip("-")
    if not slug:
        raise Refusal("Task title has no ASCII name; provide a meaningful English --name (the task title is preserved)")
    return slug


def valid_plan_id(value):
    # Accept legacy opaque IDs too, without accepting path traversal or unbounded names.
    return len(value) <= NAME_LIMIT + len("plan--") + 16 and re.fullmatch(PLAN_ID_PATTERN, value) is not None


def worktree_destination(target, name, runner):
    """Require an ignored direct child of the approved repo, never a redirected directory."""
    root = Path(target["path"]).resolve()
    parent = root / ".worktrees"
    if not re.fullmatch(NAME_PATTERN, name):
        raise Refusal("Invalid worktree name")
    path = parent / name
    if parent.resolve() != parent or path.resolve() != path:
        raise Refusal("Worktree destination must not be redirected by symlinks")
    if os.path.lexists(path):
        raise Refusal("Worktree destination already exists; do not overwrite or retry blindly")
    code, _, _ = runner.git(root, "check-ignore", "--quiet", "--", str(path))
    if code:
        raise Refusal("The target repository must ignore .worktrees/ before preparation or dispatch")
    return str(path)


def default_base(target, runner):
    # New plans use the skill's default base, not configured/current feature branches.
    # Existing approved envelopes retain their frozen commits at dispatch; no config edits/fetch.
    for ref in ("refs/remotes/origin/HEAD", "refs/heads/main", "refs/heads/master"):
        code, commit, _ = runner.git(target["path"], "rev-parse", "--verify", ref + "^{commit}")
        if code == 0 and re.fullmatch(r"[0-9a-f]{40,64}", commit):
            return ref, commit
    raise Refusal("Cannot resolve a local default base (origin/HEAD, main or master); do not infer a feature base")


def prepare(state, config, project_id, task_id, key=None, source="file", runner=None,
            name=None, directory=None, prompt_body=None, template_id=None, prompt=None):
    """Shared dispatch preparation; templates are prompt starters only, not modes."""
    actual_project, _ = dispatch_core.find_task(state, task_id)
    if actual_project["id"] != project_id:
        raise Refusal("Task is not in the selected project")
    directory = directory or Path(config.get("board_file", ROOT / "data.json")).parent / ".kanban-dispatch"
    chosen_prompt = prompt if prompt is not None else prompt_body
    return dispatch_core.prepare_plan(state, config, directory, task_id, {
        "repo": key, "name": name, "template_id": template_id,
        "prompt": chosen_prompt, "board_source": source,
    }, runner)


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
        # New branches must have no upstream at all. In particular productive bindings must be removed immediately.
        for key in ("remote", "merge"):
            unset_code, _, _ = runner.git(path, "config", "--unset-all", f"branch.{branch}.{key}")
            if unset_code not in {0, 5}:
                raise Refusal("Could not remove the new branch's upstream configuration")
        code, upstream, error = runner.git(path, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}")
    if code == 0 or "no upstream configured" not in error:
        raise Refusal("Cannot prove the new feature branch has no upstream; Agent not launched")
    return branch


def dispatch(plan, config, state, directory, runner):
    if plan.get("dispatch_core") == 3:
        return dispatch_core.dispatch_plan(plan["id"], state, config, directory, runner)
    raise Refusal("Historical plan format is read-only; prepare a new plan")


def record_result(directory, run_id, result, confirmed):
    if not confirmed:
        raise Refusal("Reconcile the worker and explicitly confirm it ended before recording a final result")
    if (not isinstance(result, dict) or result.get("outcome") not in {"success", "blocked", "failed"}
            or not isinstance(result.get("summary"), str) or not result["summary"].strip()
            or not isinstance(result.get("evidence"), str) or not result["evidence"].strip()):
        raise Refusal("Result requires outcome, nonempty summary and end-of-worker evidence")
    with locked(directory):
        ledger = load_ledger(directory)
        run = next((r for r in ledger["runs"] if r["id"] == run_id), None)
        if not run:
            raise Refusal("Unknown ledger run")
        if run.get("state") == "reported":
            raise Refusal("Result already recorded; preserve the existing record")
        run.update(state="reported", result={key: result[key] for key in ("outcome", "summary", "tests", "blockers", "evidence") if key in result},
                   ended_attested=True, updated_at=timestamp())
        atomic_json(Path(directory) / "ledger.json", ledger)
        return run


def require_legacy_binding_editable(config, project_id):
    state, _, _, _ = load_board(config, "file")
    project = next((project for project in state["projects"] if project["id"] == project_id), None)
    if project is not None and "execution" in project:
        raise Refusal("This project uses saved Project settings. Edit repositories in the board; legacy bindings cannot override them.")


def read_prompt_file(path):
    if path is None:
        return None
    if any(part in {".git", ".ssh", ".aws"} or part.startswith(".env") for part in Path(path).parts):
        raise Refusal("Prompt file cannot be a credential or Git-internal file")
    try:
        with Path(path).open("rb") as stream:
            payload = stream.read(100_001)
        if len(payload) > 100_000:
            raise Refusal("Prompt exceeds 100 KB")
        return payload.decode("utf-8")
    except (OSError, UnicodeError) as exc:
        raise Refusal("Cannot read UTF-8 Prompt file") from exc


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / ".kanban-dispatch" / "config.json")
    commands = parser.add_subparsers(dest="command", required=True)
    init = commands.add_parser("init", help="Create local empty project bindings without overwriting")
    init.add_argument("--board-file", type=Path, default=ROOT / "data.json")
    init.add_argument("--api-url", default="http://127.0.0.1:12345")
    for name in ("analyze", "prepare"):
        command = commands.add_parser(name)
        command.add_argument("--source", choices=("auto", "api", "file"), default="auto")
        if name == "prepare":
            command.add_argument("--project", required=True)
            command.add_argument("--task", required=True)
            command.add_argument("--repo")
            command.add_argument("--name", help="Meaningful short name, e.g. cps-case-routing-analysis (lowercase kebab-case, max 48 chars)")
            command.add_argument("--template-id", help="Optional global prompt template id; only prefills the editable Prompt")
            command.add_argument("--prompt-file", type=Path, help="UTF-8 complete Prompt body; the server appends the fixed footer")
    discover = commands.add_parser("discover", help="Print redacted, paginated local Orca Git repository identities")
    discover.add_argument("--query", default="")
    discover.add_argument("--limit", type=int, default=10)
    discover.add_argument("--offset", type=int, default=0)
    bind = commands.add_parser("bind")
    bind.add_argument("--project", required=True)
    bind.add_argument("--key", required=True)
    bind.add_argument("--repo-path", required=True, type=Path)
    bind.add_argument("--confirmed", action="store_true")
    bind.add_argument("--default", action="store_true")
    confirm = commands.add_parser("confirm-target", help="Explicitly confirm an existing candidate without changing its path")
    confirm.add_argument("--project", required=True)
    confirm.add_argument("--key", required=True)
    confirm.add_argument("--default", action="store_true")
    execute = commands.add_parser("dispatch")
    execute.add_argument("--source", choices=("auto", "api", "file"), default="auto")
    execute.add_argument("--approve", required=True, help="Explicit approval of the exact prepared plan ID")
    commands.add_parser("ledger")
    report = commands.add_parser("record-result")
    report.add_argument("--run", required=True)
    report.add_argument("--result-file", required=True, type=Path)
    report.add_argument("--confirm-ended", action="store_true")
    args = parser.parse_args(argv)
    directory = args.config.expanduser().resolve().parent
    try:
        if args.command == "init":
            with locked(directory):
                if args.config.exists():
                    raise Refusal("Config exists; refusing to overwrite personal bindings")
                board = args.board_file.expanduser().resolve()
                state = normalize_state(read_json(board))
                config = {"version": 1, "board_file": str(board), "api_url": api_base(args.api_url),
                          "projects": {p["id"]: {"label": p.get("name"), "targets": [], "task_overrides": {}, "agent": None} for p in state["projects"]}}
                atomic_json(args.config, config)
                output = {"config": str(args.config.resolve()), "projects": list(config["projects"]), "launched": False}
        elif args.command == "discover":
            if not 1 <= args.limit <= 100 or args.offset < 0:
                raise Refusal("Discovery requires limit 1..100 and nonnegative offset")
            repos = [r for r in repositories(Runner()) if args.query.casefold() in ((r.get("name") or "") + " " + (r.get("path") or "")).casefold()]
            end = args.offset + args.limit
            output = {"repos": repos[args.offset:end], "total": len(repos), "next_offset": end if end < len(repos) else None}
        elif args.command == "ledger":
            output = load_ledger(directory)
        elif args.command == "record-result":
            output = record_result(directory, args.run, read_json(args.result_file), args.confirm_ended)
        elif args.command == "confirm-target":
            with locked(directory):
                config = load_config(args.config)
                require_legacy_binding_editable(config, args.project)
                binding = config["projects"].get(args.project, {})
                targets = [t for t in binding.get("targets", []) if t.get("key") == args.key]
                if len(targets) != 1:
                    raise Refusal("Select a unique existing candidate target")
                target = targets[0]
                if target.get("environment", "local") != "local":
                    raise Refusal("Round one cannot confirm a remote target")
                path = Path(target.get("path", "")).expanduser()
                if not path.is_absolute():
                    raise Refusal("Candidate requires an absolute repo path")
                require_git_root(path, Runner())
                target["confirmed"] = True
                if args.default:
                    binding["default_target"] = args.key
                atomic_json(args.config, config)
                output = target
        elif args.command == "bind":
            if not re.fullmatch(r"[A-Za-z0-9_.-]+", args.key):
                raise Refusal("Repo key must contain only letters, digits, dot, underscore or hyphen")
            if not args.repo_path.expanduser().is_absolute():
                raise Refusal("Binding requires an absolute repo path")
            path = args.repo_path.expanduser().resolve()
            require_git_root(path, Runner())
            with locked(directory):
                config = load_config(args.config)
                require_legacy_binding_editable(config, args.project)
                if args.project not in config["projects"]:
                    raise Refusal("Project ID is not registered in this config")
                binding = config["projects"][args.project]
                matches = [t for t in binding["targets"] if t["key"] == args.key]
                if matches:
                    raise Refusal("Target key exists; review/edit local config rather than overwrite a binding")
                target = {"key": args.key, "path": str(path), "environment": "local", "confirmed": args.confirmed,
                          "verification": [], "productive_branches": []}
                binding["targets"].append(target)
                if args.default:
                    binding["default_target"] = args.key
                atomic_json(args.config, config)
                output = target
        else:
            if args.command == "dispatch" and not dispatch_core.valid_plan_id(args.approve):
                raise Refusal("Invalid plan ID")
            config = load_source_config(args.config)
            if args.command == "dispatch":
                envelope = read_json(directory / "plans" / (args.approve + ".json"))
                plan = envelope["plan"]
                if envelope.get("hash") != digest(plan) or plan.get("id") != args.approve:
                    raise Refusal("Prepared plan was modified; prepare again")
                state, _, _, _ = load_board(config, plan.get("board_source", args.source) if plan.get("source") == "board" else plan["source"])
                output = dispatch(plan, config, state, directory, Runner())
            else:
                state, workflow, source, warnings = load_board(config, args.source)
                if args.command == "analyze":
                    output = analyze(state, config)
                    output.update(source=source, warnings=warnings, workflow_available=workflow is not None)
                else:
                    prompt_text = read_prompt_file(args.prompt_file) if args.prompt_file else None
                    plan = prepare(state, config, args.project, args.task, args.repo, source, Runner(), name=args.name,
                                   directory=directory, template_id=args.template_id, prompt=prompt_text)
                    atomic_json(directory / "plans" / (plan["id"] + ".json"), {"hash": digest(plan), "plan": plan})
                    output = {"plan": plan, "warnings": warnings, "approved": False, "launched": False}
        print(json.dumps(output, ensure_ascii=False, indent=2))
        return 0
    except (Refusal, KeyError, TypeError, ValueError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
