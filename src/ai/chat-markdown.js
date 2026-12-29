"use strict";

const MarkdownIt = require("markdown-it");
const markdown = new MarkdownIt({ html: false });
markdown.renderer.rules.image = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noopener noreferrer");
  return renderer.renderToken(tokens, index, options);
};
markdown.renderer.rules.td_open = (tokens, index, options, _env, renderer) => {
  const cell = tokens[index + 1];
  if (cell?.type === "inline" && /^[+−-]?\d[\d,.]*(?:\s*%)?$/.test(cell.content.replace(/[`*_]/g, "").trim()))
    tokens[index].attrJoin("class", "pnx-chat-number-cell");
  return renderer.renderToken(tokens, index, options);
};

const delimiters = [["$$", "$$", true], ["\\[", "\\]", true], ["\\(", "\\)", false], ["$", "$", false]];
const escaped = (text, index) => {
  let slashes = 0;
  while (index > 0 && text[--index] === "\\") slashes++;
  return slashes % 2 === 1;
};

markdown.block.ruler.before("fence", "pinakes_display_math", (state, start, limit, silent) => {
  const line = index => state.src.slice(state.bMarks[index] + state.tShift[index], state.eMarks[index]);
  const first = line(start);
  const pair = delimiters.find(([opening, , display]) => display && first.startsWith(opening));
  if (!pair || state.sCount[start] - state.blkIndent > 3) return false;
  const [opening, closing] = pair;
  const pieces = [first.slice(opening.length)];
  let end = start;
  while (!pieces.at(-1).trimEnd().endsWith(closing)) {
    if (++end >= limit) return false;
    pieces.push(line(end));
  }
  if (silent) return true;
  const last = pieces.at(-1).trimEnd();
  pieces[pieces.length - 1] = last.slice(0, -closing.length);
  const token = state.push("pinakes_math", "", 0);
  token.content = pieces.join("\n").trim();
  token.meta = { display: true };
  state.line = end + 1;
  return true;
}, { alt: ["paragraph", "reference", "blockquote", "list"] });

markdown.inline.ruler.before("escape", "pinakes_math", (state, silent) => {
  const source = state.src;
  const start = state.pos;
  const pair = delimiters.find(([opening]) => source.startsWith(opening, start));
  if (!pair) return false;
  const [opening, closing, display] = pair;
  let end = source.indexOf(closing, start + opening.length);
  while (end >= 0 && escaped(source, end)) end = source.indexOf(closing, end + closing.length);
  if (end < 0 || end >= state.posMax || end === start + opening.length) return false;
  const text = source.slice(start + opening.length, end);
  if (!display && /\n/.test(text)) return false;
  if (opening === "$" && (/^\s|\s$/.test(text) || /\d/.test(source[end + 1] || ""))) return false;
  if (!silent) {
    const token = state.push("pinakes_math", "", 0);
    token.content = text;
    token.meta = { display };
  }
  state.pos = end + closing.length;
  return true;
});

markdown.inline.ruler.after("link", "pinakes_reference", (state, silent) => {
  if (state.linkLevel || state.src[state.pos] !== "[") return false;
  const citation = state.src.slice(state.pos).match(/^\[(\d{1,3})\](?!\(|\[(?!\d{1,3}\]))/);
  if (!citation) return false;
  if (!silent) state.push("pinakes_reference", "", 0).content = citation[1];
  state.pos += citation[0].length;
  return true;
});
markdown.renderer.rules.pinakes_reference = (tokens, index) => {
  const number = tokens[index].content;
  return `<span class="pnx-chat-reference-number">[${number}]</span>`;
};

markdown.core.ruler.after("inline", "pinakes_local_references", state => {
  for (const { children } of state.tokens) {
    if (!children) continue;
    for (let index = 0; index < children.length; index++) {
      const token = children[index];
      if (token.type !== "link_open") continue;
      const href = token.attrGet("href") || "";
      if (/^(?:https?:\/\/|mailto:)/i.test(href)) continue;
      const end = children.findIndex((child, position) => position > index && child.type === "link_close");
      if (end < 0) continue;
      const legacy = href.match(/^#pnx-source-(\d+)$/);
      if (legacy) {
        const reference = new state.Token("pinakes_reference", "", 0);
        reference.content = legacy[1];
        children.splice(index, end - index + 1, reference);
      } else {
        children.splice(end, 1);
        children.splice(index, 1);
        index--;
      }
    }
  }
});

markdown.renderer.rules.pinakes_math = (tokens, index) => {
  const token = tokens[index];
  return `<span class="pnx-chat-math" data-display="${token.meta.display}">${markdown.utils.escapeHtml(token.content)}</span>`;
};

function renderChatMarkdown(element, text, dependencies) {
  element.addClass("markdown-rendered");
  if (element.nodeType !== 1) {
    element.innerHTML = markdown.render(text);
    return;
  }
  element.innerHTML = markdown.render(text);
  const formulas = [...element.querySelectorAll(".pnx-chat-math")];
  if (formulas.length && dependencies.renderMath) {
    Promise.resolve(dependencies.loadMathJax?.()).then(() => {
      if (!element.isConnected) return;
      for (const node of formulas) {
        const source = node.textContent;
        if (/\\(?:href|url|html\w*|cssId|class|style|includegraphics|require|unicode|(?:re)?newcommand|[a-z]*def)/i.test(source)) continue;
        try { node.replaceChildren(dependencies.renderMath(source, node.dataset.display === "true")); }
        catch (_) { /* Keep the LaTeX visible if it cannot be rendered. */ }
      }
      dependencies.finishRenderMath?.();
    }).catch(() => {});
  }
}

function citationClaims(text) {
  const claims = [];
  let row, header, readingHeader;
  const add = fragment => {
    const ids = [...fragment.matchAll(/\u0000(\d+)\u0000/g)].map(match => Number(match[1]));
    const claim = fragment.replace(/\u0000\d+\u0000/g, "").trim();
    if (!claim && ids.length && claims.length) claims.at(-1).ids.push(...ids);
    else if (claim || ids.length) claims.push({ claim, ids });
  };
  const addClauses = fragment => {
    let start = 0, lastEnd = 0;
    for (const marker of fragment.matchAll(/\u0000\d+\u0000/g)) {
      if (lastEnd && /[\p{L}\p{N}]/u.test(fragment.slice(lastEnd, marker.index)) &&
        /[\p{L}\p{N}]/u.test(fragment.slice(start, lastEnd).replace(/\u0000\d+\u0000/g, ""))) {
        add(fragment.slice(start, lastEnd));
        start = lastEnd;
      }
      lastEnd = marker.index + marker[0].length;
    }
    add(fragment.slice(start));
  };
  for (const token of markdown.parse(String(text || ""), {})) {
    if (token.type === "table_open") header = [];
    if (token.type === "thead_open") readingHeader = true;
    if (token.type === "thead_close") readingHeader = false;
    if (token.type === "tr_open") row = [];
    if (token.type === "tr_close") {
      if (readingHeader) header = row;
      else addClauses(row.map((cell, index) => header?.[index] && /^\s*[+−-]?\d*\.\d+|^\s*\d+(?:\.\d+)?%/.test(cell) ? `${header[index]} ${cell}` : cell).join(" "));
      row = null;
    }
    if (!token.children) continue;
    let fragment = "";
    for (const inline of token.children || []) {
      if (inline.type === "pinakes_reference") fragment += `\u0000${inline.content}\u0000`;
      if (["text", "code_inline"].includes(inline.type)) fragment += inline.content.replace(/\u0000/g, "");
      if (["softbreak", "hardbreak"].includes(inline.type)) fragment += "\n";
    }
    if (row) row.push(fragment);
    else for (const part of fragment.split(/[。！？!?；\n]|\.(?=\s)/)) addClauses(part);
  }
  return claims;
}

const citationIds = text => new Set(citationClaims(text).flatMap(item => item.ids));

function standaloneParagraphLines(text) {
  return new Set(markdown.parse(text, {}).filter(token => token.type === "paragraph_open" && token.level === 0 &&
    token.map[1] === token.map[0] + 1).map(token => token.map[0]));
}

function stableMarkdownEnd(text) {
  let fence, display, end = 0;
  for (const line of text.matchAll(/[^\n]*\n/g)) {
    const body = line[0].trim();
    const marker = body.match(/^(`{3,}|~{3,})/);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && body === marker[1]) fence = null;
    } else if (display) {
      if (body.endsWith(display)) display = null;
    } else if (marker) {
      fence = marker[1];
    } else if (body.startsWith("$$") || body.startsWith("\\[")) {
      const closing = body.startsWith("$$") ? "$$" : "\\]";
      if (body.length <= 2 || !body.endsWith(closing)) display = closing;
    } else if (!body) end = line.index + line[0].length;
  }
  return end;
}

module.exports = { renderChatMarkdown, citationIds, citationClaims, standaloneParagraphLines, stableMarkdownEnd };
