import test from "node:test";
import assert from "node:assert/strict";
import { parseInline, parseMarkdown } from "../static/js/markdown.mjs";

test("inline markdown parses formatting while keeping raw HTML literal", () => {
  const nodes = parseInline("**粗体** *斜体* `code` [link](https://example.com) <script>x</script>");
  assert.deepEqual(nodes.map((node) => node.type), ["strong", "text", "em", "text", "code", "text", "link", "text"]);
  assert.equal(nodes[0].children[0].text, "粗体");
  assert.equal(nodes[4].text, "code");
  assert.equal(nodes[6].href, "https://example.com");
  assert.ok(JSON.stringify(nodes).includes("<script>x</script>"));
});

test("unsafe markdown links stay literal text", () => {
  const nodes = parseInline("[click](javascript:alert(1))");
  assert.equal(nodes[0].type, "text");
  assert.ok(nodes[0].text.startsWith("[click]"));
});

test("block markdown parses headings, lists, tables, quotes and fences", () => {
  const blocks = parseMarkdown("# Title\n\n- one\n- two\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n> note\n\n```js\nconst x = 1;\n```");
  assert.deepEqual(blocks.map((block) => block.type), ["heading", "list", "table", "blockquote", "code"]);
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[1].items.length, 2);
  assert.deepEqual(blocks[2].header, ["A", "B"]);
  assert.equal(blocks[4].lang, "js");
  assert.equal(blocks[4].text, "const x = 1;");
});
