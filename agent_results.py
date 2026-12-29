"""Strict final-result contract and field-scoped human review, without agent writes."""
import copy
import json
import re

TEXT_CHECKS = {"pain", "value", "scope", "deliverable", "criteria", "who", "ship", "approach",
               "find", "risk", "stuck", "dependency", "verify", "fit", "next"}
FIELDS = {"title", "description", "attention_note"} | TEXT_CHECKS
KINDS = {"wording", "evidence", "requirement"}
FIELD_GUIDANCE = {
    "title": "任务的具体目标与对象", "description": "背景、已知事实、关键未知与下一步",
    "attention_note": "当前担忧、所需行动与待确认事项", "pain": "谁在什么场景遇到什么问题及影响",
    "value": "解决问题带来的价值", "scope": "本轮包含与不包含的工作",
    "deliverable": "可供使用的具体产出", "criteria": "可观察、可验证的验收条件",
    "who": "已明确的责任与协作；未知时提问，不编造负责人", "ship": "交付目标与实施意图",
    "approach": "拟采用的方法与最小实施步骤", "find": "已确认发现与实际证据",
    "risk": "风险、假设与验证缺口", "stuck": "阻碍与已尝试的行动",
    "dependency": "真实依赖与需要的外部输入", "verify": "实际验证与尚未验证的内容",
    "fit": "产出与目标的匹配情况", "next": "需人工决定的下一步",
}
DEFAULT_FOCUS = {
    "backlog": ["description", "pain", "value", "scope"],
    "defining": ["pain", "value", "scope", "deliverable", "criteria", "who"],
    "in_progress": ["scope", "deliverable", "criteria", "approach", "find", "risk"],
    "blocked": ["attention_note", "dependency", "stuck", "next"],
}


def focus_fields(task, selected=None):
    selected = DEFAULT_FOCUS.get(task.get("status"), ["description", "scope", "criteria"]) if selected is None else selected
    if not isinstance(selected, list) or not selected or len(selected) > len(FIELDS):
        raise ValueError("Select at least one supported Investigate focus field")
    if any(not isinstance(field, str) or field not in FIELDS for field in selected) or len(set(selected)) != len(selected):
        raise ValueError("Investigate focus fields must be distinct supported text fields")
    return list(selected)


def field_assessments(result, task, selected=None):
    """Presentation only: never infer a proposed value from prose or missing reviews."""
    proposals = {p["field"]: p for p in result.get("proposals", [])}
    reviews = {r["field"]: r for r in result.get("field_reviews", [])}
    fields = list(dict.fromkeys([*focus_fields(task, selected), *reviews, *proposals]))
    rows = []
    for field in fields:
        proposal = proposals.get(field)
        review = reviews.get(field)
        if review is None:
            review = {"field": field, "status": "proposed" if proposal else "not_assessed",
                      "summary": proposal["reason"] if proposal else "Agent 未逐字段评估此项；没有可采用的字段修改，不代表无需修改。",
                      "evidence": proposal["evidence"] if proposal else [], "questions": []}
        rows.append({**review, "before": field_value(task, field), "guidance": FIELD_GUIDANCE[field], "proposal": proposal})
    return rows


def field_value(task, field):
    return (task.get("checks") or {}).get(field, "") if field in TEXT_CHECKS else task.get(field, "") or ""


def text(value, limit=4000):
    if not isinstance(value, str) or not value.strip() or len(value) > limit or "\0" in value:
        raise ValueError("Result contains missing or oversized text")
    return value


def strings(values):
    if not isinstance(values, list) or len(values) > 40:
        raise ValueError("Result lists must contain at most 40 entries")
    return [text(value) for value in values]


def parse_final(message, state, plan):
    if state != "done":
        return None, "Only an ended (done) run's explicit final result can be reviewed. Agent done is not Task done."
    if not isinstance(message, str) or len(message.encode("utf-8")) > 100_000:
        return None, "No bounded final result available."
    match = re.search(r"```KANBAN_RESULT_V1\s*\n(.*?)\n```\s*$", message, re.S)
    if not match:
        return None, "Legacy/unstructured output: read the report, then request a new Investigate run with the final result contract. No automatic paragraph adoption."
    try:
        raw = json.loads(match[1])
        if not isinstance(raw, dict) or type(raw.get("schema_version")) is not int or raw.get("schema_version") != 1 or raw.get("plan_id") != plan["id"]:
            raise ValueError("Result must identify this exact plan and schema version")
        result = {"schema_version": 1, "plan_id": plan["id"]}
        for key in ("facts", "proposals", "options"):
            if not isinstance(raw.get(key), list) or len(raw[key]) > 40:
                raise ValueError("Invalid final result list")
        facts = []
        for item in raw["facts"]:
            evidence = strings(item["evidence"])
            if not evidence:
                raise ValueError("Facts require explicit evidence references")
            facts.append({"id": text(item["id"], 80), "text": text(item["text"]), "evidence": evidence})
        proposals = []
        for item in raw["proposals"]:
            field = item["field"]
            if field not in FIELDS or item["kind"] not in KINDS:
                raise ValueError("Result proposes an unsupported field or change kind")
            if plan.get("focus_fields") is not None and field not in plan["focus_fields"]:
                raise ValueError("Result proposes a field outside this plan's selected focus")
            proposals.append({"field": field, "before": field_value(plan["context"]["task"], field),
                              "after": text(item["after"], 200 if field == "title" else 4000),
                              "kind": item["kind"], "reason": text(item["reason"]),
                              "evidence": strings(item["evidence"])})
        options = [{"id": text(item["id"], 80), "text": text(item["text"]), "cost": text(item["cost"])} for item in raw["options"]]
        for values, key in ((facts, "id"), (proposals, "field"), (options, "id")):
            if len({item[key] for item in values}) != len(values):
                raise ValueError("Duplicate final result identifiers")
        result.update(facts=facts, proposals=proposals, options=options,
                      open_questions=strings(raw["open_questions"]), next_steps=strings(raw["next_steps"]))
        # Keep legacy result shape/hash unchanged; optional new contract is explicit.
        if "field_reviews" in raw:
            rows = raw["field_reviews"]
            if not isinstance(rows, list) or len(rows) > len(FIELDS):
                raise ValueError("Invalid field reviews")
            reviews = []
            proposed = {p["field"] for p in proposals}
            for item in rows:
                field, status = item["field"], item["status"]
                if field not in FIELDS or status not in {"proposed", "no_change", "needs_input"}:
                    raise ValueError("Unsupported field review or status")
                if plan.get("focus_fields") is not None and field not in plan["focus_fields"]:
                    raise ValueError("Field review is outside the selected focus")
                if (status == "proposed") != (field in proposed):
                    raise ValueError("Field review status must match an explicit proposal")
                questions = strings(item["questions"])
                if status == "needs_input" and not questions:
                    raise ValueError("Needs-input field reviews require explicit questions")
                reviews.append({"field": field, "status": status, "summary": text(item["summary"]),
                                "evidence": strings(item["evidence"]), "questions": questions})
            if len({r["field"] for r in reviews}) != len(reviews):
                raise ValueError("Duplicate field reviews")
            result["field_reviews"] = reviews
        return result, None
    except (ValueError, KeyError, TypeError) as exc:
        return None, f"Invalid structured final result: {exc}. Read the report or request a corrected final result in a new run."


def review_summary(result, run_id, result_hash, fields, facts, rejected_options):
    for selected, available in ((fields, {p["field"] for p in result["proposals"]}),
                                (facts, {f["id"] for f in result["facts"]}),
                                (rejected_options, {o["id"] for o in result["options"]})):
        if len(selected) != len(set(selected)) or not set(selected).issubset(available):
            raise ValueError("Review selects unknown or duplicate entries")
    summary = {"run_id": run_id, "result_hash": result_hash, "status": "reviewed",
            "confirmed_facts": [copy.deepcopy(f) for f in result["facts"] if f["id"] in facts],
            "adopted_changes": [copy.deepcopy(p) for p in result["proposals"] if p["field"] in fields],
            "rejected_options": [copy.deepcopy(o) for o in result["options"] if o["id"] in rejected_options],
            "open_questions": copy.deepcopy(result["open_questions"]), "next_steps": copy.deepcopy(result["next_steps"])}
    if "field_reviews" in result:
        summary["field_questions"] = [{"field": r["field"], "questions": copy.deepcopy(r["questions"])} for r in result["field_reviews"] if r["questions"]]
    return summary


def review_index(tasks, events=()):
    """Read-only per-run review projection from the normal board/history sources."""
    index = {}
    for event in reversed(events):
        if event.get("entity_type") != "task" or event.get("payload", {}).get("field") != "Agent result review":
            continue
        metadata = event.get("metadata", {})
        legacy = metadata.get("legacy_row") or {}
        review = metadata.get("agent_review") or legacy.get("agent_review") or event["payload"].get("after")
        if isinstance(review, dict) and review.get("run_id"):
            index.setdefault(review["run_id"], {"review": copy.deepcopy(review), "reviewed_at": event.get("time_text") or event.get("occurred_at")})
    for task in tasks:
        for row in task.get("action_log", []):
            review = row.get("agent_review")
            if row.get("field_name") == "Agent result review" and isinstance(review, dict) and review.get("run_id"):
                index.setdefault(review["run_id"], {"review": copy.deepcopy(review), "reviewed_at": row.get("timestamp")})
        review = task.get("agent_review")
        if isinstance(review, dict) and review.get("run_id"):
            previous = index.get(review["run_id"], {})
            index[review["run_id"]] = {"review": copy.deepcopy(review), "reviewed_at": previous.get("reviewed_at")}
    return index
