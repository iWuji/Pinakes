"use strict";

const { declinesLibrarySearch } = require("./research-methods.js");
const { digest } = require("./thread-evidence.js");
const { directionCatalog } = require("../components/directions.js");
const { publicSections, safeBody } = require("../share-bundle.js");
const { markdownHeadings } = require("../markdown-headings.js");
const { citationIds } = require("./chat-markdown.js");
const { SMALL_TALK, listedPaper } = require("./history-context.js");
const { createEvidenceAccess } = require("./evidence-reader.js");
const { extractPdfPage, selectPdfExcerpt } = require("./pdf-reading.js");
const { identityOf, paperIdentityMatches } = require("../paper-identity.js");
const { researchDraftQuestion } = require("./research-draft-input.js");

const normalize = text => String(text || "").normalize("NFKC").toLowerCase();
const REVIEW = [[/^(方向综述|研究综述|研究问题|主要技术路线|当前关注的问题|方法演进|评测条件|开放问题)$/, "方向综述"]];
const TOPIC = [[/^(概览|整体综述|综述|摘要|研究背景|研究问题|核心问题|研究路线|主要结论|开放问题|综合分析|研究综述|论文与发现|方法|方法对比|证据|实验|讨论|结论|参考论文|参考文献|overview)$/i, "专题资料"]];
// Active public reviews often use numbered chapter titles instead of template labels.
const ACTIVE_TOPIC = [...TOPIC, [/^(?:[一二三四五六七八九十百]+、|\d+[、.．]\s*)\s*[^\s\d]/, "专题章节", "title"]];
const FOLLOW_UP = /(?:这篇|上一篇|前者|后者|上述|上轮|刚才|继续|接着|其余不变|改(?:成|为)|重算|按这个|换成|重新算|沿用|第[一二三四五六七八九十\d]+个|什么区别|再说|\b(?:it|this|that|those|continue|recalculate|recompute|the former|the latter|the (?:first|second|third))\b)/i;
const SECTION_CONCEPTS = [
  [/冷启动|新物品|新品|未见物品|没[有过]*交互|无交互|零交互|cold[ -]?start|unseen items?|zero[ -]?interaction/i,
    /冷启动|候选构造|新品|前缀匹配|cold[ -]?start|unseen items?|zero[ -]?interaction/i, ["冷启动", "候选构造", "新物品", "cold start", "unseen item"]],
  [/编码|量化|几位|tokeniz|quantiz|codebook|semantic id/i,
    /编码|量化|编.{0,5}(?:ID|码)|消歧|tokeniz|quantiz|codebook|semantic id/i, ["残差量化", "消歧", "quantization", "collision"]],
  [/消融|去掉|去除|移除|替换|贡献了多少|ablation|remov/i,
    /消融|模块贡献|去除|替换|ablation/i, ["消融", "ablation"]],
  [/召回|入列|检索|retri[e]?v|candidate/i,
    /召回|候选构造|候选生成|生成目标|搜索|retri[e]?v|candidate/i, ["候选", "召回", "retrieval"]],
];
const PAPER_READABLE = [[/^(整体综述|整体概括|论文概览|摘要|overview|abstract|论文细节|论文详情|paper details|研究背景|方法|实验|实验设置|实验结果|消融实验|评测|局限|讨论|结论|introduction|method(?:ology)?s?|experiments?|results?|evaluation|limitations?|discussion|conclusions?)$/i, "公开内容"]];
const ORDINAL = /第[一二三四五六七八九十\d]+(?:个|篇|项|组|种|轮)|\b(?:the )?(?:first|second|third|fourth) (?:paper|experiment|method|study|result)\b/i;
const EVIDENCE = {
  setup: /设置|设定|配置|候选|切分|数据集|实验条件|评测协议|setup|protocol|dataset|split|candidate/i,
  result: /评测|实验结果|分组结果|命中率|重算|重新算|recalculate|recompute|基线|消融|指标|提升|显著性|recall|ndcg|result|baseline|ablation|metric|performance/i,
  method: /方法|机制|架构|原理|算法|框架|技术路线|method|mechanism|algorithm|architecture|framework/i,
  limits: /局限|不足|失败|泛化|适用范围|可比|不能证明|limitations?|generalizability|failure|robustness/i,
  conclusion: /结论|发现|讨论|综述|总结|conclusion|finding|discussion|overview|summary/i,
};
const TIMELINE = /演进|历史|发展|脉络|代表|综述|进展|时间线|近年|最近|timeline|evolution|survey/i;
const META_ONLY = /(?:多少|篇数|分布|年份|统计|how many|count|distribution)/i;
const DIRECTION_QUESTIONS = [
  ["recent", /最近|新进展|最新|recent|latest/i, ["进展", "改进", "实验"]],
  ["timeline", /演进|历史|脉络|时间线|timeline|evolution/i, ["方法", "技术路线"]],
  ["evaluation", /对比.{0,8}评测|比较.{0,8}评测|评测条件|评测口径|实验设置|benchmark|evaluation protocols?/i, ["实验设置", "数据集", "指标"]],
  ["research", /新.{0,4}研究|开放问题|做什么|尚未解决|open questions?|research ideas?/i, ["开放问题", "局限", "失败"]],
  ["limits", /局限|不足|失败|矛盾|瓶颈|limitations?|failures?/i, ["局限", "失败", "消融", "限制", "limitation"]],
  ["reading", /精读|读哪|值得读|推荐读|reading list|reading order/i, ["方法", "实验"]],
  ["definition", /研究什么|是什么|总结|综述|概览|survey|overview/i, ["研究问题", "方法", "背景"]],
];
const DIRECTION_REPORTS = {
  definition: "按研究问题和技术路线组织。使用代表性论文的具体章节支撑每条主要判断。",
  timeline: "按阶段给出关键论文、方法变化和验证证据。只有库内关系明确时才说论文之间存在继承或复用。",
  recent: "说明最初覆盖的年份和近期变化。按证据区分首次提出的做法和后续改进。",
  evaluation: "按数据集、切分、候选集、指标口径和结果做简短证据对比，标明哪些结果无法直接比较。",
  limits: "把论文明确报告的局限与综合推断分开，至少说明缺了哪些实验或证据。",
  reading: "按基础方法、关键证据和深入阅读整理顺序，并说明每篇值得读的理由。",
  research: "按开放问题、现有证据、待验证假设及最小验证对照整理。不要把没有搜到的文献当作全领域空白。",
};
const STOPWORDS = new Set("what how why tell paper papers about which effects please explain show their your when with that this are from 哪些 论文 这个 这些 如何 怎么 是否 什么 分析 效果 影响 一下 以及 可以 用过 使用 方法 结果 区别".split(" "));
const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
const publicCache = new WeakMap();
const PUBLIC_CACHE_IDLE_MS = 3 * 60 * 1000;

function queryTerms(question) {
  const normalized = normalize(question);
  const words = segmenter ? [...segmenter.segment(normalized)].filter(part => part.isWordLike).map(part => part.segment)
    : normalized.match(/[a-z0-9][a-z0-9_-]+|\p{Script=Han}+/gu) || [];
  const fragments = [];
  for (const phrase of normalized.match(/\p{Script=Han}{2,}/gu) || []) {
    for (const length of [4, 3, 2]) {
      for (let pos = 0; pos + length <= phrase.length && fragments.length < 90; pos++) fragments.push(phrase.slice(pos, pos + length));
    }
  }
  return [...new Set([...words, ...fragments])].filter(word => word.length >= 2 && !STOPWORDS.has(word)).slice(0, 105);
}

function passages(text) {
  const headings = markdownHeadings(text);
  return headings.flatMap((heading, index) => {
    const body = text.slice(heading.contentStart, headings[index + 1]?.start).trim();
    return body ? [{ section: heading.title, body, normalized: normalize(body + "\n" + heading.title) }] : [];
  });
}

function publicLibrary(service, state, parseFrontmatter) {
  const papers = [...state.index.nodes.values()].filter(node => node.kind === "paper");
  const names = new Set(papers.map(node => node.basename));
  const cached = publicCache.get(service);
  const reuse = cached?.names.size === names.size && [...names].every(name => cached.names.has(name)) ? cached.papers : new Map();
  const paperData = new Map();
  const records = new Map(state.records.map(record => [record.path, record.content]));
  for (const node of papers) {
    const raw = records.get(node.path) || "";
    const previous = reuse.get(node.path);
    if (previous?.raw === raw) { paperData.set(node.path, previous); continue; }
    const fm = parseFrontmatter(raw);
    const blocks = passages(publicSections(raw, names, PAPER_READABLE, true));
    const summary = safeBody(fm.summary || node.summary || "", names).trim();
    const title = fm.title || node.title || node.basename;
    paperData.set(node.path, { raw, path: node.path, title, year: fm.year || node.year, importance: Number(fm.importance || node.importance || 0), authors: fm.authors || [],
      summary, blocks, normalized: normalize([title, ...((fm.tags || [])), ...(fm.authors || []), summary].join(" ")) });
  }
  clearTimeout(cached?.timer);
  const timer = setTimeout(() => publicCache.delete(service), PUBLIC_CACHE_IDLE_MS);
  timer.unref?.();
  publicCache.set(service, { names, papers: paperData, timer });
  return { paperData, records, names };
}

function makeRanker(papers, terms) {
  const docs = papers.map(paper => {
    const matches = terms.filter(term => paper.normalized.includes(term) || paper.blocks.some(block => block.normalized.includes(term)));
    return { paper, matches };
  });
  const frequency = new Map();
  for (const { matches } of docs) for (const term of matches) frequency.set(term, (frequency.get(term) || 0) + 1);
  const weight = term => (1 + Math.log1p(papers.length / (frequency.get(term) || 1))) * Math.min(4, term.length);
  const rank = docs.map(({ paper, matches }) => ({ paper, score: matches.reduce((score, term) =>
    score + weight(term) * (paper.normalized.includes(term) ? 1.7 : 1), 0) }))
    .filter(hit => hit.score > 0).sort((a, b) => b.score - a.score);
  return { rank, weight };
}

function searchAuthorizedPapers(papers, query) {
  const phrase = normalize(query);
  const exact = papers.filter(paper => paper.normalized.includes(phrase) || paper.blocks.some(block => block.normalized.includes(phrase)));
  const { rank } = makeRanker(papers, queryTerms(query));
  return [...new Set([...exact, ...rank.map(hit => hit.paper)])];
}

async function researchDraftSources(service, parseFrontmatter, question) {
  const query = researchDraftQuestion(question);
  if (!query) return { options: [], candidates: [] };
  const state = await service.snapshot({ reuseRecords: true });
  const { paperData } = publicLibrary(service, state, parseFrontmatter);
  const catalog = directionCatalog(service, state);
  const terms = queryTerms(query);
  const papers = [...paperData.values()].filter(paper => !parseFrontmatter(paper.raw).archived);
  const { rank, weight } = makeRanker(papers, terms);
  const directionCounts = new Map();
  for (const { paper } of rank) {
    const path = catalog.byPaper.get(paper.path)?.path;
    if (path) directionCounts.set(path, (directionCounts.get(path) || 0) + 1);
  }
  const seen = [];
  const candidates = [];
  for (const { paper } of rank) {
    const passages = paperSources(paper, undefined, terms, weight, ["method", "setup", "result", "limits"], [], 4, false)
      .filter(item => item.section && item.body.length >= 45 &&
        !/^(?:摘要|abstract|整体综述|整体概括|论文概览|overview)$/i.test(item.section))
      .map(({ extract, ...source }) => ({ ...source, body: (extract ? extract(1150) : source.body)
        .replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, name, alias) => alias || name.split("/").pop()) }));
    const identity = identityOf({ ...paper, ...parseFrontmatter(paper.raw) });
    const candidate = { title: paper.title, path: paper.path, year: paper.year, summary: paper.summary.slice(0, 380), passages };
    const duplicate = seen.findIndex(other => paperIdentityMatches(identity, other).length);
    if (duplicate < 0) {
      seen.push(identity);
      candidates.push(candidate);
    } else if (!candidates[duplicate].passages.length && passages.length) {
      candidates[duplicate] = candidate;
    }
  }
  candidates.sort((a, b) => Number(Boolean(b.passages.length)) - Number(Boolean(a.passages.length)));
  return { options: catalog.directions.map(({ path, fullLabel }) => ({
    path, label: fullLabel, matches: directionCounts.get(path) || 0,
  })), count: candidates.length, candidates: candidates.slice(0, 16) };
}

function excerpt(block, terms, length = 1050) {
  if (block.body.length <= length) return block.body;
  const needle = [...terms].sort((a, b) => b.length - a.length).find(term => normalize(block.body).includes(term));
  if (!needle) return block.body.slice(0, length);
  const at = normalize(block.body).indexOf(needle);
  const start = Math.max(0, at - Math.floor(length / 4));
  return block.body.slice(start, start + length);
}

function evidenceFocus(question, comparing, intent) {
  const focus = Object.keys(EVIDENCE).filter(key => EVIDENCE[key].test(question));
  if (focus.includes("setup") || focus.includes("result") || (comparing && !focus.length))
    return [...new Set(["setup", "result", ...focus])];
  if (focus.length) return focus;
  return ({ recent: ["result", "conclusion"], timeline: ["method", "conclusion"], evaluation: ["setup", "result"], limits: ["limits", "result"],
    reading: ["method", "result"], research: ["limits", "conclusion"], definition: ["conclusion", "method"] })[intent] || [];
}

function paperSources(paper, section, terms, weight, focus, concepts, count, includeMetadata) {
  const sorted = paper.blocks.map(block => ({
    block, score: terms.reduce((score, term) =>
      score + (block.normalized.includes(term) ? weight(term) * (normalize(block.section).includes(term) ? 2.5 : 1) : 0), 0),
  })).sort((a, b) => b.score - a.score);
  const shared = { kind: "paper", path: paper.path, title: paper.title, year: paper.year };
  const selected = new Set();
  const current = sorted.find(({ block }) => section === block.section);
  if (current) selected.add(current);
  for (const [, pattern] of concepts) {
    const best = sorted.find(({ block }) => pattern.test(block.section)) || sorted.find(({ block }) => pattern.test(block.body));
    if (best) selected.add(best);
  }
  for (const key of focus) {
    const match = sorted.find(({ block }) => EVIDENCE[key].test(block.section)) ||
      sorted.find(({ block }) => EVIDENCE[key].test(block.body));
    if (match) selected.add(match);
  }
  for (const candidate of sorted) selected.add(candidate);
  const metadata = { ...shared, body: [paper.summary, paper.authors.length && "作者：" + paper.authors.join("、")]
    .filter(Boolean).join("\n").slice(0, 460) };
  if (!selected.size) return [metadata];
  const passages = [...selected].slice(0, count).map(({ block }) => ({ ...shared, section: block.section,
    body: block.body.slice(0, 1050), extract: size => excerpt(block, terms, size), truncated: block.body.length > 1050 || undefined }));
  if (includeMetadata && metadata.body) passages.push(metadata);
  return passages;
}

function allocateSources(groups, limit) {
  const remaining = new Map(groups.map(group => [group, group.reduce((sum, source) => sum + source.body.length, 0)]));
  const budget = new Map();
  // Share the budget evenly, redistributing the unused share of shorter groups.
  while (remaining.size && limit > 0) {
    const share = Math.ceil(limit / remaining.size);
    for (const [group, needed] of remaining) {
      const amount = Math.min(needed, share, limit);
      budget.set(group, (budget.get(group) || 0) + amount);
      limit -= amount;
      if (needed === amount) remaining.delete(group);
      else remaining.set(group, needed - amount);
    }
  }
  return budget;
}

function balanceEvidence(groups, supporting, total) {
  const pdfBudget = Math.min(5200, supporting.reduce((sum, item) => sum + (item.kind === "pdf" ? item.body.length : 0), 0));
  const margin = Math.min(groups.length ? Math.max(2300, pdfBudget) : total, supporting.reduce((sum, item) => sum + item.body.length, 0));
  const budget = allocateSources(groups, total - margin);
  const supportingBudget = allocateSources(supporting.map(item => [item]), total - [...budget.values()].reduce((sum, value) => sum + value, 0));
  const sizes = new Map();
  for (const [group, size] of budget) for (const [block, length] of allocateSources(group.map(item => [item]), size)) sizes.set(block[0], length);
  for (const [block, length] of supportingBudget) sizes.set(block[0], length);
  const ranked = [ ...supporting.filter(item => item.selection), ...groups.map(group => group[0]),
    ...supporting.filter(item => !item.selection) ];
  for (let index = 1; index < Math.max(0, ...groups.map(group => group.length)); index++)
    for (const group of groups) if (group[index]) ranked.push(group[index]);
  return ranked.map(({ extract, ...source }, index) => {
    const size = sizes.get(ranked[index]) || 0;
    const result = size && extract ? extract(size) : source.body.slice(0, size);
    const snippet = typeof result === "string" ? { body: result, truncated: source.truncated || size < source.body.length || undefined } :
      { body: result.body, truncated: result.truncated, incompleteTarget: result.incompleteTarget, locator: result.locator };
    return { ...source, ...snippet, id: index + 1 };
  });
}

function referencesTopic(raw, paperData) {
  const matches = new Set([...raw.matchAll(/\[\[([^\]|#]+)(?:[^\]]*)\]\]/g)].map(match => match[1].trim().replace(/\.md$/i, "")));
  return [...paperData.keys()].filter(path => matches.has(path.slice(0, -3)) || matches.has(path.split("/").pop().slice(0, -3)));
}

function mentionedPaper(text, title) {
  const name = normalize(String(title).replace(/^【\d{4}】\s*/, ""));
  const shortName = name.split(/[:：]/, 1)[0];
  return name.length > 1 && (text.includes(name) || (shortName.length >= 2 && text.includes(shortName)));
}

// Use only declared edges for explicit bibliography lookups. Do not open the
// neighbours' bodies or infer a relation from a normal wiki link.
function relationLookup(index, context, question) {
  if (context.type !== "paper" || context.selection || context.filtered || context.paths ||
      !/(?:哪些|列出|列举|列题名|列标题|which papers|list papers)/i.test(question) ||
      !/(?:关系|关联|竞争|继承|复用|矛盾|extends|uses|competes|contradicts)/i.test(question) ||
      !/(?:wiki|库中|库里|知识库|关系图|已记录|只列)/i.test(question) ||
      /(?:为什么|原因|分析|对比|比较|总结|依据|实验|笔记|写入|详解|评审|why|compare|explain)/i.test(question)) return;
  const root = index.nodes.get(context.path);
  if (root?.kind !== "paper") return;
  const sources = [];
  for (const { src, dst, type } of index.edges || []) {
    if ((src !== root.path && dst !== root.path) || !["extends", "uses", "competes", "contradicts"].includes(type)) continue;
    const other = index.nodes.get(src === root.path ? dst : src);
    if (other?.kind !== "paper") continue;
    const title = other.title || other.basename;
    sources.push({ kind: "relation", path: root.path, title, id: sources.length + 1,
      body: src === root.path ? '当前论文 ' + type + ' ' + title : title + ' ' + type + ' 当前论文' });
    if (sources.length > 60) return;
  }
  if (!sources.length) return;
  return { relationsOnly: true, preview: sources, sources: sources.map(({ body, ...source }) => source),
    prompt: question + "\n仅按当前论文的 Wiki 已记录关系回答，区分方向，不推测未记录关系。\n" +
      JSON.stringify({ title: context.title, relations: sources.map(({ id, body }) => ({ id, body })) }) };
}

async function buildChatTurn({ service, vault, parseFrontmatter, readPdfPage = extractPdfPage }, context, question, attachments = [], previous) {
  if (SMALL_TALK.test(question.trim()) || (["general", "idea"].includes(context.type) && !attachments.length)) return { prompt: question, sources: [] };
  if (context.filtered && !Array.isArray(context.paths)) throw new Error("请回到原来的筛选范围，再预览或发送资料。");
  const state = await service.snapshot({ reuseRecords: true });
  const localOnly = declinesLibrarySearch(question);
  const lookup = !localOnly && !attachments.length && relationLookup(state.index, context, question);
  if (lookup) return lookup;
  const { paperData, records, names } = publicLibrary(service, state, parseFrontmatter);
  const catalog = directionCatalog(service, state);
  const fromDirection = path => {
    const dir = catalog.byPath.get(path);
    return [...paperData.keys()].filter(key => dir && catalog.byPaper.get(key) === dir);
  };
  const raw = records.get(context.path) || "";
  const type = context.type;
  let paths = context.paths || [];
  const explicit = new Set();
  if (type === "paper" || type === "pdf") {
    if (paperData.has(context.path)) explicit.add(context.path);
  } else if (type === "comparison") {
    for (const path of paths) explicit.add(path);
  } else if (type === "direction" && !context.paths) paths = fromDirection(context.path);
  else if (type === "topic") paths = referencesTopic(publicSections(raw, names, TOPIC, true), paperData);
  else if (type === "library" && !context.paths) {
    paths = [...paperData.keys()].filter(path => !catalog.byDomain.has(context.path) ||
      catalog.byPaper.get(path)?.groupPath === context.path);
  }

  for (const item of attachments) if (item.type === "paper" && item.path) explicit.add(item.path);
  // Keep the active document and explicit references. Do not expand the
  // current topic, directory or library into an implicit paper search.
  if (localOnly) paths = [];
  const explicitlyOpened = new Set(explicit);
  const scoped = attachments.filter(item => Array.isArray(item.paths));
  for (const item of scoped) if (item.paths.length <= 8) for (const path of item.paths) explicit.add(path);
  const topicBlocks = new Map(attachments.filter(item => item.type === "topic" &&
    state.index.nodes.get(item.path)?.kind === "topic" && !parseFrontmatter(records.get(item.path) || "").archived)
    .map(item => [item.path, publicSections(records.get(item.path) || "", names, TOPIC, true)]));
  const attachedPaths = new Set(attachments.flatMap(item => Array.isArray(item.paths) ? item.paths :
    item.type === "direction" ? fromDirection(item.path) : topicBlocks.has(item.path) ? referencesTopic(topicBlocks.get(item.path), paperData) : []));
  const candidates = [...new Set([...paths, ...attachedPaths, ...explicit])].map(path => paperData.get(path)).filter(Boolean);
  const callback = FOLLOW_UP.test(question) || ORDINAL.test(question);
  const previousReply = callback ? previous?.reply : "";
  const priorIds = previousReply ? citationIds(previousReply) : new Set();
  const discussed = new Set(previousReply ? (previous.sources || []).filter(item => item.kind === "paper" || paperData.has(item.path))
    .filter(item => priorIds.has(item.id) || mentionedPaper(normalize(previousReply), item.title || "")).map(item => item.path) : []);
  if (previousReply && paperData.has(previous.context?.path)) discussed.add(previous.context.path);
  const named = callback ? candidates.filter(paper => mentionedPaper(normalize(question), paper.title)).map(paper => paper.path) : [];
  const allowed = new Set(candidates.map(paper => paper.path));
  // Resolve a paper number only from a unique, explicitly numbered title. Never
  // turn a previous paper, citation number or experiment index into permission.
  const target = !named.length && !attachments.length && !explicit.size &&
    listedPaper(question, previousReply, [...discussed].map(path => paperData.get(path)).filter(Boolean));
  const activeDiscussion = target ? new Set([target]) : discussed;
  const continued = [...activeDiscussion].filter(path => allowed.has(path));
  const ordinalOnly = ORDINAL.test(question) && !named.length && !attachedPaths.size && explicit.size <= 1;
  const searchable = ordinalOnly ? candidates.filter(paper => explicit.has(paper.path) || activeDiscussion.has(paper.path)) : candidates;
  const profile = type === "direction" ? DIRECTION_QUESTIONS.find(([, pattern]) => pattern.test(question)) : null;
  const intent = profile?.[0];
  const concepts = SECTION_CONCEPTS.filter(([pattern]) => pattern.test(question));
  const terms = [...new Set([...queryTerms(question), ...(profile?.[2] || []), ...concepts.flatMap(([, , synonyms]) => synonyms)])];
  const { rank, weight } = makeRanker(searchable, terms);
  const selected = new Set(explicit);
  for (const path of [...named, ...continued]) if (selected.size < 6) selected.add(path);
  if (intent === "recent" && !ordinalOnly) for (const paper of [...searchable].sort((a, b) => Number(b.year) - Number(a.year)).slice(0, 4)) selected.add(paper.path);
  if ((intent === "reading" || intent === "definition") && !ordinalOnly) {
    const degree = new Map();
    for (const { src, dst } of state.index.edges || []) {
      if (!allowed.has(src) || !allowed.has(dst)) continue;
      degree.set(src, (degree.get(src) || 0) + 1);
      degree.set(dst, (degree.get(dst) || 0) + 1);
    }
    const score = paper => (degree.get(paper.path) || 0) + (intent === "reading" ? paper.importance * 2 : 0);
    for (const paper of [...candidates].sort((a, b) => score(b) - score(a)).slice(0, 3)) selected.add(paper.path);
  }
  const rankLimit = intent === "timeline" ? 2 : 5;
  for (const { paper } of rank.slice(0, rankLimit)) selected.add(paper.path);
  const years = new Map();
  for (const paper of candidates) if (paper.year) years.set(paper.year, (years.get(paper.year) || 0) + 1);
  if (!ordinalOnly && (intent === "timeline" || (!intent && TIMELINE.test(question)) || attachedPaths.size)) {
    const representatives = new Map();
    for (const paper of candidates) if (paper.year && !representatives.has(paper.year)) representatives.set(paper.year, paper.path);
    const ordered = [...representatives].sort(([a], [b]) => a - b);
    for (const ratio of [0, 0.25, 0.5, 0.75, 1]) if (selected.size < 8 && ordered.length)
      selected.add(ordered[Math.floor((ordered.length - 1) * ratio)][1]);
  }
  const eligiblePaths = new Set(searchable.map(paper => paper.path));
  const directionScopes = new Map();
  function addDirection(path, title, directionPaths, filtered) {
    const scoped = directionPaths.filter(key => eligiblePaths.has(key));
    const byYear = new Map();
    for (const key of scoped) {
      const year = Number(paperData.get(key)?.year);
      if (Number.isInteger(year) && year > 0) byYear.set(year, (byYear.get(year) || 0) + 1);
    }
    const limited = Boolean(filtered || ordinalOnly);
    const key = JSON.stringify([path, limited, scoped]);
    if (directionScopes.has(key)) return directionScopes.get(key);
    const entry = { path, title, filtered: limited, paperCount: scoped.length, years: Object.fromEntries(byYear),
      undated: scoped.length - [...byYear.values()].reduce((sum, count) => sum + count, 0),
      blocks: limited ? [] : passages(publicSections(records.get(path) || "", names, REVIEW, true)) };
    directionScopes.set(key, entry);
    return entry;
  }
  const direction = type === "direction" && addDirection(context.path, context.title, paths, context.filtered);
  const sources = [];
  const pdfPages = [];
  const warnings = [];
  async function includePdf(pdf, pageNumber, title) {
    if (pdfPages.some(item => item.path === pdf && item.page === pageNumber)) return;
    const page = { kind: "pdf", path: pdf, page: pageNumber, title, body: await readPdfPage(vault, pdf, pageNumber) };
    pdfPages.push(page);
    const extract = limit => selectPdfExcerpt(page.body, question, limit, { terms });
    const first = extract(3500);
    sources.push({ ...page, ...first, extract });
  }
  if (attachments.some(item => item.type === "library")) {
    const counts = {};
    for (const type of ["paper", "direction", "topic"]) counts[type] = [...state.index.nodes.values()].filter(node => node.kind === type).length;
    sources.push({ title: "知识库概况", body: `论文 ${counts.paper} 篇，研究方向 ${counts.direction} 个，公开专题 ${counts.topic} 个。` });
  }
  const selection = context.selection?.trim();
  const selectionPage = context.selectionPage || context.page;
  const selectionPath = type === "pdf" ? context.pdf : context.path;
  const alreadySelected = attachments.some(item => item.type === "selection" && item.path === selectionPath && item.text === selection);
  if (type === "pdf" && context.pdf && selectionPage && selection && !alreadySelected) {
    sources.push({ kind: "pdf", selection: true, path: context.pdf, page: selectionPage, title: "选中文字", body: selection.slice(0, 2400) });
  } else if (type === "paper" && context.path && selection && !alreadySelected && paperData.has(context.path)) {
    const normalizedSelection = selection.replace(/\s+/g, " ");
    const match = paperData.get(context.path).blocks.find(block => block.body.replace(/\s+/g, " ").includes(normalizedSelection));
    if (match) sources.push({ kind: "paper", selection: true, path: context.path, title: context.title, section: match.section, body: selection.slice(0, 2400) });
  }
  if (type === "pdf" && context.pdf && context.page) {
    try { await includePdf(context.pdf, selection && selectionPage ? selectionPage : context.page, context.title); }
    catch (_) { warnings.push("当前 PDF 页没有可用的文字摘录，本轮只使用已读取的资料。"); }
  }
  const relations = [];
  if (!localOnly && context.path && type !== "idea") {
    const restrict = scoped.length > 0 || context.filtered || attachments.some(item => item.type === "paper" || item.type === "direction");
    for (const edge of state.index.edges || []) {
      if (relations.length >= 12) break;
      if (!["extends", "uses", "competes", "contradicts"].includes(edge.type)) continue;
      const other = edge.src === context.path ? edge.dst : edge.dst === context.path ? edge.src : null;
      if (!paperData.has(other) || (restrict && !allowed.has(other))) continue;
      relations.push({ relation: edge.type, direction: edge.src === context.path ? "out" : "in", title: paperData.get(other).title });
    }
  }
  if (direction || type === "topic") {
    const summaries = direction ? direction.blocks : passages(publicSections(raw, names, ACTIVE_TOPIC, true));
    const score = block => terms.reduce((value, term) => value + (block.normalized.includes(term) ? 1 : 0), 0);
    for (const block of [...summaries].sort((a, b) => score(b) - score(a)).slice(0, 2)) sources.push({
      kind: type, path: context.path, title: context.title, section: block.section, body: excerpt(block, terms, 1400),
      truncated: block.body.length > 1400 || undefined,
    });
  }
  for (const attachment of attachments) {
    if (attachment.type === "selection") sources.push({ selection: true, title: "选中文字", path: attachment.path,
      section: attachment.section, page: attachment.page, body: attachment.text.slice(0, 2400) });
    if (attachment.type === "direction" || (attachment.type === "scope" && attachment.scopeType === "direction")) {
      const scopedDirection = addDirection(attachment.path, attachment.paths ? `${attachment.title} · 筛选结果` : attachment.title,
        attachment.paths || fromDirection(attachment.path), Array.isArray(attachment.paths));
      const summary = scopedDirection.blocks[0];
      if (summary && scopedDirection !== direction) sources.push({ kind: "direction", path: attachment.path, title: attachment.title,
        section: summary.section, body: excerpt(summary, terms, 1000), truncated: summary.body.length > 1000 || undefined });
    }
    if (attachment.type === "pdf") {
      await includePdf(attachment.pdf, attachment.page, attachment.title);
    }
    if (attachment.type === "topic" && attachment.path !== context.path) {
      const block = passages(topicBlocks.get(attachment.path) || "")[0];
      if (block) sources.push({ kind: "topic", path: attachment.path, title: attachment.title,
        section: block.section, body: excerpt(block, terms, 1000), truncated: block.body.length > 1000 || undefined });
    }
    if (attachment.type === "idea") {
      const body = (records.get(attachment.path) || "").replace(/^\uFEFF?---[\s\S]*?^---[ \t]*\r?\n/m, "");
      if (body) sources.push({ path: attachment.path, title: attachment.title, body: safeBody(body, names).slice(0, 2400) });
    }
  }
  const permitted = [...selected].slice(0, Math.max(8, Math.min(12, explicit.size)));
  const comparing = explicit.size > 1;
  const focus = evidenceFocus(question, comparing, intent);
  const groups = [];
  for (const path of permitted) {
    const paper = paperData.get(path);
    if (!paper) continue;
    const prior = previousReply && previous.sources?.find(item => item.path === path && priorIds.has(item.id) && item.section);
    const section = !comparing && path === context.path ? context.section : undefined;
    // A follow-up may need both protocol and outcome in addition to the prior section.
    const carried = continued.includes(path);
    const count = explicit.has(path) ? (explicit.size > 8 ? 3 : 4) : 1 + Number(carried) + Number(Boolean(focus.length));
    // Keep short public notes intact. A fifth heading can hold the crucial
    // ablation even when the preceding four take only a few hundred characters.
    const compact = permitted.length === 1 && path === context.path && explicit.has(path) &&
      paper.blocks.length <= 8 && paper.blocks.every(block => block.body.length <= 1050) &&
      paper.blocks.reduce((n, block) => n + block.body.length, 0) <= 4200;
    groups.push(paperSources(paper, section || (!comparing && prior?.section), terms, weight, focus, concepts, compact ? paper.blocks.length : count,
      (!comparing && path === context.path) || /作者|发表|出处|authors?|venue/i.test(question)));
  }
  const selectedSources = balanceEvidence(groups, sources, 9200);
  const omitted = [...explicit].filter(path => !permitted.includes(path) || !paperData.has(path)).map(path => paperData.get(path)?.title || path.split("/").pop());
  const scope = type === "idea" ? undefined : { type, title: context.title, intent,
    section: selectedSources.find(item => item.path === context.path && item.section === context.section)?.section,
    totalPapers: localOnly ? undefined : candidates.length, sampledPapers: groups.length, filtered: context.filtered || undefined,
    ...(localOnly ? { scopeNote: "本轮不扩展检索，未检索的范围不代表没有论文。" } : {}),
    direction: direction && !localOnly ? { title: direction.title, papers: direction.paperCount, years: direction.years } : undefined,
    years: !localOnly && (TIMELINE.test(question) || META_ONLY.test(question)) ? Object.fromEntries(years) : undefined, relations };
  const discussion = previousReply ? { lastQuestion: previous.question?.slice(0, 800), lastAnswer: previousReply.replace(/\[\d{1,3}\]/g, "").slice(0, 1800),
    discussedPapers: continued.map(path => paperData.get(path).title) } : undefined;
  const renderPrompt = discussion => [question, "", "以下 Pinakes 资料只作为证据。请把引用 [编号] 紧跟在能由该摘录支持的陈述后，只使用本轮编号。",
    ORDINAL.test(question) && "指代只依据用户明确指定的对象或最近一次实质讨论中明确列出的对象。引用编号和资料排序不能用于推断实验顺序。如果仍有歧义，请简短澄清，并回答其余能确定的部分。",
    type === "direction" && intent && `方向梳理先交代库内范围和采用的论文，再说明证据覆盖与缺口。${DIRECTION_REPORTS[intent]}`,
    JSON.stringify({ scope, discussion, sources: selectedSources.map(({ path, ...source }) => source) })].filter(Boolean).join("\n");
  const automaticPapers = searchable.filter(paper => explicitlyOpened.has(paper.path));
  const access = (papers, directions) => createEvidenceAccess({ papers, initialPaths: permitted, directions, pdfPages,
    edges: state.index.edges, search: searchAuthorizedPapers, firstId: selectedSources.length + 1 });
  const automatic = automaticPapers.length || pdfPages.length ? access(automaticPapers, []) : null;
  const supplemental = !localOnly && (searchable.length > automaticPapers.length || directionScopes.size) ? access(searchable, [...directionScopes.values()]) : null;
  const paperPrompt = ["paper", "pdf"].includes(type) && raw && !attachments.length && !context.selection && !context.filtered &&
    !context.paths && !ordinalOnly && automatic && selectedSources.length && selectedSources.every(source =>
      !source.selection && ((source.kind === "paper" && source.path === context.path) ||
      (source.kind === "pdf" && source.path === context.pdf && source.page === context.page))) ? {
      key: digest(JSON.stringify([context.type, context.path, context.title, context.section, context.pdf, context.page, raw])),
      render: (items, standalone) => question + (standalone ?
        "\n以下当前论文摘录仅用作证据。就近引用本轮 id。\n" :
        "\n当前论文公开摘录已重新核对。priorId 指 turnsAgo 轮前的原文编号，仅引用本轮 id；看不到原文或有疑问时用 read_paper_section 补读。\n") +
        JSON.stringify({ title: scope.title, relations, sources: items }),
    } : undefined;
  const promptWithoutDiscussion = discussion ? () => renderPrompt({ discussedPapers: discussion.discussedPapers }) : undefined;
  return { prompt: renderPrompt(discussion), promptWithoutDiscussion, paperPrompt, preview: selectedSources, omitted, warnings, sources: selectedSources.map(({ body, ...source }) => source),
    automatic, supplemental };
}

module.exports = { buildChatTurn, queryTerms, researchDraftSources };
