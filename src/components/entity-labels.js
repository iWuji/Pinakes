"use strict";

const INDEX_PREFIX = /^【索引】\s*/u;
const TOPIC_PREFIX = /^【Deep\s+Research】\s*/iu;
const IDEA_PREFIX = /^【idea】\s*/iu;
const ORDERED_NAME = /^(?:(.+?)[-_–—])?(\d{1,3})\s*[-_.、–—]\s*(\S.*)$/u;

const STOCK_LABELS = {
  library: { papers: "论文库" },
  topic_library: { "deep research": "专题研究", "deep research 专题总览": "专题研究", "深度调研专题总览": "专题研究", "专题总览": "专题研究" },
  idea_library: { ideas: "研究想法" },
  partition: { _unfiled: "待归档", "待归档 (_unfiled)": "待归档" },
};

const LEGACY_DIRECTION_LABELS = {
  "llm4rec-01-表示与Tokenization": ["表示与Tokenization", "表示学习与 Tokenization"],
  "llm4rec-05-Reasoning推理": ["Reasoning推理", "推理与推荐"],
  "llm4rec-06-Agentic智能体": ["Agentic智能体", "推荐智能体"],
};

function entityLabel(node) {
  const original = (node?.title || node?.basename || "").trim();
  const kind = node?.kind;
  if (kind === "paper") return original;
  const prefix = kind === "topic" || kind === "topic_library" ? TOPIC_PREFIX : kind === "idea" ? IDEA_PREFIX : null;
  const clean = value => {
    const name = value.replace(INDEX_PREFIX, "").trim();
    return prefix ? name.replace(prefix, "").trim() : name;
  };
  const basename = clean(node?.basename || "");
  const title = clean(original) || basename || original;
  const stock = Object.hasOwn(STOCK_LABELS, kind) ? STOCK_LABELS[kind] : null;
  const key = title.toLowerCase();
  if (stock && Object.hasOwn(stock, key)) return stock[key];
  if (kind === "idea_package" || kind === "topic_package") {
    return (INDEX_PREFIX.test(original) ? title.replace(/\s+(?:方案包|专题包)$/u, "") : title) || title;
  }
  // Plain titles are user-authored names. Only unpack the order and legacy wording of an index title.
  if (kind !== "direction" || !INDEX_PREFIX.test(original)) return title;

  const fileOrder = basename.match(ORDERED_NAME);
  const titleOrder = title.match(ORDERED_NAME);
  const hasOrder = titleOrder && (title === basename || (fileOrder && Number(fileOrder[2]) === Number(titleOrder[2]) &&
    (!titleOrder[1] || titleOrder[1].toLowerCase() === fileOrder[1]?.toLowerCase())));
  const label = hasOrder ? titleOrder[3] : title;
  const alias = Object.hasOwn(LEGACY_DIRECTION_LABELS, basename) && LEGACY_DIRECTION_LABELS[basename];
  return alias && label === alias[0] ? alias[1] : label;
}

function paperDisplayTitle(title) {
  return title.replace(/^【\d{4}】\s*/, "") || title;
}

function paperAuthorByline(authors = []) {
  return authors.slice(0, 3).join("、") + (authors.length > 3 ? " 等" : "");
}

function paperPublication(venue, year, title = "") {
  const label = typeof venue === "string" ? venue.trim() : "";
  const published = String(year || title.match(/^【(\d{4})】/)?.[1] || "");
  if (!label) return published;
  return published && !/(?:^|\D)(?:19|20)\d{2}(?!\d)/.test(label) ? `${label} ${published}` : label;
}

module.exports = { entityLabel, paperDisplayTitle, paperAuthorByline, paperPublication };
