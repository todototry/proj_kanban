import { el } from "./ui.mjs";

const SAFE_LINK = /^(https?:|mailto:)/i;

/** Parse inline Markdown into text/format nodes. Raw HTML stays literal text. */
export function parseInline(text) {
  const source = String(text ?? "");
  const nodes = [];
  let textBuffer = "";
  let index = 0;
  const flush = () => { if (textBuffer) { nodes.push({ type: "text", text: textBuffer }); textBuffer = ""; } };
  while (index < source.length) {
    if (source[index] === "\\" && index + 1 < source.length) {
      textBuffer += source[index + 1];
      index += 2;
      continue;
    }
    if (source[index] === "`") {
      const end = source.indexOf("`", index + 1);
      if (end > index) {
        flush();
        nodes.push({ type: "code", text: source.slice(index + 1, end) });
        index = end + 1;
        continue;
      }
    }
    let matched = false;
    for (const [marker, type] of [["**", "strong"], ["__", "strong"], ["~~", "del"], ["*", "em"], ["_", "em"]]) {
      if (!source.startsWith(marker, index)) continue;
      const end = source.indexOf(marker, index + marker.length);
      if (end > index + marker.length) {
        flush();
        nodes.push({ type, children: parseInline(source.slice(index + marker.length, end)) });
        index = end + marker.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;
    if (source[index] === "[") {
      const match = /^\[([^\]]+)\]\(([^)\s]+)\)/.exec(source.slice(index));
      if (match) {
        flush();
        if (SAFE_LINK.test(match[2])) nodes.push({ type: "link", href: match[2], children: parseInline(match[1]) });
        else nodes.push({ type: "text", text: match[0] });
        index += match[0].length;
        continue;
      }
    }
    textBuffer += source[index];
    index += 1;
  }
  flush();
  return nodes;
}

function isTableSeparator(line) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function splitTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isBlockStart(lines, index) {
  const line = lines[index] ?? "";
  return /^\s*```/.test(line)
    || /^#{1,6}\s+/.test(line)
    || /^\s*(?:[-*+]|\d+[.)])\s+/.test(line)
    || /^>\s?/.test(line)
    || /^(?:---|\*\*\*|___)\s*$/.test(line)
    || (line.includes("|") && isTableSeparator(lines[index + 1] ?? ""));
}

/** Parse a small, safe subset of Markdown into plain blocks. */
export function parseMarkdown(source) {
  const lines = String(source ?? "").replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }
    const fence = /^\s*```\s*([\w+-]*)\s*$/.exec(line);
    if (fence) {
      const code = [];
      index += 1;
      while (index < lines.length && !/^\s*```\s*$/.test(lines[index])) code.push(lines[index++]);
      if (index < lines.length) index += 1;
      blocks.push({ type: "code", lang: fence[1], text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, children: parseInline(heading[2].trim()) });
      index += 1;
      continue;
    }
    if (/^(?:---|\*\*\*|___)\s*$/.test(line)) { blocks.push({ type: "hr" }); index += 1; continue; }
    if (/^>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) quote.push(lines[index++].replace(/^>\s?/, ""));
      blocks.push({ type: "blockquote", blocks: parseMarkdown(quote.join("\n")) });
      continue;
    }
    if (line.includes("|") && isTableSeparator(lines[index + 1] ?? "")) {
      const header = splitTableRow(line);
      index += 2;
      const rows = [];
      while (index < lines.length && lines[index].trim() && lines[index].includes("|")) rows.push(splitTableRow(lines[index++]));
      blocks.push({ type: "table", header, rows });
      continue;
    }
    const listMatch = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (listMatch) {
      const ordered = /\d/.test(listMatch[2]);
      const items = [];
      while (index < lines.length) {
        const match = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(lines[index]);
        if (!match) break;
        items.push(match[3]);
        index += 1;
      }
      blocks.push({ type: "list", ordered, items: items.map((item) => parseInline(item)) });
      continue;
    }
    const paragraph = [line.trimEnd()];
    index += 1;
    while (index < lines.length && lines[index].trim() && !isBlockStart(lines, index)) paragraph.push(lines[index++].trimEnd());
    blocks.push({ type: "paragraph", lines: paragraph.map((item) => parseInline(item)) });
  }
  return blocks;
}

function appendInline(parent, nodes) {
  for (const node of nodes) {
    if (node.type === "text") parent.append(node.text);
    else if (node.type === "strong") parent.append(el("strong", {}, [renderInlineNodes(node.children)]));
    else if (node.type === "em") parent.append(el("em", {}, [renderInlineNodes(node.children)]));
    else if (node.type === "del") parent.append(el("del", {}, [renderInlineNodes(node.children)]));
    else if (node.type === "code") parent.append(el("code", {}, [node.text]));
    else if (node.type === "link") parent.append(el("a", { href: node.href, target: "_blank", rel: "noopener noreferrer" }, [renderInlineNodes(node.children)]));
  }
}

function renderInlineNodes(nodes) {
  const fragment = document.createDocumentFragment();
  appendInline(fragment, nodes);
  return fragment;
}

function renderBlock(block) {
  if (block.type === "heading") {
    const node = el(`h${block.level}`, {});
    appendInline(node, block.children);
    return node;
  }
  if (block.type === "paragraph") {
    const node = el("p", {});
    block.lines.forEach((line, index) => {
      if (index) node.append(el("br"));
      appendInline(node, line);
    });
    return node;
  }
  if (block.type === "code") return el("pre", { class: "md-code" }, [el("code", {}, [block.text])]);
  if (block.type === "hr") return el("hr", {});
  if (block.type === "list") return el(block.ordered ? "ol" : "ul", {}, block.items.map((item) => {
    const li = el("li", {});
    appendInline(li, item);
    return li;
  }));
  if (block.type === "blockquote") return el("blockquote", {}, block.blocks.map(renderBlock));
  if (block.type === "table") {
    const table = el("table", {});
    const head = el("thead", {}, [el("tr", {}, block.header.map((cell) => {
      const node = el("th", {});
      appendInline(node, parseInline(cell));
      return node;
    }))]);
    const body = el("tbody", {}, block.rows.map((row) => el("tr", {}, row.map((cell) => {
      const node = el("td", {});
      appendInline(node, parseInline(cell));
      return node;
    }))));
    table.append(head, body);
    return el("div", { class: "md-table-wrap" }, [table]);
  }
  return el("p", {}, [""]);
}

export function renderMarkdown(source) {
  const container = el("div", { class: "markdown-body" });
  for (const block of parseMarkdown(source)) container.append(renderBlock(block));
  return container;
}
