"""Serve the board and DOM regressions with temporary data, never personal data.

The seeded project ships with the proj_kanban repository, main base branch and pi
Agent already configured so manual Agent launch tests need no settings setup.

Run: .venv/bin/python tests/browser_server.py [--port 12346]
Open /__tests__ for DOM regressions, or / for manual drag-and-drop checks.
"""

import argparse
import json
import re
import subprocess
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import uvicorn
from fastapi.responses import HTMLResponse, Response
from fastapi.staticfiles import StaticFiles

import main


def kanban_repository_root() -> str:
    """Main proj_kanban checkout (the path registered with Orca), even when tests run in a worktree."""
    here = Path(__file__).resolve().parents[1]
    try:
        common = subprocess.check_output(
            ["git", "-C", str(here), "rev-parse", "--path-format=absolute", "--git-common-dir"],
            text=True,
        ).strip()
        root = Path(common).resolve().parent
        if (root / ".git").exists() or (root / ".git").is_file():
            return str(root)
    except (OSError, subprocess.SubprocessError):
        pass
    return str(here)


def default_execution() -> dict:
    return {
        "targets": [{
            "key": "repo_proj_kanban",
            "name": "proj_kanban",
            "aliases": ["proj_kanban", "project board", "kanban"],
            "path": kanban_repository_root(),
            "environment": "local",
            "base_branch": "main",
            "run_instructions": "Run backend tests with .venv/bin/python -m unittest discover -s tests -v and frontend tests with node --test tests/*.test.mjs.",
            "verification": ["Run the documented backend and frontend tests and report actual results"],
            "productive_branches": ["main", "master", "release/*"],
        }],
        "default_target": "repo_proj_kanban",
        "agent": "pi",
        "model": None,
        "effort": None,
    }


def seed():
    checks = {key: "A short answer" for keys in main.CHECK_FIELDS.values() for key in keys}
    checks.update({"class": "decided", "check": "yes", "when": main.today_iso()})
    tasks = [
        {"id": task_id, "title": title, "status": status, "parent_id": None,
         "priority": index % 4, "stress_type": ["challenge", "normal", "wait", "align"][index], "stress_score": [3, 5, 8, 9][index],
         "progress": [60, 40, 20, 0][index],
         "started_at": (date.today() - timedelta(days=5)).isoformat(),
         "deadline": (date.today() + timedelta(days=5)).isoformat(),
         "checks": dict(checks), "action_log": [], "sort_order": index}
        for index, (task_id, title, status) in enumerate([
            ("in_progress", "Native drag regression", "in_progress"),
            ("defining", "Prepare a change", "defining"),
            ("blocked", "Waiting for access", "blocked"),
            ("backlog", "An idea for later", "backlog"),
        ])
    ]
    tasks.append({**tasks[1], "id": "child", "title": "Validate the change", "parent_id": "defining", "priority": 1, "stress_score": 9, "progress": 30})
    return {"settings": dict(main.DEFAULT_SETTINGS), "projects": [
        {"id": "browser", "name": "Isolated browser checks", "tasks": tasks,
         "scenes": [{"id": id, "name": name, "description": ""} for id, name in [("weekly", "Project weekly"), ("technical", "Technical review"), ("business", "Business alignment"), ("one-on-one", "1:1")]],
         "execution": default_execution(),
         "plate": {"closed": False, "entries": [{"task_id": task_id, "active": True} for task_id in ("in_progress", "child")], "reviews": []}},
    ]}


@main.app.get("/__tests__", response_class=HTMLResponse)
def browser_tests():
    version = (Path(__file__).parent / "browser-regressions.mjs").stat().st_mtime_ns
    html = re.sub(
        r'<script type="module" src="/static/js/app\.mjs\?v=[^"]+"></script>',
        f'<script type="module" src="/__tests__/browser-regressions.mjs?v={version}"></script>',
        main.ui_html(),
    )
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


@main.app.get("/__tests__/dispatch-checks", response_class=HTMLResponse)
def dispatch_checks():
    html = re.sub(r'<script type="module" src="/static/js/app\.mjs\?v=[^"]+"></script>',
                  '<script type="module" src="/__tests__/dispatch-browser.mjs"></script>', main.ui_html())
    return HTMLResponse(html, headers={"Cache-Control": "no-store"})


@main.app.middleware("http")
async def stale_module_regression(request, call_next):
    # Deliberately cache a pre-upgrade dependency to exercise the failure that
    # fresh-profile browser checks miss. This exists only on the isolated server.
    if (request.url.path == "/static/js/workflow.mjs"
            and request.headers.get("x-kanban-stale-regression") == "true"):
        return Response("export const legacyCachedWorkflow = true;", media_type="text/javascript",
                        headers={"Cache-Control": "public, max-age=3600"})
    return await call_next(request)


main.app.mount("/__tests__", StaticFiles(directory=Path(__file__).parent), name="browser-tests")


def serve_fixture(directory, port):
    main.DATA_PATH = directory / "data.json"
    main.BACKUP_DIR = directory / "backups"
    main.ai_settings.CONFIG_PATH = directory / "ai-config.json"
    main.ai_prompts.CONFIG_PATH = directory / "prompts" / "task-ai-enrichment.json"
    if not main.DATA_PATH.exists():
        if (directory / "history.json").exists() or (directory / ".pending-transaction.json").exists():
            raise ValueError("Incomplete isolated board store; do not initialize missing data")
        main.DATA_PATH.write_text(json.dumps(seed()), encoding="utf-8")
    uvicorn.run(main.app, host="127.0.0.1", port=port)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=12346)
    parser.add_argument("--data-dir", type=Path, help="Retain an explicitly marked isolated fixture directory across restarts (never a personal checkout)")
    args = parser.parse_args()
    if args.data_dir:
        directory = args.data_dir.resolve()
        temporary_root = Path(tempfile.gettempdir()).resolve()
        marker = directory / ".kanban-browser-fixture"
        if not directory.is_relative_to(temporary_root) or directory == temporary_root or not marker.is_file() or marker.read_text() != "isolated-browser-fixture-v1\n":
            parser.error("--data-dir requires a marked isolated fixture inside the OS temporary directory")
        serve_fixture(directory, args.port)
    else:
        with tempfile.TemporaryDirectory(prefix="kanban-browser-") as temporary:
            serve_fixture(Path(temporary), args.port)
