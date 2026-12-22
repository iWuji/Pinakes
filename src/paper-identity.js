"use strict";

function identifier(value, domain) {
  const raw = String(value || "").trim();
  if (!/^https?:\/\//i.test(raw)) return raw;
  try {
    const url = new URL(raw);
    if (url.hostname === domain || (domain === "doi.org" && url.hostname === "dx.doi.org") ||
      (domain === "arxiv.org" && url.hostname === "www.arxiv.org")) return decodeURIComponent(url.pathname.slice(1));
  } catch (_) { /* Let invalid links fail validation. */ }
  return "";
}

function normalizeDoi(value) {
  const doi = identifier(value, "doi.org").replace(/^doi:\s*/i, "");
  return /^10\.\d{4,9}\/[^\s"<>]+$/i.test(doi) ? doi.toLowerCase() : "";
}

function normalizeArxiv(value) {
  const id = identifier(value, "arxiv.org")
    .replace(/^(?:arxiv:\s*|(?:abs|pdf)\/)/i, "")
    .replace(/\.pdf$/i, "");
  return /^(?:\d{4}\.\d{4,5}|[a-z][a-z.-]*\/\d{7})(?:v\d+)?$/i.test(id)
    ? id.toLowerCase().replace(/v\d+$/, "") : "";
}

const normalizePaperTitle = value => String(value || "").normalize("NFKC")
  .replace(/^【\d{4}】\s*/, "").toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu, "");

function identityOf({ title, doi, arxiv, authors }) {
  return { title: normalizePaperTitle(title), doi: normalizeDoi(doi), arxiv: normalizeArxiv(arxiv),
    authors: Array.isArray(authors) ? authors.map(normalizePaperTitle).filter(Boolean) : [] };
}

function closeTitle(left, right) {
  if (Math.min(left.length, right.length) < 16 || Math.min(left.length, right.length) / Math.max(left.length, right.length) < 0.86) return false;
  const pairs = value => new Set(Array.from({ length: value.length - 1 }, (_, index) => value.slice(index, index + 2)));
  const a = pairs(left), b = pairs(right);
  const shared = [...a].filter(pair => b.has(pair)).length;
  return (2 * shared) / (a.size + b.size) >= 0.9;
}

function paperIdentityMatches(incoming, existing) {
  const exact = [["doi", "DOI 相同"], ["arxiv", "arXiv ID 相同"], ["title", "标题相同"]]
    .filter(([field]) => incoming[field] && incoming[field] === existing[field]).map(([, label]) => label);
  if (!exact.length && incoming.authors.some(name => existing.authors.includes(name)) && closeTitle(incoming.title, existing.title))
    exact.push("标题近似且作者重叠");
  return exact;
}

function linkedPdfPath(notePath, name) {
  return typeof name === "string" && /^[^/\\\[\]|#\x00-\x1f]+\.pdf$/i.test(name)
    ? notePath.slice(0, notePath.lastIndexOf("/") + 1) + name : null;
}

module.exports = { normalizeDoi, normalizeArxiv, identityOf, paperIdentityMatches, linkedPdfPath };
