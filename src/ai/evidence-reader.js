"use strict";

const { selectPdfExcerpt } = require("./pdf-reading.js");

const reference = description => ({ type: "integer", minimum: 1, description });
const PAPER = reference("本轮范围中的论文编号。可从初始资料、搜索或库内关系获得。");
const SECTION = reference("目录返回的章节编号。");
const QUERY = { type: "string", maxLength: 120, description: "原文关键词。" };
const RELATION_TYPES = ["extends", "uses", "competes", "contradicts"];
const MAX_EXCERPTS = 6;
const MAX_RELATION_SOURCES = 6;

function tool(name, description, properties, required) {
  return { name, description, inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

const PINAKES_TOOLS = [
  tool("search_papers", "在本轮授权范围内检索公开论文，返回最多八篇题录与论文编号。", {
    query: { ...QUERY, description: "检索论文标题、标签、作者和公开正文。按年份筛选时可以留空。" },
    fromYear: reference("最早发表年份（含）。"), toYear: reference("最晚发表年份（含）。"),
  }, ["query"]),
  tool("get_paper_outline", "列出一篇本轮授权论文的公开章节。", { paper: PAPER }, ["paper"]),
  tool("read_paper_section", "补读指定论文的公开章节。回传的 id 可用作本轮引用。", { paper: PAPER, section: SECTION, query: QUERY }, ["paper", "section"]),
  tool("get_direction_overview", "查看授权方向的范围、年份分布和公开综述目录。提供 section 时读取该节，回传的 id 可用作本轮引用。", {
    direction: reference("本轮方向编号。"), section: SECTION, query: QUERY,
  }, ["direction"]),
  tool("get_related_papers", "列出本轮范围内的已记录论文关系。返回的关系属于库中人工记录，关联的 citation 可用作本轮引用。", {
    paper: PAPER, relatedPaper: PAPER, type: { type: "string", enum: RELATION_TYPES },
  }, ["paper"]),
  tool("read_pdf_page", "补读本轮单独授权的 PDF 页面摘录。使用范围中给出的页面编号。", {
    pdfPage: reference("本轮已授权页面的编号，与 PDF 页码不同。"),
    query: { ...QUERY, description: "页内短词或定位标识，例如 Table 2 或 Equation 6。" },
    startLine: reference("已提取页面的起始行，可用上次返回的 locator.nextLine 继续读取。"),
  }, ["pdfPage"]),
  tool("get_pdf_outline", "获取已授权关联 PDF 的页面结构目录（章节、图、表所在页码），用于先定位再精读。", {}, []),
  tool("search_authorized_pdf", "在本轮获准检索的关联 PDF 全文中查找候选页。建议用原文关键词或表图编号。", { query: QUERY }, ["query"]),
  tool("read_authorized_pdf", "读取已授权关联 PDF 的指定页。只返回有限摘录；可引用返回的 id。", {
    page: reference("PDF 的实际页码。"), query: QUERY, startLine: reference("同页后续读取的行号。"),
  }, ["page"]),
  tool("view_pdf_page", "将已授权关联 PDF 的指定页渲染为图像，用于查看架构图、曲线图、复杂多行公式或扫描表格。", {
    page: reference("PDF 的实际页码。"),
  }, ["page"]),
];

const outline = blocks => blocks.slice(0, 120).map((block, index) => ({ section: index + 1, title: block.section }));

function createEvidenceAccess({ papers, initialPaths, directions, pdfPages, edges, search, firstId }) {
  const numbered = new Map(papers.map((paper, index) => [paper.path, { paper: index + 1, title: paper.title, year: paper.year }]));
  const scope = {
    paperCount: papers.length,
    initialPapers: initialPaths.map(path => numbered.get(path)).filter(Boolean),
    directions: directions.map((entry, index) => ({ direction: index + 1, title: entry.title, paperCount: entry.paperCount, filtered: entry.filtered || undefined })),
    pdfPages: pdfPages.map((entry, index) => ({ pdfPage: index + 1, title: entry.title, page: entry.page })),
  };
  const relations = new Map();
  for (const edge of edges || []) {
    if (!numbered.has(edge.src) || !numbered.has(edge.dst) || !RELATION_TYPES.includes(edge.type)) continue;
    for (const path of [edge.src, edge.dst]) {
      if (!relations.has(path)) relations.set(path, []);
      relations.get(path).push(edge);
    }
  }

  function start(pdfDocument, { renderPdfImage } = {}) {
    const issued = new Map();
    let calls = 0, excerpts = 0, relationSources = 0, imageCount = 0;
    const MAX_IMAGES = 3;
    function publish(key, source, onRead) {
      if (issued.has(key)) return issued.get(key);
      if (source.kind === "relation") {
        if (relationSources >= MAX_RELATION_SOURCES) return null;
        relationSources++;
      } else {
        if (excerpts >= (pdfDocument ? 12 : MAX_EXCERPTS)) throw new Error(pdfDocument ? "本轮最多补读十二处摘录。" : "本轮最多补读六处摘录。");
        excerpts++;
      }
      const entry = { ...source, id: firstId + issued.size, supplemental: true };
      onRead(entry);
      const { path, ...publicSource } = entry;
      issued.set(key, publicSource);
      return publicSource;
    }

    function passage(key, source, text, query, onRead) {
      const searchText = typeof query === "string" ? query.slice(0, 120).trim().toLowerCase() : "";
      const at = searchText ? text.toLowerCase().indexOf(searchText) : -1;
      if (searchText && at < 0) throw new Error("此章节没有匹配该关键词。可以换词或留空读取开头。");
      const startAt = Math.max(0, at - 250);
      const body = text.slice(startAt, startAt + 1500);
      return publish(`${key}/${startAt}`, { ...source, body, truncated: source.truncated || startAt > 0 || body.length < text.length || undefined }, onRead);
    }

    function pdfPassage(page, key, args, onRead) {
      const { body, ...source } = page;
      const { matched, ...result } = selectPdfExcerpt(body, args.query || "", 3500, { startLine: args.startLine });
      if (args.query?.trim() && !args.startLine && !matched) throw new Error("本页没有匹配该位置。可以换词，或留空读取。");
      const { startLine, endLine, label } = result.locator;
      return publish(`${key}/${startLine}/${endLine}/${label || args.query || ""}`, { ...source, ...result }, onRead);
    }

    function call(name, args, onRead) {
      if (++calls > (pdfDocument ? 32 : 16)) throw new Error("已达到本轮补读次数上限。");
      const schema = PINAKES_TOOLS.find(spec => spec.name === name)?.inputSchema;
      if (!schema || !args || typeof args !== "object" || Array.isArray(args) ||
        schema.required.some(key => !Object.hasOwn(args, key)) || Object.entries(args).some(([key, value]) => {
          const property = schema.properties[key];
          return !Object.hasOwn(schema.properties, key) || (property.type === "integer" ? !Number.isSafeInteger(value) || value < 1 :
            typeof value !== "string" || value.length > (property.maxLength || 120) || (property.enum && !property.enum.includes(value)));
        })) throw new Error("补读参数无效。");

      if (name === "search_papers") {
        if (args.fromYear > args.toYear) throw new Error("起始年份不能晚于结束年份。");
        const candidates = papers.filter(paper => (!args.fromYear || Number(paper.year) >= args.fromYear) &&
          (!args.toYear || Number(paper.year) <= args.toYear));
        const q = args.query.trim();
        const matches = q ? search(candidates, q) : candidates.sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0));
        return { matches: matches.slice(0, 8).map(paper => numbered.get(paper.path)), totalMatches: matches.length };
      }
      if (name === "get_direction_overview") {
        const direction = directions[args.direction - 1];
        if (!direction) throw new Error("该方向不在本轮授权范围内。");
        if (!args.section) return { ...scope.directions[args.direction - 1], years: direction.years,
          undated: direction.undated, sections: outline(direction.blocks) };
        const block = args.section <= 120 && direction.blocks[args.section - 1];
        if (!block) throw new Error("该方向章节不在本轮授权范围内。");
        return passage(`direction/${args.direction}/${args.section}`, { kind: "direction", path: direction.path,
          title: direction.title, section: block.section }, block.body, args.query, onRead);
      }
      if (name === "read_pdf_page") {
        const page = pdfPages[args.pdfPage - 1];
        if (!page) throw new Error("该 PDF 页面未获得本轮授权。");
        return pdfPassage(page, `pdf/${args.pdfPage}`, args, onRead);
      }
      if (name === "get_pdf_outline") {
        if (!pdfDocument) throw new Error("本轮未获准检索 PDF 全文。");
        return pdfDocument.outline || { pageCount: pdfDocument.pageCount, sections: [], figures: [], tables: [] };
      }
      if (name === "view_pdf_page") {
        if (!pdfDocument) throw new Error("本轮未获准检索 PDF 全文。");
        if (typeof renderPdfImage !== "function") throw new Error("当前通道暂不支持渲染 PDF 页面图像，请改用 read_authorized_pdf 读取文字。");
        if (args.page > pdfDocument.pageCount) throw new Error("页码超出当前 PDF 总页数。");
        if (imageCount >= MAX_IMAGES) throw new Error("本轮最多查看三页 PDF 图像。");
        return Promise.resolve().then(() => renderPdfImage(pdfDocument.path, args.page)).then(rendered => {
          imageCount++;
          const published = publish(`image/${args.page}`, {
            kind: "pdf",
            path: pdfDocument.path,
            title: pdfDocument.title,
            page: args.page,
            body: `[PDF 第 ${args.page} 页图像]`,
            locator: { label: "页面图像" },
          }, onRead);
          return {
            id: published?.id,
            page: args.page,
            title: pdfDocument.title,
            _image: { dataUrl: rendered.dataUrl, label: `${pdfDocument.title} · 第 ${args.page} 页` },
          };
        });
      }
      if (name === "search_authorized_pdf" || name === "read_authorized_pdf") {
        if (!pdfDocument) throw new Error("本轮未获准检索 PDF 全文。");
        if (name === "search_authorized_pdf") return { pages: pdfDocument.search(args.query) };
        const body = pdfDocument.read(args.page);
        if (!body?.trim()) throw new Error("该页没有可读取文字，或页码超出范围。");
        return pdfPassage({ kind: "pdf", title: pdfDocument.title, path: pdfDocument.path, page: args.page, body },
          `original/${args.page}`, args, onRead);
      }

      const paper = papers[args.paper - 1];
      if (!paper) throw new Error("该论文不在本轮授权范围内。");
      if (name === "get_paper_outline") return outline(paper.blocks);
      if (name === "get_related_papers") {
        const related = args.relatedPaper && papers[args.relatedPaper - 1];
        if (args.relatedPaper && !related) throw new Error("该论文不在本轮授权范围内。");
        const matches = (relations.get(paper.path) || []).filter(edge => (!args.type || edge.type === args.type) &&
          (!related || edge.src === related.path || edge.dst === related.path));
        return { totalMatches: matches.length, relations: matches.slice(0, 6).map(edge => {
          const outgoing = paper.path === edge.src;
          const origin = numbered.get(edge.src), target = numbered.get(edge.dst);
          const citation = publish(`relation/${origin.paper}/${target.paper}/${edge.type}`, { kind: "relation", path: edge.src,
            title: origin.title, body: `库内已记录关系：${origin.title} ${edge.type} ${target.title}。` }, onRead);
          return { ...(outgoing ? target : origin), type: edge.type, direction: outgoing ? "out" : "in", citation: citation?.id };
        }) };
      }

      const block = args.section <= 120 && paper.blocks[args.section - 1];
      if (!block) throw new Error("该论文章节不在本轮授权范围内。");
      return passage(`paper/${args.paper}/${args.section}`, { kind: "paper", path: paper.path, title: paper.title,
        year: paper.year, section: block.section }, block.body, args.query, onRead);
    }
    return { call };
  }
  return { scope, start };
}

module.exports = { PINAKES_TOOLS, createEvidenceAccess };
