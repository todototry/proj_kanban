"""Lossless explicit migration and event collection for the readable split store."""
from __future__ import annotations

import copy
import hashlib
import json
from collections import Counter
from uuid import NAMESPACE_URL, uuid5

import history_store as events
import json_store


def legacy_id(store_id, source, value):
    raw = json.dumps(value, sort_keys=True, ensure_ascii=False, allow_nan=False)
    return f"event_{uuid5(NAMESPACE_URL, f'{store_id}/{source}/{raw}').hex}"


def migrate(original, normalize=None):
    """Pure preparation: every original source position remains identifiable."""
    json_store.validate_state(original)
    if "history_ref" in original:
        raise ValueError("This board is already split; validate the matching history instead")
    data = copy.deepcopy(original)
    seed = hashlib.sha256(json_store.encode(original)).hexdigest()
    history = events.empty_history(f"board_{uuid5(NAMESPACE_URL, seed).hex}")
    report = {"action_rows": 0, "legacy_shifts": 0, "today_entries": 0, "bandwidth_rows": 0, "reviews": 0, "cares_rows": 0}
    cares_key = "cares_history" if "cares_history" in data else "focus_history"
    cares_history = data.get(cares_key, [])
    if cares_history is None:
        cares_history = []
    if not isinstance(cares_history, list) or any(not isinstance(row, dict) for row in cares_history):
        raise ValueError("Invalid legacy cares history; nothing was migrated")
    for fi in reversed(range(len(cares_history))):
        raw_row = cares_history[fi]
        source = f"{cares_key}/{fi}"
        before_value = raw_row.get("origin_state", "")
        after_value = raw_row.get("new_state", "")
        before_value = "" if before_value is None else str(before_value)
        after_value = "" if after_value is None else str(after_value)
        metadata = {"legacy_source": source, "legacy_row": copy.deepcopy(raw_row)}
        if raw_row.get("cares_cleared") or raw_row.get("focus_cleared") or (before_value and not after_value):
            metadata["cares_cleared"] = True
        events.append_event(history, entity_type=events.CARES_ENTITY_TYPE, entity_id=events.CARES_ENTITY_ID,
                            project_id=events.CARES_PROJECT_ID, entity_title="Global cares note",
                            event_type="cares_changed", payload={"field": "Cares", "before": before_value, "after": after_value},
                            when=raw_row.get("timestamp") or raw_row.get("occurred_at"), metadata=metadata,
                            event_id=legacy_id(history["store_id"], source, raw_row))
        report["cares_rows"] += 1
    for pi, project in enumerate(data["projects"]):
        project_id = project["id"]
        for kind, items in [("task", project.get("tasks", [])), ("milestone", project.get("milestones", []))]:
            for ei, item in enumerate(items):
                rows = item.get("action_log", [])
                if not isinstance(rows, list) or any(not isinstance(row, dict) for row in rows):
                    raise ValueError("Invalid legacy action history; nothing was migrated")
                for ri in reversed(range(len(rows))):
                    source = f"projects/{pi}/{kind}/{ei}/action_log/{ri}"
                    raw_row = rows[ri]
                    if isinstance(raw_row, dict) and raw_row.get("_history_event") == "artifact_adopted":
                        artifact_payload = raw_row.get("payload") if isinstance(raw_row.get("payload"), dict) else {}
                        metadata = {key: copy.deepcopy(value) for key, value in raw_row.items()
                                    if key not in {"payload", "_history_event", "field_name", "origin_state", "new_state"}}
                        metadata.update({"legacy_source": source, "legacy_row": copy.deepcopy(raw_row)})
                        artifact_event = events.event(
                            history, entity_type=kind, entity_id=item["id"], project_id=project_id,
                            entity_title=project.get("name"), event_type="artifact_adopted",
                            payload=artifact_payload, when=raw_row.get("timestamp"), metadata=metadata,
                            event_id=legacy_id(history["store_id"], source, raw_row),
                        )
                        if any(existing["id"] == artifact_event["id"] for existing in history["events"]):
                            raise ValueError("Duplicate history event identity")
                        history["events"].append(artifact_event)
                    else:
                        row = events.legacy_event(history, raw_row, entity_type=kind, entity_id=item["id"],
                                                  project_id=project_id, entity_title=item.get("title"), source=source)
                        history["events"].append(row)
                    report["action_rows"] += 1
                for key in ("agreement_shifts", "scope_shifts"):
                    shifts = item.get(key, [])
                    if not isinstance(shifts, list) or any(not isinstance(shift, dict) for shift in shifts):
                        raise ValueError("Invalid legacy agreement history")
                    for si in reversed(range(len(shifts))):
                        shift = shifts[si]
                        source = f"projects/{pi}/{kind}/{ei}/{key}/{si}"
                        note = shift.get("note") or "\n".join(filter(None, [shift.get("change"), shift.get("resolution"), shift.get("trade"), shift.get("confirm")]))
                        events.append_event(history, entity_type=kind, entity_id=item["id"], project_id=project_id,
                                            entity_title=item.get("title"), event_type="alignment_recorded",
                                            payload={"field": "Agreement alignment", "before": "", "after": note or "Reviewed without a note."},
                                            when=shift.get("recorded_at") or shift.get("confirmed_at") or shift.get("at"),
                                            metadata={"legacy_source": source, "legacy_shift": shift,
                                                      **({"agreement_id": shift["id"]} if shift.get("id") else {})},
                                            event_id=legacy_id(history["store_id"], source, shift))
                        report["legacy_shifts"] += 1
        plate = project.get("plate") or {}
        if not isinstance(plate, dict):
            raise ValueError("Invalid legacy Today state")
        tasks = {task["id"]: task for task in project.get("tasks", [])}
        for i in reversed(range(len(plate.get("entries", [])))):
            entry = plate["entries"][i]
            if not isinstance(entry, dict) or not isinstance(entry.get("task_id"), str):
                raise ValueError("Invalid legacy Today entry")
            source = f"projects/{pi}/plate/entries/{i}"
            entry.setdefault("id", f"entry_{uuid5(NAMESPACE_URL, history['store_id'] + source).hex}")
            title = tasks.get(entry["task_id"], {}).get("title")
            payload = {"entry": {key: value for key, value in entry.items() if key != "bandwidth_log"}, "task_id": entry["task_id"]}
            events.append_event(history, entity_type="today_entry", entity_id=entry["id"], project_id=project_id,
                                entity_title=title, event_type="today_entered", payload=payload, when=entry.get("at"),
                                metadata={"legacy_source": source, "legacy_entry": copy.deepcopy(original["projects"][pi]["plate"]["entries"][i])},
                                event_id=legacy_id(history["store_id"], source, entry))
            report["today_entries"] += 1
            for bi, row in reversed(list(enumerate(entry.get("bandwidth_log", [])))):
                events.append_event(history, entity_type="today_entry", entity_id=entry["id"], project_id=project_id,
                                    entity_title=title, event_type="bandwidth_changed",
                                    payload={"task_id": entry["task_id"], "field": "bandwidth", "before": row.get("origin"), "after": row.get("new")}, when=row.get("at"),
                                    metadata={"legacy_source": f"{source}/bandwidth_log/{bi}", "legacy_row": row},
                                    event_id=legacy_id(history["store_id"], f"{source}/bandwidth_log/{bi}", row))
                report["bandwidth_rows"] += 1
            if not entry.get("active"):
                events.append_event(history, entity_type="today_entry", entity_id=entry["id"], project_id=project_id,
                                    entity_title=title, event_type="today_left", payload=payload, when=entry.get("left_at"),
                                    metadata={"legacy_source": source + "/left"}, event_id=legacy_id(history["store_id"], source + "/left", entry))
        for i, review in reversed(list(enumerate(plate.get("reviews", [])))):
            source = f"projects/{pi}/plate/reviews/{i}"
            events.append_event(history, entity_type="project", entity_id=project_id, project_id=project_id,
                                entity_title=project.get("name"), event_type="today_reviewed", payload=review,
                                when=review.get("at"), metadata={"legacy_source": source},
                                event_id=legacy_id(history["store_id"], source, review))
            report["reviews"] += 1
    if normalize:
        pre_normalized = copy.deepcopy(data)
        normalize(data)
        def fingerprint(row):
            row = copy.deepcopy(row)
            if row.get("field_name") == "status":
                for key in ("origin_state", "new_state"):
                    row[key] = {"todo": "defining", "doing": "in_progress", "done": "delivering"}.get(row.get(key), row.get(key))
            return json.dumps(row, ensure_ascii=False, sort_keys=True)
        report["migration_rows"] = 0
        for pi, project in enumerate(data["projects"]):
            for kind, key in [("task", "tasks"), ("milestone", "milestones")]:
                for ei, item in enumerate(project.get(key, [])):
                    previous = pre_normalized["projects"][pi].get(key, [])[ei]
                    known = Counter(fingerprint(row) for row in previous.get("action_log", []))
                    for ri, row in reversed(list(enumerate(item.get("action_log", [])))):
                        signature = fingerprint(row)
                        if known[signature]:
                            known[signature] -= 1
                            continue
                        # The explicit legacy shift event already retains this reflection.
                        if row.get("field_name") in events.ALIGNMENT_FIELDS and (previous.get("agreement_shifts") or previous.get("scope_shifts")):
                            continue
                        migrated = events.legacy_event(history, row, entity_type=kind, entity_id=item["id"],
                                                      entity_title=item.get("title"), project_id=project["id"],
                                                      source=f"projects/{pi}/{kind}/{ei}/migration/{ri}")
                        migrated["metadata"]["migration_generated"] = True
                        history["events"].append(migrated)
                        report["migration_rows"] += 1
    for project in data["projects"]:
        for task in project.get("tasks", []):
            events.prepare_operational_state(task)
        for item in [*project.get("tasks", []), *project.get("milestones", [])]:
            for key in ("action_log", "agreement_shifts", "scope_shifts"):
                item.pop(key, None)
        plate = project.setdefault("plate", {"entries": []})
        plate.pop("closed", None)
        plate["entries"] = [{key: value for key, value in entry.items() if key != "bandwidth_log"}
                            for entry in plate.get("entries", []) if entry.get("active")]
        plate.pop("reviews", None)
    data.pop("focus_history", None)
    data.pop("cares_history", None)
    data["history_ref"] = json_store.history_reference(history)
    json_store.validate_pair(data, history)
    report["events"] = len(history["events"])
    report["store_id"] = history["store_id"]
    return data, history, report


def current_entries(data):
    return {entry["id"]: (project["id"], entry) for project in data["projects"]
            for entry in (project.get("plate") or {}).get("entries", []) if entry.get("active")}


def collect(data, history, before, when, request_id=None, request_fingerprint=None):
    """Publish transaction staging rows/Today changes as events, then strip them."""
    original_count = len(history["events"])
    old_tasks = {task["id"]: task for project in before["projects"] for task in project.get("tasks", [])}
    old_entities = {(kind, item["id"]): (project["id"], item) for project in before["projects"]
                    for kind, items in [("task", project.get("tasks", [])), ("milestone", project.get("milestones", []))] for item in items}
    new_entities = set()
    for project in data["projects"]:
        for kind, items in [("task", project.get("tasks", [])), ("milestone", project.get("milestones", []))]:
            for item in items:
                item.pop("_history_staging", None)
                new_entities.add((kind, item["id"]))
                if kind == "task" and "history_summary" not in item:
                    events.prepare_operational_state(item)
                if kind == "task":
                    old = old_tasks.get(item["id"], {})
                    if item.get("status") in events.NORMAL_STAGES:
                        item["resume_stage"] = item["status"]
                    elif old.get("status") in events.NORMAL_STAGES:
                        item["resume_stage"] = old["status"]
                for row in reversed(item.pop("action_log", [])):
                    typed = row.pop("_typed_values", None)
                    stamp = row.pop("_occurred_at", when)
                    if row.get("_history_event") == "artifact_adopted":
                        payload = row.get("payload") if isinstance(row.get("payload"), dict) else {}
                        metadata = {key: value for key, value in row.items()
                                    if key not in {"field_name", "origin_state", "new_state", "timestamp",
                                                   "_history_event", "payload"}}
                        events.append_event(history, entity_type=kind, entity_id=item["id"], project_id=project["id"],
                                            entity_title=project.get("name"), event_type="artifact_adopted",
                                            payload=payload, when=stamp, metadata=metadata)
                        continue
                    row.pop("_history_event", None)
                    field = row["field_name"]
                    events.append_event(history, entity_type=kind, entity_id=item["id"], project_id=project["id"],
                                        entity_title=item.get("title"), event_type="alignment_recorded" if field in events.ALIGNMENT_FIELDS else "field_changed",
                                        payload={"field": field, "before": typed[0] if typed else row["origin_state"], "after": typed[1] if typed else row["new_state"]},
                                        when=stamp, metadata={key: value for key, value in row.items() if key not in {"field_name", "origin_state", "new_state", "timestamp"}})
        plate = project.get("plate") or {}
        for review in reversed(plate.pop("reviews", [])):
            events.append_event(history, entity_type="project", entity_id=project["id"], project_id=project["id"], entity_title=project.get("name"),
                                event_type="today_reviewed", payload=review, when=when)
    for key in sorted(old_entities.keys() - new_entities):
        project_id, item = old_entities[key]
        events.append_event(history, entity_type=key[0], entity_id=key[1], project_id=project_id, entity_title=item.get("title"),
                            event_type="entity_deleted", payload={"title": item.get("title")}, when=when)
    old_entries, new_entries = current_entries(before), current_entries(data)
    for entry_id in sorted(old_entries.keys() | new_entries.keys()):
        old_project, old = old_entries.get(entry_id, (None, None))
        new_project, new = new_entries.get(entry_id, (None, None))
        project_id = new_project or old_project
        entry = new or old
        task = old_tasks.get(entry["task_id"], {})
        base = dict(entity_type="today_entry", entity_id=entry_id, project_id=project_id,
                    entity_title=task.get("title"), when=when)
        snapshot = {key: value for key, value in entry.items() if key != "bandwidth_log"}
        if old is None or new is None or old_project != new_project:
            event_type = "today_entered" if old is None else "today_left" if new is None else "today_transferred"
            events.append_event(history, **base, event_type=event_type,
                                payload={"task_id": entry["task_id"], "entry": snapshot, "from_project_id": old_project, "to_project_id": new_project})
        elif old.get("bandwidth") != new.get("bandwidth"):
            events.append_event(history, **base, event_type="bandwidth_changed",
                                payload={"task_id": entry["task_id"], "field": "bandwidth", "before": old.get("bandwidth"), "after": new.get("bandwidth")})
    for project in data["projects"]:
        plate = project.get("plate") or {}
        plate.pop("closed", None)
        plate["entries"] = [{key: value for key, value in entry.items() if key != "bandwidth_log"}
                            for entry in plate.get("entries", []) if entry.get("active")]
        plate.pop("reviews", None)
    old_cares = before.get("cares") if isinstance(before.get("cares"), dict) else {}
    new_cares = data.get("cares") if isinstance(data.get("cares"), dict) else {}
    old_text = old_cares.get("text") if isinstance(old_cares.get("text"), str) else ""
    new_text = new_cares.get("text") if isinstance(new_cares.get("text"), str) else ""
    if old_text != new_text:
        events.append_event(history, entity_type=events.CARES_ENTITY_TYPE, entity_id=events.CARES_ENTITY_ID,
                            project_id=events.CARES_PROJECT_ID, entity_title="Global cares note",
                            event_type="cares_changed", payload={"field": "Cares", "before": old_text, "after": new_text},
                            when=when, metadata={"cares_cleared": bool(old_text and not new_text)})
    data.pop("focus_history", None)
    data.pop("cares_history", None)
    history["revision"] += 1
    if request_id:
        for row in history["events"][original_count:]:
            row["metadata"]["request_id"] = request_id
            row["metadata"]["request_fingerprint"] = request_fingerprint
    data["history_ref"] = json_store.history_reference(history)
    return data, history


def audit(original, history):
    """Verify exact source coverage before accepting the cutover, not just counts."""
    sources = {row["metadata"]["legacy_source"]: row for row in history["events"] if "legacy_source" in row["metadata"]}
    verified = 0
    def verify(source, value, kind):
        nonlocal verified
        row = sources.get(source)
        actual = row["payload"] if kind == "payload" and row else row["metadata"].get(kind) if row else None
        if actual != value:
            raise ValueError(f"Legacy history coverage failed at {source}")
        verified += 1
    cares_key = "cares_history" if isinstance(original.get("cares_history"), list) else "focus_history"
    cares_history = original.get(cares_key) if isinstance(original.get(cares_key), list) else []
    for fi, row in enumerate(cares_history):
        verify(f"{cares_key}/{fi}", row, "legacy_row")
    for pi, project in enumerate(original["projects"]):
        for kind, items in [("task", project.get("tasks", [])), ("milestone", project.get("milestones", []))]:
            for ei, item in enumerate(items):
                for ri, row in enumerate(item.get("action_log", [])):
                    verify(f"projects/{pi}/{kind}/{ei}/action_log/{ri}", row, "legacy_row")
                for key in ("agreement_shifts", "scope_shifts"):
                    for si, shift in enumerate(item.get(key, [])):
                        verify(f"projects/{pi}/{kind}/{ei}/{key}/{si}", shift, "legacy_shift")
        plate = project.get("plate") or {}
        for ei, entry in enumerate(plate.get("entries", [])):
            source = f"projects/{pi}/plate/entries/{ei}"
            verify(source, entry, "legacy_entry")
            for bi, row in enumerate(entry.get("bandwidth_log", [])):
                verify(f"{source}/bandwidth_log/{bi}", row, "legacy_row")
        for ri, review in enumerate(plate.get("reviews", [])):
            verify(f"projects/{pi}/plate/reviews/{ri}", review, "payload")
    return verified
