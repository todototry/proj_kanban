"""UI assets must not outlive the HTML that refers to them."""

import unittest
import json
import re
import tempfile
from pathlib import Path
from unittest.mock import patch

from starlette.requests import Request
from starlette.staticfiles import StaticFiles

import main


class StaticCacheTests(unittest.IsolatedAsyncioTestCase):
    async def get_asset(self, path, headers=()):
        request = Request({"type": "http", "method": "GET", "path": path,
                           "headers": headers})
        assets = StaticFiles(directory=main.ROOT / "static")

        async def call_next(request):
            return await assets.get_response(path.removeprefix("/static/"), request.scope)

        return await main.no_store(request, call_next)

    async def test_modules_and_styles_are_not_cached(self):
        # Exercise the real static responder and middleware without task data.
        for path in ("/static/js/app.mjs", "/static/js/workflow.mjs",
                     "/static/js/board.mjs", "/static/board.css"):
            with self.subTest(path=path):
                response = await self.get_asset(path)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.headers["cache-control"], "no-store")
                cached = await self.get_asset(path, [(b"if-none-match", response.headers["etag"].encode())])
                self.assertEqual(cached.status_code, 304)
                self.assertEqual(cached.headers["cache-control"], "no-store")

    def test_entry_script_bypasses_the_old_unversioned_cache(self):
        html = main.ui_html()
        imports = json.loads(re.search(r'<script type="importmap">(.*?)</script>', html)[1])["imports"]
        versions = {url.split("?v=")[1] for url in imports.values()}
        self.assertEqual(len(versions), 1)
        for asset in (main.ROOT / "static" / "js").glob("*.mjs"):
            self.assertIn(f"/static/js/{asset.name}", imports)
        self.assertIn(f'src="{imports["/static/js/app.mjs"]}"', html)
        self.assertEqual(imports["/static/js/check-tooltip.mjs?v=compact-progress"], imports["/static/js/check-tooltip.mjs"])

    def test_dependency_changes_invalidate_the_entire_module_graph(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            scripts = root / "static" / "js"
            scripts.mkdir(parents=True)
            (root / "static" / "board.css").write_text("")
            (scripts / "app.mjs").write_text('import "./workflow.mjs";')
            (scripts / "check-tooltip.mjs").write_text("")
            workflow = scripts / "workflow.mjs"
            workflow.write_text("export const old = true;")
            with patch.object(main, "ROOT", root):
                before = main.ui_html()
                workflow.write_text("export const todayBandwidth = true;")
                after = main.ui_html()
            self.assertNotEqual(before, after)

    def test_startup_errors_are_visible_instead_of_a_blank_board(self):
        self.assertIn('window.addEventListener("error"', main.ui_html())
        self.assertIn("The board could not load", main.ui_html())


if __name__ == "__main__":
    unittest.main()
