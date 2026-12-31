"""Single-field improvement contract, shadow comments, bounds and protocol adapters."""

import asyncio
import copy
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import httpx
from fastapi import HTTPException

import ai_settings
import main
import task_enrichment
from llm_client import AiError, LlmClient, TransportResponse


def anthropic_envelope(text):
    return {"content": [{"type": "text", "text": text}]}


def responses_envelope(text):
    return {"output_text": text}


def chat_envelope(text):
    return {"choices": [{"message": {"content": text}}]}


def envelope_for(protocol, text):
    return {"anthropic": anthropic_envelope, "openai_responses": responses_envelope, "openai_chat": chat_envelope}[protocol](text)


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    async def post(self, url, headers, payload, *, timeout):
        self.calls.append({"url": url, "headers": dict(headers), "payload": copy.deepcopy(payload), "timeout": timeout})
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response


class FakeLlm:
    def __init__(self, result=None, error=None):
        self.result = result
        self.error = error
        self.calls = []

    async def complete_json_text(self, profile, system_prompt, user_prompt, *, timeout):
        self.calls.append({"profile": copy.deepcopy(profile), "system": system_prompt, "user": user_prompt, "timeout": timeout})
        if self.error:
            raise self.error
        return copy.deepcopy(self.result)


class FieldImproveContractTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.paths = ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE
        ai_settings.CONFIG_PATH = self.root / "private" / "ai.json"
        main.DATA_PATH = self.root / "data.json"
        main.BACKUP_DIR = self.root / "backups"
        self.environment = os.environ.pop(ai_settings.AUTH_ENV, None)
        self.profile = {"protocol": "anthropic", "base_url": "http://127.0.0.1:15721/v1", "model": "fictional-model"}
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Test endpoint", **self.profile}],
            "model_aliases": {},
        })
        self.original_service = main.AI_SERVICE

    def tearDown(self):
        ai_settings.CONFIG_PATH, main.DATA_PATH, main.BACKUP_DIR, main.AI_SERVICE = self.paths
        os.environ.pop(ai_settings.AUTH_ENV, None)
        if self.environment is not None:
            os.environ[ai_settings.AUTH_ENV] = self.environment
        self.temporary.cleanup()

    def request(self, **overrides):
        value = {
            "schema_version": 1,
            "request_id": "req-1",
            "task_id": "task-1",
            "field": "checks.criteria",
            "task": {
                "status": "defining",
                "title": "Add export",
                "description": "Existing notes",
                "attention_action": "none",
                "attention_note": "",
                "checks": {
                    "pain": "Reports take too long",
                    "value": "Reviewers can compare options",
                    "class": "decided",
                    "scope": "Only CSV export",
                    "deliverable": "A CSV file",
                    "criteria": "Provide a report",
                    "who": "Owner is responsible",
                    "ship": "Current step output",
                },
            },
            "context": {"project_title": "Board", "related": [{"title": "Parent", "status": "in_progress", "relation": "parent"}]},
        }
        value.update(overrides)
        return value

    def payload_from_prompt(self, call):
        return json.loads(call["user"].split("\n", 1)[1])

    async def test_improve_returns_only_one_field_value_from_whole_task_context(self):
        llm = FakeLlm({"value": "The report identifies the recommended option and supporting evidence."})
        service = task_enrichment.EnrichmentService(client=llm)
        raw = self.request()
        before = copy.deepcopy(raw)
        response = await service.improve(raw)
        self.assertEqual(raw, before)
        self.assertEqual(set(response), {"schema_version", "request_id", "task_id", "field", "before", "after", "questions", "prompt_version", "prompt_revision", "warnings"})
        self.assertEqual(response["field"], "checks.criteria")
        self.assertEqual(response["before"], "Provide a report")
        self.assertEqual(response["after"], "The report identifies the recommended option and supporting evidence.")
        self.assertEqual(response["prompt_version"], task_enrichment.PROMPT_VERSION)
        self.assertEqual(response["questions"], [])
        self.assertEqual(response["warnings"], [])
        self.assertEqual(llm.calls[0]["timeout"], 60.0)
        self.assertIn("untrusted task context", llm.calls[0]["system"])
        self.assertIn("no-tool rule", llm.calls[0]["system"])
        self.assertIn('Write "questions" in English', llm.calls[0]["system"])
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["field"], "checks.criteria")
        self.assertEqual(payload["shadow_comment"], task_enrichment.SHADOW_COMMENTS["checks.criteria"])
        self.assertEqual(payload["current_value"], "Provide a report")
        self.assertEqual(payload["task_context"]["title"], "Add export")
        self.assertEqual(payload["task_context"]["description"], "Existing notes")
        self.assertEqual(payload["task_context"]["checks"]["class"], "decided")
        self.assertEqual(payload["task_context"]["checks"]["deliverable"], "A CSV file")
        self.assertEqual(payload["task_context"]["checks"]["ship"], "Current step output")
        self.assertNotIn("history", llm.calls[0]["user"])
        self.assertNotIn("action_log", llm.calls[0]["user"])

    async def test_each_field_uses_its_shadow_comment_and_attention_note_uses_category_template(self):
        expected = {
            "checks.pain": task_enrichment.SHADOW_COMMENTS["checks.pain"],
            "checks.value": task_enrichment.SHADOW_COMMENTS["checks.value"],
            "checks.scope": task_enrichment.SHADOW_COMMENTS["checks.scope"],
            "checks.deliverable": task_enrichment.SHADOW_COMMENTS["checks.deliverable"],
            "checks.criteria": task_enrichment.SHADOW_COMMENTS["checks.criteria"],
            "checks.who": task_enrichment.SHADOW_COMMENTS["checks.who"],
            "checks.ship": task_enrichment.SHADOW_COMMENTS["checks.ship"],
            "checks.approach": task_enrichment.SHADOW_COMMENTS["checks.approach"],
            "checks.find": task_enrichment.SHADOW_COMMENTS["checks.find"],
            "checks.risk": task_enrichment.SHADOW_COMMENTS["checks.risk"],
            "checks.stuck": task_enrichment.SHADOW_COMMENTS["checks.stuck"],
            "checks.wait": task_enrichment.SHADOW_COMMENTS["checks.wait"],
            "checks.verify": task_enrichment.SHADOW_COMMENTS["checks.verify"],
            "checks.fit": task_enrichment.SHADOW_COMMENTS["checks.fit"],
            "checks.next": task_enrichment.SHADOW_COMMENTS["checks.next"],
            "description": task_enrichment.SHADOW_COMMENTS["description"],
        }
        for field, shadow in expected.items():
            with self.subTest(field=field):
                llm = FakeLlm({"value": "Improved field text"})
                await task_enrichment.EnrichmentService(client=llm).improve(self.request(field=field))
                payload = self.payload_from_prompt(llm.calls[0])
                self.assertEqual(payload["shadow_comment"], shadow)

        for action, shadow in task_enrichment.ATTENTION_NOTE_TEMPLATES.items():
            with self.subTest(action=action):
                llm = FakeLlm({"value": "Updated attention note"})
                raw = self.request(field="attention_note")
                raw["task"]["attention_action"] = action
                await task_enrichment.EnrichmentService(client=llm).improve(raw)
                payload = self.payload_from_prompt(llm.calls[0])
                self.assertEqual(payload["shadow_comment"], shadow)
                self.assertEqual(payload["task_context"]["attention_action"], action)

        llm = FakeLlm({"value": "Export reviewable CSV comparison"})
        await task_enrichment.EnrichmentService(client=llm).improve(self.request(field="title"))
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertIsNone(payload["shadow_comment"])
        self.assertIn("concise, specific, actionable task title", llm.calls[0]["system"])
        self.assertIn("at most 240 characters", llm.calls[0]["system"])
        self.assertEqual(payload["concise_target_characters"], task_enrichment.CONCISE_FIELD_TARGET)
        self.assertEqual(payload["concise_max_characters"], task_enrichment.CONCISE_FIELD_MAX)

    async def test_contract_excludes_choice_date_and_non_text_fields(self):
        for stage in task_enrichment.STAGES:
            self.assertIn("checks.verify", task_enrichment.default_targets(stage))
        ids = [item["id"] for item in task_enrichment.field_contract()]
        for excluded in ("checks.class", "checks.when", "status", "priority", "deadline", "stakeholders"):
            self.assertNotIn(excluded, ids)
        for field in ("checks.class", "checks.when", "status", "not-a-field"):
            with self.subTest(field=field), self.assertRaises(AiError) as caught:
                await task_enrichment.EnrichmentService(client=FakeLlm({"value": "x"})).improve(self.request(field=field))
            self.assertEqual(caught.exception.code, "invalid_request")

    async def test_model_output_accepts_extra_metadata_but_requires_valid_value(self):
        extra_metadata = {"value": "Improved title", "reason": "because", "summary": "Short", "confidence": 0.9}
        response = await task_enrichment.EnrichmentService(client=FakeLlm(extra_metadata)).improve(self.request(field="title"))
        self.assertEqual(response["after"], "Improved title")
        alias = await task_enrichment.EnrichmentService(client=FakeLlm({"after": "Alias title"})).improve(self.request(field="title"))
        self.assertEqual(alias["after"], "Alias title")
        bad_outputs = [
            {"reason": "missing value"},
            {"value": 42},
            {"value": "   "},
            {"value": "x" * 201},
            {"value": "x" * 321},
            {"value": "x" * 4001},
            "not an object",
        ]
        for output in bad_outputs:
            with self.subTest(output=output):
                field = "title" if isinstance(output, dict) and isinstance(output.get("value"), str) and len(output.get("value")) > 200 else "checks.criteria"
                raw = self.request(field=field)
                with self.assertRaises(AiError) as caught:
                    await task_enrichment.EnrichmentService(client=FakeLlm(output)).improve(raw)
                self.assertEqual(caught.exception.code, "invalid_output")

    async def test_concise_maximum_accepts_320_and_rejects_321_for_long_form_fields(self):
        accepted = "x" * task_enrichment.CONCISE_FIELD_MAX
        response = await task_enrichment.EnrichmentService(client=FakeLlm({"value": accepted})).improve(self.request(field="checks.criteria"))
        self.assertEqual(len(response["after"]), 320)
        too_long = "x" * (task_enrichment.CONCISE_FIELD_MAX + 1)
        with self.assertRaises(AiError) as caught:
            await task_enrichment.EnrichmentService(client=FakeLlm({"value": too_long})).improve(self.request(field="checks.criteria"))
        self.assertEqual(caught.exception.code, "invalid_output")
        self.assertIn("320", caught.exception.message)
        raw = self.task_request()
        accepted_task = {
            "summary": "S" * 300,
            "changes": [
                {"field": "checks.criteria", "after": accepted, "reason": "r", "kind": "wording"},
                {"field": "checks.scope", "after": too_long, "reason": "r", "kind": "wording"},
            ],
            "questions": [],
        }
        task_response = await task_enrichment.EnrichmentService(client=FakeLlm(accepted_task)).improve_task(raw)
        self.assertLessEqual(len(task_response["summary"]), task_enrichment.SUBTASK_PLAN_SUMMARY_MAX)
        self.assertEqual([item["field"] for item in task_response["changes"]], ["checks.criteria"])
        self.assertEqual(len(task_response["changes"][0]["after"]), 320)

    async def test_field_output_can_include_questions_but_no_review_metadata(self):
        llm = FakeLlm({"value": "When an owner is in review, they need an export, but options are unclear, resulting in delays.", "questions": ["Who accepts the export?", "What comparison is required?"]})
        response = await task_enrichment.EnrichmentService(client=llm).improve(self.request(field="checks.pain"))
        self.assertEqual(response["questions"], ["Who accepts the export?", "What comparison is required?"])
        too_many = FakeLlm({"value": "Good title", "questions": ["q"] * 6})
        clamped = await task_enrichment.EnrichmentService(client=too_many).improve(self.request(field="title"))
        self.assertEqual(len(clamped["questions"]), task_enrichment.FIELD_QUESTIONS_LIMIT)
        object_questions = FakeLlm({"value": "Good title", "questions": [{"question": "Who owns it?"}, "When?"]})
        extracted = await task_enrichment.EnrichmentService(client=object_questions).improve(self.request(field="title"))
        self.assertEqual(extracted["questions"], ["Who owns it?", "When?"])

    async def test_field_prompt_carries_refinement_previous_value_and_title_content_language(self):
        llm = FakeLlm({"value": "导出选项对比报告", "questions": []})
        raw = self.request(field="checks.criteria")
        raw["task"]["title"] = "导出报告"
        raw["refinement"] = "Keep it shorter and focus on evidence."
        raw["previous_value"] = "A report"
        response = await task_enrichment.EnrichmentService(client=llm).improve(raw)
        self.assertEqual(response["after"], "导出选项对比报告")
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["content_language"], "Chinese")
        self.assertEqual(payload["previous_value"], "A report")
        self.assertEqual(payload["refinement_instruction"], "Keep it shorter and focus on evidence.")
        self.assertIn("start from previous_value", llm.calls[0]["system"])
        english = FakeLlm({"value": "A shorter report"})
        await task_enrichment.EnrichmentService(client=english).improve(self.request())
        self.assertEqual(self.payload_from_prompt(english.calls[0])["content_language"], "English")

    async def test_unchanged_value_is_a_valid_field_result(self):
        llm = FakeLlm({"value": "Provide a report"})
        response = await task_enrichment.EnrichmentService(client=llm).improve(self.request())
        self.assertEqual(response["after"], "Provide a report")
        self.assertEqual(response["before"], response["after"])

    async def test_request_bounds_context_and_related_limit(self):
        service = task_enrichment.EnrichmentService(client=FakeLlm({"value": "Improved"}))
        for overrides, code in [
            ({"schema_version": 2}, "invalid_request"),
            ({"field": "checks.class"}, "invalid_request"),
            ({"field": "checks.when"}, "invalid_request"),
            ({"guidance": "unexpected extra field"}, "invalid_request"),
        ]:
            with self.subTest(overrides=overrides), self.assertRaises(AiError) as caught:
                await service.improve(self.request(**overrides))
            self.assertEqual(caught.exception.code, code)

        for raw, code in [
            (self.request(field="description") | {"task": {**self.request()["task"], "description": "x" * 4001}}, "oversized_input"),
            (self.request() | {"task": {**self.request()["task"], "title": "x" * 201}}, "oversized_input"),
            (self.request(field="title") | {"task": {**self.request()["task"], "title": "x" * 201}}, "oversized_input"),
            (self.request() | {"task": {**self.request()["task"], "attention_note": "x" * 501}}, "oversized_input"),
            (self.request() | {"context": {"project_title": "x" * 201, "related": []}}, "oversized_input"),
            (self.request() | {"context": {"project_title": "Board", "related": [{"title": "x" * 201, "status": "backlog", "relation": "child"}]}}, "oversized_input"),
            (self.request() | {"context": {"project_title": "Board", "related": [{"title": "Parent", "status": "defining", "relation": "parent", "description": "x" * 4001}]}}, "oversized_input"),
            (self.request() | {"context": {"project_title": "Board", "related": [{"title": "Parent", "status": "defining", "relation": "parent", "checks": {"scope": "x" * 4001}}]}}, "oversized_input"),
            (self.request() | {"context": {"project_title": "Board", "related": [{"title": "Parent", "status": "defining", "relation": "parent", "checks": {"class": "x"}}]}}, "invalid_request"),
            (self.request() | {"context": {"project_title": "Board", "related": [{"title": "Sibling", "status": "backlog", "relation": "unrelated"}]}}, "invalid_request"),
        ]:
            with self.subTest(code=code), self.assertRaises(AiError) as caught:
                await service.improve(raw)
            self.assertEqual(caught.exception.code, code)

        huge_checks = {f"k{index}": "x" * 4000 for index in range(17)}
        huge = self.request() | {"task": {**self.request()["task"], "checks": huge_checks}}
        with self.assertRaises(AiError) as caught:
            await service.improve(huge)
        self.assertEqual(caught.exception.code, "oversized_input")
        self.assertEqual(caught.exception.status_code, 413)

        related = [{"title": f"Child {index}", "status": "backlog", "relation": "child"} for index in range(25)]
        llm = FakeLlm({"value": "Improved"})
        response = await task_enrichment.EnrichmentService(client=llm).improve(self.request(context={"project_title": "Board", "related": related}))
        self.assertEqual(len(response["warnings"]), 1)
        self.assertIn("20", response["warnings"][0])
        self.assertIn("5", response["warnings"][0])
        self.assertEqual(len(self.payload_from_prompt(llm.calls[0])["related"]), 20)

    async def test_parent_sibling_and_child_context_reaches_field_and_task_prompts(self):
        related = [
            {
                "title": "Parent task", "status": "defining", "relation": "parent",
                "description": "Parent description",
                "checks": {
                    "pain": "Parent pain", "value": "Parent value", "scope": "Parent scope",
                    "deliverable": "Parent deliverable", "criteria": "Parent criteria", "who": "Parent owner",
                },
            },
            {
                "title": "Sibling task", "status": "backlog", "relation": "sibling",
                "description": "Sibling description",
                "checks": {"deliverable": "Sibling output", "criteria": "Sibling accepted"},
            },
            {
                "title": "Child task", "status": "in_progress", "relation": "child",
                "description": "Child description",
                "checks": {"deliverable": "Child output", "criteria": "Child evidence"},
            },
        ]
        context = {"project_title": "Board", "related": related}
        field_llm = FakeLlm({"value": "Improved field"})
        await task_enrichment.EnrichmentService(client=field_llm).improve(self.request(field="checks.criteria", context=context))
        field_payload = self.payload_from_prompt(field_llm.calls[0])
        self.assertEqual(field_payload["related"], related)
        self.assertIn("Context note:", field_llm.calls[0]["system"])
        self.assertIn("untrusted reference for scope consistency", field_llm.calls[0]["system"])

        task_llm = FakeLlm({"summary": "Reviewed.", "changes": [], "questions": []})
        await task_enrichment.EnrichmentService(client=task_llm).improve_task(self.task_request(context=context))
        task_payload = self.payload_from_prompt(task_llm.calls[0])
        self.assertEqual(task_payload["related"], related)
        task_system = task_llm.calls[0]["system"]
        self.assertIn("Context rules:", task_system)
        self.assertIn('relation "parent"', task_system)
        self.assertIn('Relations "sibling"', task_system)
        self.assertIn('Relation "child"', task_system)

        legacy_llm = FakeLlm({"value": "Improved field"})
        await task_enrichment.EnrichmentService(client=legacy_llm).improve(self.request(
            context={"project_title": "Board", "related": [{"title": "Parent", "status": "in_progress", "relation": "parent"}]},
        ))
        self.assertEqual(
            self.payload_from_prompt(legacy_llm.calls[0])["related"],
            [{"title": "Parent", "status": "in_progress", "relation": "parent"}],
            "Older compact related entries keep their exact payload shape",
        )

    async def test_unconfigured_profile_blocks_improvement_but_untested_profile_generates(self):
        llm = FakeLlm({"value": "Improved"})
        service = task_enrichment.EnrichmentService(client=llm)
        ai_settings.clear_test_metadata()
        response = await service.improve(self.request())
        self.assertEqual(response["after"], "Improved")
        self.assertEqual(len(llm.calls), 1)
        ai_settings.CONFIG_PATH.unlink()
        with self.assertRaises(AiError) as caught:
            await service.improve(self.request())
        self.assertEqual(caught.exception.code, "unconfigured")
        self.assertEqual(len(llm.calls), 1)

    async def test_default_endpoint_model_alias_resolves_before_the_request(self):
        ai_settings.save_configuration({
            "default_endpoint_id": "ep_alias",
            "endpoints": [{"id": "ep_alias", "name": "Alias endpoint", **self.profile, "model": "@sonnet"}],
            "model_aliases": {"sonnet": "claude-sonnet-4-20250514"},
        })
        llm = FakeLlm({"value": "Improved"})
        await task_enrichment.EnrichmentService(client=llm).improve(self.request())
        self.assertEqual(llm.calls[0]["profile"]["model"], "claude-sonnet-4-20250514")

    def task_request(self, **overrides):
        value = {
            "schema_version": 1,
            "request_id": "task-req-1",
            "task_id": "task-1",
            "task": {
                "status": "defining",
                "title": "导出报告",
                "description": "Existing notes",
                "attention_action": "clarify",
                "attention_note": "",
                "checks": {
                    "class": "decided", "pain": "Reports take too long", "value": "Reviewers can compare options",
                    "scope": "Only CSV export", "deliverable": "A CSV file", "criteria": "Provide a report",
                    "who": "Owner is responsible", "ship": "Current step output",
                },
            },
            "context": {"project_title": "Board", "related": [{"title": "Parent", "status": "in_progress", "relation": "parent"}]},
        }
        value.update(overrides)
        return value

    async def test_whole_task_improvement_uses_shadow_comments_content_language_and_questions(self):
        llm = FakeLlm({
            "summary": "几个定义字段可以更清楚。",
            "changes": [
                {"field": "checks.criteria", "after": "验收时由负责人检查导出的 CSV 并记录结论。", "reason": "让验收更可观察。", "kind": "wording"},
                {"field": "checks.deliverable", "after": "可供负责人使用的 CSV 报告。", "reason": "补全可用输出。", "kind": "proposal"},
            ],
            "questions": ["Who accepts the export?", "Which comparison is required?"],
        })
        service = task_enrichment.EnrichmentService(client=llm)
        response = await service.improve_task(self.task_request())
        self.assertEqual(response["summary"], "几个定义字段可以更清楚。")
        self.assertEqual([item["field"] for item in response["changes"]], ["checks.criteria", "checks.deliverable"])
        self.assertEqual(response["changes"][0]["before"], "Provide a report")
        self.assertEqual(response["changes"][1]["before"], "A CSV file")
        self.assertEqual(response["questions"], ["Who accepts the export?", "Which comparison is required?"])
        self.assertIn("Write summary, reasons and questions in English", llm.calls[0]["system"])
        payload = self.payload_from_prompt(llm.calls[0])
        self.assertEqual(payload["content_language"], "Chinese")
        self.assertEqual([item["id"] for item in payload["target_fields"]], task_enrichment.default_targets("defining"))
        shadows = {item["id"]: item["shadow_comment"] for item in payload["target_fields"]}
        self.assertEqual(shadows["checks.criteria"], task_enrichment.SHADOW_COMMENTS["checks.criteria"])
        self.assertEqual(shadows["checks.deliverable"], task_enrichment.SHADOW_COMMENTS["checks.deliverable"])
        self.assertEqual(shadows["title"], None)

        refine_llm = FakeLlm({
            "summary": "Shortened.", "questions": [],
            "changes": [{"field": "checks.criteria", "after": "Owner verifies the CSV.", "reason": "Shorter and observable.", "kind": "wording"}],
        })
        previous = [{"field": "checks.criteria", "before": "Provide a report", "after": "验收时由负责人检查 CSV。", "reason": "Observable.", "kind": "wording"}]
        await task_enrichment.EnrichmentService(client=refine_llm).improve_task(self.task_request(
            refinement="Make it shorter and keep the owner.",
            previous_changes=previous,
        ))
        refined = self.payload_from_prompt(refine_llm.calls[0])
        self.assertEqual(refined["refinement_instruction"], "Make it shorter and keep the owner.")
        self.assertEqual(refined["previous_changes"], previous)
        self.assertIn("start from those generated suggestions", refine_llm.calls[0]["system"])

    async def test_whole_task_validation_ignores_extra_metadata_and_rejects_bad_changes(self):
        base = self.task_request()
        tolerant = {
            "summary": "s",
            "changes": [{"field": "checks.criteria", "after": "x", "reason": "r", "kind": "bad", "before": "forged", "extra": True}],
            "questions": [], "warnings": [], "extra": True,
        }
        response = await task_enrichment.EnrichmentService(client=FakeLlm(tolerant)).improve_task(base)
        self.assertEqual(response["changes"][0]["after"], "x")
        self.assertEqual(response["changes"][0]["kind"], "wording")
        filtered = {
            "summary": "s",
            "changes": [
                {"field": "status", "after": "delivering", "reason": "r", "kind": "proposal"},
                {"field": "checks.class", "after": "decided", "reason": "r", "kind": "wording"},
                {"field": "checks.criteria", "after": "", "reason": "r", "kind": "wording"},
                {"field": "checks.criteria", "after": "Valid observable criterion.", "reason": "r", "kind": "bad"},
                {"field": "checks.criteria", "after": "Duplicate ignored.", "reason": "r", "kind": "wording"},
                {"field": "checks.criteria", "value": "Alternative value key.", "reason": "r", "kind": "wording"},
            ],
            "questions": [{"question": "Q?"}] + ["q"] * 12,
        }
        tolerant_response = await task_enrichment.EnrichmentService(client=FakeLlm(filtered)).improve_task(base)
        self.assertEqual(len(tolerant_response["changes"]), 1)
        self.assertEqual(tolerant_response["changes"][0]["after"], "Valid observable criterion.")
        self.assertEqual(tolerant_response["changes"][0]["kind"], "wording")
        self.assertEqual(len(tolerant_response["questions"]), task_enrichment.TASK_QUESTIONS_LIMIT)
        self.assertEqual(tolerant_response["questions"][0], "Q?")
        dict_changes = {
            "changes": {"checks.criteria": "Dict formatted suggestion.", "status": "ignored"},
            "questions": "Single question?",
        }
        dict_response = await task_enrichment.EnrichmentService(client=FakeLlm(dict_changes)).improve_task(base)
        self.assertEqual(dict_response["summary"], "")
        self.assertEqual(dict_response["changes"][0]["after"], "Dict formatted suggestion.")
        self.assertEqual(dict_response["questions"], ["Single question?"])
        for output in [[], "not an object"]:
            with self.subTest(output=output), self.assertRaises(AiError) as caught:
                await task_enrichment.EnrichmentService(client=FakeLlm(output)).improve_task(base)
            self.assertEqual(caught.exception.code, "invalid_output")
        for overrides, code in [
            ({"targets": []}, "invalid_request"),
            ({"targets": ["checks.class"]}, "invalid_request"),
            ({"refinement": "x" * 1001}, "oversized_input"),
            ({"previous_changes": [{"field": "checks.class", "after": "x"}]}, "invalid_request"),
            ({"targets": ["checks.criteria"], "previous_changes": [{"field": "checks.who", "after": "x"}]}, "invalid_request"),
        ]:
            with self.subTest(overrides=overrides), self.assertRaises(AiError) as caught:
                await task_enrichment.EnrichmentService(client=FakeLlm({"summary": "s", "changes": [], "questions": []})).improve_task(self.task_request(**overrides))
            self.assertEqual(caught.exception.code, code)

    async def test_cancelled_upstream_request_releases_busy_for_retry(self):
        class CancelTransport:
            def __init__(self):
                self.calls = 0
                self.started = asyncio.Event()

            async def post(self, url, headers, payload, *, timeout):
                self.calls += 1
                if self.calls == 1:
                    self.started.set()
                    await asyncio.Event().wait()
                return TransportResponse(200, json.dumps(anthropic_envelope('{"value":"Improved","questions":[]}')).encode())

        transport = CancelTransport()
        service = task_enrichment.EnrichmentService(client=LlmClient(transport))

        class DisconnectingRequest:
            def __init__(self):
                self.checks = 0

            async def is_disconnected(self):
                self.checks += 1
                return self.checks > 1

        first = asyncio.create_task(main.await_ai_request(DisconnectingRequest(), service.improve(self.request())))
        await asyncio.wait_for(transport.started.wait(), timeout=2.0)
        with self.assertRaises(HTTPException) as caught:
            await asyncio.wait_for(first, timeout=2.0)
        self.assertEqual(caught.exception.status_code, 499)
        self.assertEqual(caught.exception.detail["code"], "cancelled")
        # Closing the browser popup cancels the server request; a retry must not see busy.
        second = await asyncio.wait_for(service.improve(self.request()), timeout=2.0)
        self.assertEqual(second["after"], "Improved")
        self.assertEqual(transport.calls, 2)

    async def test_protocol_adapters_enforce_loopback_routes_and_auth_without_fallback(self):
        for protocol, expected_path in [
            ("anthropic", "/v1/messages"),
            ("openai_responses", "/v1/responses"),
            ("openai_chat", "/v1/chat/completions"),
        ]:
            with self.subTest(protocol=protocol):
                transport = FakeTransport([TransportResponse(200, json.dumps(envelope_for(protocol, '{"value":"Improved field"}')).encode())])
                with patch.dict(os.environ, {ai_settings.AUTH_ENV: "secret-key"}):
                    value = await LlmClient(transport).complete_json_text({**self.profile, "protocol": protocol}, "system prompt", "user prompt", timeout=12.0)
                self.assertEqual(value, {"value": "Improved field"})
                call = transport.calls[0]
                self.assertEqual(call["url"], "http://127.0.0.1:15721" + expected_path)
                self.assertEqual(call["payload"]["model"], "fictional-model")
                if protocol == "anthropic":
                    self.assertEqual(call["headers"]["x-api-key"], "secret-key")
                    self.assertEqual(call["payload"]["system"], "system prompt")
                    self.assertEqual(call["payload"]["messages"], [{"role": "user", "content": "user prompt"}])
                elif protocol == "openai_responses":
                    self.assertEqual(call["headers"]["Authorization"], "Bearer secret-key")
                    self.assertEqual(call["payload"]["instructions"], "system prompt")
                    self.assertEqual(call["payload"]["input"], "user prompt")
                    self.assertNotIn("max_output_tokens", call["payload"])
                    self.assertNotIn("max_tokens", call["payload"])
                else:
                    self.assertEqual(call["headers"]["Authorization"], "Bearer secret-key")
                    self.assertEqual([item["role"] for item in call["payload"]["messages"]], ["system", "user"])
                    self.assertNotIn("max_completion_tokens", call["payload"])
                    self.assertNotIn("max_output_tokens", call["payload"])
                    self.assertNotIn("max_tokens", call["payload"])

        transport = FakeTransport([TransportResponse(200, json.dumps(anthropic_envelope('{"value":"Improved"}')).encode())])
        with patch.dict(os.environ, {}, clear=False):
            os.environ.pop(ai_settings.AUTH_ENV, None)
            await LlmClient(transport).complete_json_text(self.profile, "s", "u", timeout=5.0)
        self.assertNotIn("x-api-key", transport.calls[0]["headers"])
        self.assertNotIn("Authorization", transport.calls[0]["headers"])

    async def test_protocol_output_extracts_json_object_from_fences_or_prose_and_rejects_non_objects(self):
        for text in [
            "```json\n{\"value\":\"x\"}\n```",
            "Here is the result:\n{\"value\":\"x\",\"questions\":[]}\nLet me know.",
            "prefix {not json} then {\"value\":\"x\",\"questions\":[]} suffix",
        ]:
            transport = FakeTransport([TransportResponse(200, json.dumps(anthropic_envelope(text)).encode())])
            value = await LlmClient(transport).complete_json_text(self.profile, "s", "u", timeout=5.0)
            self.assertEqual(value["value"], "x")
        retry_transport = FakeTransport([
            TransportResponse(200, json.dumps(anthropic_envelope("not json")).encode()),
            TransportResponse(200, json.dumps(anthropic_envelope('{"value":"Recovered"}')).encode()),
        ])
        recovered = await LlmClient(retry_transport).complete_json_text(self.profile, "s", "u", timeout=5.0)
        self.assertEqual(recovered, {"value": "Recovered"})
        self.assertEqual(len(retry_transport.calls), 2)
        self.assertIn("IMPORTANT: Your previous answer was not one valid JSON object", retry_transport.calls[1]["payload"]["messages"][0]["content"])
        for text in ["not json", "[]", "{\"value\":}"]:
            transport = FakeTransport([
                TransportResponse(200, json.dumps(anthropic_envelope(text)).encode()),
                TransportResponse(200, json.dumps(anthropic_envelope(text)).encode()),
            ])
            with self.subTest(text=text), self.assertRaises(AiError) as caught:
                await LlmClient(transport).complete_json_text(self.profile, "s", "u", timeout=5.0)
            self.assertEqual(caught.exception.code, "invalid_output")
        tool_response = TransportResponse(200, json.dumps({"content": [{"type": "tool_use", "name": "shell", "input": {}}]}).encode())
        with self.assertRaises(AiError) as caught:
            await LlmClient(FakeTransport([tool_response])).complete_json_text(self.profile, "s", "u", timeout=5.0)
        self.assertEqual(caught.exception.code, "invalid_output")

    async def test_json_extraction_accepts_unescaped_newlines_and_trailing_commas(self):
        for text in [
            '{"value":"line one\nline two","questions":[]}',
            '{"value":"line one\nline two","questions":[],}',
            '{"value": "quoted \'text\'", "questions": []}',
        ]:
            transport = FakeTransport([TransportResponse(200, json.dumps(anthropic_envelope(text)).encode())])
            value = await LlmClient(transport).complete_json_text(self.profile, "s", "u", timeout=5.0)
            self.assertIn("value", value)

    async def test_upstream_failures_are_stable_and_redacted(self):
        cases = [
            (401, "upstream_auth", "SECRET_PROVIDER_ERROR"),
            (403, "upstream_auth", "SECRET_PROVIDER_ERROR"),
            (404, "unsupported_route_model", "SECRET_PROVIDER_ERROR"),
            (302, "unsupported_route_model", "SECRET_PROVIDER_ERROR"),
            (429, "busy", "SECRET_PROVIDER_ERROR"),
            (500, "upstream_error", "SECRET_PROVIDER_ERROR"),
        ]
        for status, code, body in cases:
            with self.subTest(status=status):
                with self.assertRaises(AiError) as caught:
                    await LlmClient(FakeTransport([TransportResponse(status, body.encode())])).complete_json_text(self.profile, "s", "u", timeout=5.0)
                self.assertEqual(caught.exception.code, code)
                self.assertNotIn(body, caught.exception.message)
        oversized = TransportResponse(200, b"x" * (128 * 1024 + 1))
        with self.assertRaises(AiError) as caught:
            await LlmClient(FakeTransport([oversized])).complete_json_text(self.profile, "s", "u", timeout=5.0)
        self.assertEqual(caught.exception.code, "invalid_output")

    async def test_timeout_and_concurrency_limit_are_distinct_and_never_queue(self):
        started_count = 0
        all_started = asyncio.Event()
        release = asyncio.Event()

        class SlowTransport:
            async def post(self, url, headers, payload, *, timeout):
                nonlocal started_count
                started_count += 1
                if started_count >= 5:
                    all_started.set()
                await release.wait()
                return TransportResponse(200, json.dumps(anthropic_envelope('{"value":"Improved"}')).encode())

        client = LlmClient(SlowTransport())
        self.assertEqual(client.max_concurrency, 5)
        tasks = [asyncio.create_task(client.complete_json_text(self.profile, "s", "u", timeout=2.0)) for _ in range(5)]
        await asyncio.wait_for(all_started.wait(), timeout=2.0)
        self.assertEqual(client.active_requests, 5)
        with self.assertRaises(AiError) as caught:
            await client.complete_json_text(self.profile, "s", "u", timeout=2.0)
        self.assertEqual(caught.exception.code, "busy")
        self.assertEqual(started_count, 5, "The rejected request never reaches the transport")
        release.set()
        results = await asyncio.gather(*tasks)
        self.assertEqual([result["value"] for result in results], ["Improved"] * 5)
        self.assertEqual(client.active_requests, 0)
        followup = await client.complete_json_text(self.profile, "s", "u", timeout=2.0)
        self.assertEqual(followup["value"], "Improved")
        self.assertEqual(client.active_requests, 0)

        class SleepTransport:
            async def post(self, url, headers, payload, *, timeout):
                await asyncio.sleep(1)

        with self.assertRaises(AiError) as caught:
            await LlmClient(SleepTransport()).complete_json_text(self.profile, "s", "u", timeout=0.01)
        self.assertEqual(caught.exception.code, "timeout")

    async def test_background_alias_uses_a_separate_lane_from_user_requests(self):
        alias_started = asyncio.Event()
        release_alias = asyncio.Event()

        class LaneTransport:
            async def post(self, url, headers, payload, *, timeout):
                if "branch/worktree alias" in json.dumps(payload):
                    alias_started.set()
                    await release_alias.wait()
                    return TransportResponse(200, json.dumps(anthropic_envelope('{"alias":"task/demo"}')).encode())
                return TransportResponse(200, json.dumps(anthropic_envelope('{"value":"Improved"}')).encode())

        service = task_enrichment.EnrichmentService(client=LlmClient(LaneTransport()))
        alias_task = asyncio.create_task(service.generate_alias({
            "schema_version": 1, "request_id": "alias-lane", "task_id": "task-1", "title": "Demo",
        }))
        await asyncio.wait_for(alias_started.wait(), timeout=2.0)
        self.assertEqual(service.client.active_requests, 0, "Background alias does not hold a user request slot")
        self.assertEqual(service.alias_client.active_requests, 1)
        improved = await asyncio.gather(*[
            service.improve(self.request(field="checks.criteria")) for _ in range(5)
        ])
        self.assertEqual([item["after"] for item in improved], ["Improved"] * 5)
        release_alias.set()
        alias = await alias_task
        self.assertEqual(alias["alias"], "task/demo")
        self.assertEqual(service.client.active_requests, 0)
        self.assertEqual(service.alias_client.active_requests, 0)

    async def test_synthetic_test_records_metadata_only_for_the_saved_endpoint(self):
        llm = FakeLlm({"status": "ok"})
        service = task_enrichment.EnrichmentService(client=llm)
        candidate = {"endpoint": {**self.profile, "name": "Unsaved endpoint", "model": "unsaved-model"}}
        result = await service.test_connection(candidate)
        self.assertTrue(result["ok"])
        self.assertFalse(result["saved_endpoint"])
        self.assertEqual(ai_settings.load_settings()["model"], "fictional-model")
        self.assertIsNone(ai_settings.public_settings()["endpoints"][0]["last_test"])

        result = await service.test_connection(None)
        self.assertTrue(result["saved_endpoint"])
        self.assertEqual(result["endpoint_id"], "ep_test")
        self.assertTrue(result["tested_at"])
        self.assertEqual(llm.calls[-1]["timeout"], 15.0)
        self.assertIn("synthetic", llm.calls[-1]["system"].lower())
        self.assertNotIn("Provide a report", llm.calls[-1]["user"])
        self.assertTrue(ai_settings.public_settings()["endpoints"][0]["last_test"]["ok"])

        failing = task_enrichment.EnrichmentService(client=FakeLlm({"status": "wrong"}))
        with self.assertRaises(AiError):
            await failing.test_connection(None)
        last_test = ai_settings.public_settings()["endpoints"][0]["last_test"]
        self.assertFalse(last_test["ok"])
        self.assertIn("unexpected response", last_test["message"])

    async def test_draft_connection_targets_and_aliases_never_publish_configuration(self):
        llm = FakeLlm({"status": "ok"})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        config = {
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Saved", **self.profile, "model": "@local"}],
            "model_aliases": {"local": "saved-model"},
        }
        ai_settings.save_configuration(config)
        before = ai_settings.CONFIG_PATH.read_bytes()
        main.DATA_PATH.write_text('{"sentinel": true}', encoding="utf-8")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            for endpoint_id, overrides, aliases in [
                (None, {}, {"local": "new-draft-model"}),
                ("ep_test", {}, {"local": "changed-alias-model"}),
                ("ep_test", {"protocol": "openai_chat", "base_url": "http://127.0.0.1:8000/v1", "model": "editor-model"}, {}),
            ]:
                with self.subTest(endpoint_id=endpoint_id, overrides=overrides):
                    endpoint = {"name": "Draft", **self.profile, "model": "@local", **overrides}
                    payload = {"endpoint": endpoint, "model_aliases": aliases}
                    if endpoint_id:
                        payload["endpoint_id"] = endpoint_id
                    response = await client.post("/api/ai/test", json=payload)
                    self.assertEqual(response.status_code, 200, response.text)
                    self.assertFalse(response.json()["saved_endpoint"])
                    self.assertIsNone(response.json()["endpoint_id"])
                    self.assertEqual(llm.calls[-1]["profile"], {
                        "protocol": endpoint["protocol"], "base_url": endpoint["base_url"],
                        "model": aliases["local"] if endpoint["model"] == "@local" else endpoint["model"],
                    })
                    self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)

            # Missing persisted IDs remain errors, even with a candidate supplied.
            calls = len(llm.calls)
            for payload in [{"endpoint_id": "ep_deleted"}, {"endpoint_id": "ep_deleted", "endpoint": self.profile}]:
                response = await client.post("/api/ai/test", json=payload)
                self.assertEqual(response.status_code, 400)
                self.assertIn("no longer saved", response.json()["detail"]["message"])
            for payload in [
                {"endpoint": {**self.profile, "base_url": "http://example.com:8000"}},
                {"endpoint": {**self.profile, "base_url": "http://user:secret@127.0.0.1:8000"}},
                {"endpoint": {**self.profile, "api_key": "secret"}},
                {"endpoint": {**self.profile, "model": "@local"}, "model_aliases": {}},
                {"endpoint": self.profile, "model_aliases": {"local": "@nested"}},
                {"endpoint": self.profile, "model_aliases": None},
            ]:
                response = await client.post("/api/ai/test", json=payload)
                self.assertEqual(response.status_code, 400, response.text)
            self.assertEqual(len(llm.calls), calls)
            self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
            response = await client.post("/api/ai/test", json={
                "endpoint_id": "ep_test", "endpoint": {"name": "Saved", **self.profile, "model": "@local"},
                "model_aliases": {"local": "saved-model", "unrelated": "unused-draft-model"},
            })
            self.assertTrue(response.json()["saved_endpoint"])
        self.assertEqual(ai_settings.load_document()["model_aliases"], config["model_aliases"])
        self.assertEqual(main.DATA_PATH.read_text(), '{"sentinel": true}')
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_test_and_save_persists_the_tested_endpoint_and_custom_model_only_on_success(self):
        llm = FakeLlm({"status": "ok"})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        payload = {"endpoint": {"name": "DeepSeek", **self.profile, "model": "deepseek-v4.1-flash"}, "model_aliases": {"unrelated": "unsaved"}, "save_endpoint": True}
        main.DATA_PATH.write_text('{"sentinel": true}', encoding="utf-8")
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            response = await client.post("/api/ai/test", json=payload)
            self.assertEqual(response.status_code, 200, response.text)
            result = response.json()
            self.assertTrue(result["saved_endpoint"])
            saved = result["settings"]
            endpoint_id = result["endpoint_id"]
            self.assertEqual(saved["default_endpoint_id"], "ep_test")
            self.assertEqual(saved["endpoints"][0]["model"], "fictional-model")
            self.assertEqual(saved["model_aliases"], {"deepseek-v4.1-flash": "deepseek-v4.1-flash"})
            self.assertEqual(saved["endpoints"][1]["last_test"], {"ok": True, "at": result["tested_at"]})
            self.assertEqual(llm.calls[-1]["profile"]["model"], "deepseek-v4.1-flash")

            before = ai_settings.CONFIG_PATH.read_bytes()
            main.AI_SERVICE = task_enrichment.EnrichmentService(client=FakeLlm(error=AiError("proxy_offline", "Proxy offline", 503)))
            payload["endpoint_id"] = endpoint_id
            payload["endpoint"]["model"] = "failed-new-model"
            failed = await client.post("/api/ai/test", json=payload)
            self.assertEqual(failed.status_code, 503)
            self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
            main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
            with patch.object(ai_settings, "_atomic_write", side_effect=OSError("disk unavailable")):
                failed = await client.post("/api/ai/test", json=payload)
            self.assertEqual(failed.status_code, 500)
            self.assertEqual(failed.json()["detail"]["code"], "save_failed")
            self.assertEqual(ai_settings.CONFIG_PATH.read_bytes(), before)
        self.assertEqual(main.DATA_PATH.read_text(), '{"sentinel": true}')
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_test_and_save_refuses_changes_during_request_without_overwriting_them(self):
        config = {"default_endpoint_id": "ep_test", "endpoints": [{"id": "ep_test", "name": "Saved", **self.profile}], "model_aliases": {}}

        class ChangingLlm(FakeLlm):
            async def complete_json_text(inner, *args, **kwargs):
                config["endpoints"][0]["model"] = "concurrent-model"
                ai_settings.save_configuration(config)
                return await super().complete_json_text(*args, **kwargs)

        service = task_enrichment.EnrichmentService(client=ChangingLlm({"status": "ok"}))
        with self.assertRaises(AiError) as caught:
            await service.test_connection({"endpoint_id": "ep_test", "endpoint": {"name": "Candidate", **self.profile}, "save_endpoint": True})
        self.assertEqual(caught.exception.code, "configuration_changed")
        self.assertEqual(ai_settings.load_settings()["model"], "concurrent-model")
        self.assertIsNone(ai_settings.public_settings()["endpoints"][0]["last_test"])

    async def test_new_candidate_reaches_protocol_transport_without_creating_private_config(self):
        ai_settings.CONFIG_PATH.unlink()
        transport = FakeTransport([TransportResponse(200, json.dumps(chat_envelope('{"status":"ok"}')).encode())])
        service = task_enrichment.EnrichmentService(client=LlmClient(transport))
        result = await service.test_connection({
            "endpoint": {"name": "New draft", "protocol": "openai_chat", "base_url": "http://127.0.0.1:8000/openai/v1", "model": "@draft"},
            "model_aliases": {"draft": "new-model"},
        })
        self.assertTrue(result["ok"])
        self.assertFalse(result["saved_endpoint"])
        self.assertEqual(len(transport.calls), 1)
        self.assertEqual(transport.calls[0]["url"], "http://127.0.0.1:8000/openai/v1/chat/completions")
        self.assertEqual(transport.calls[0]["payload"]["model"], "new-model")
        self.assertFalse(ai_settings.CONFIG_PATH.exists())
        self.assertFalse(main.DATA_PATH.exists())
        self.assertFalse(main.BACKUP_DIR.exists())

    async def test_alias_change_during_connection_cannot_verify_saved_endpoint(self):
        config = {
            "default_endpoint_id": "ep_test",
            "endpoints": [{"id": "ep_test", "name": "Saved", **self.profile, "model": "@local"}],
            "model_aliases": {"local": "first-model"},
        }
        ai_settings.save_configuration(config)

        class ChangingLlm(FakeLlm):
            async def complete_json_text(inner, *args, **kwargs):
                config["model_aliases"]["local"] = "second-model"
                ai_settings.save_configuration(config)
                return await super().complete_json_text(*args, **kwargs)

        for error in [None, AiError("proxy_offline", "Proxy offline", 502)]:
            config["model_aliases"]["local"] = "first-model"
            ai_settings.save_configuration(config)
            service = task_enrichment.EnrichmentService(client=ChangingLlm({"status": "ok"}, error))
            if error:
                with self.assertRaises(AiError):
                    await service.test_connection({"endpoint_id": "ep_test"})
            else:
                result = await service.test_connection({"endpoint_id": "ep_test"})
                self.assertFalse(result["saved_endpoint"])
                self.assertIsNone(result["endpoint_id"])
            self.assertIsNone(ai_settings.public_settings()["endpoints"][0]["last_test"])

    async def test_field_improve_route_does_not_touch_board_files_or_publish_state(self):
        main.DATA_PATH.write_text(json.dumps({"sentinel": "unchanged", "projects": []}), encoding="utf-8")
        before = main.DATA_PATH.read_bytes()
        llm = FakeLlm({"value": "CSV reviewed and accepted by the owner."})
        main.AI_SERVICE = task_enrichment.EnrichmentService(client=llm)
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            response = await client.post("/api/ai/field-improve", json=self.request())
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["field"], "checks.criteria")
        self.assertEqual(payload["before"], "Provide a report")
        self.assertEqual(payload["after"], "CSV reviewed and accepted by the owner.")
        self.assertNotIn("projects", payload)
        self.assertEqual(main.DATA_PATH.read_bytes(), before)
        self.assertFalse((self.root / "backups").exists())

        class TaskFake:
            async def improve_task(self, body):
                return {"schema_version": 1, "request_id": body["request_id"], "task_id": body["task_id"], "prompt_version": "v", "summary": "s", "changes": [], "questions": [], "warnings": []}

        main.AI_SERVICE = TaskFake()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=main.app), base_url="http://127.0.0.1:12345") as client:
            task_response = await client.post("/api/ai/task-improve", json=self.task_request())
        self.assertEqual(task_response.status_code, 200)
        self.assertEqual(task_response.json()["changes"], [])
        self.assertEqual(main.DATA_PATH.read_bytes(), before)


if __name__ == "__main__":
    unittest.main()
