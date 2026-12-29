"use strict";
const { createHash } = require("crypto");
const { paperKey } = require("./intake-history");
const sha256 = (text) =>
  createHash("sha256")
    .update(String(text || ""))
    .digest("hex");
const pad = (number) => String(number).padStart(2, "0");
function localDay(date = new Date()) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
function comparableBody(text) {
  // Auto-updated attachment/navigation paths are not note-writing activity.
  return String(text)
    .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n)?/, "")
    .replace(/^> \[!note\][^\r\n]*原文 PDF[^\r\n]*(?:\r?\n)?/gm, "")
    .replace(/^##[ \t]+路径[ \t]*\r?\n[\s\S]*?(?=^##[ \t]|$(?![\s\S]))/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/\[([^\]]*)\]\((?:<[^>]*>|[^)]*)\)/g, "$1")
    .replace(
      /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g,
      (_, path, label) => label || path.split("/").pop(),
    )
    .replace(/\r\n/g, "\n")
    .trim();
}

const stateOf = (text, fm, notePath) => {
  const metadata = JSON.stringify({
    title: fm.title || "",
    summary: fm.table_summary || fm.summary || "",
    year: fm.year || "",
    tags: [...(fm.tags || [])].sort(),
    authors: fm.authors || [],
    relations: ["extends", "uses", "competes", "contradicts"].map(
      (key) => fm[key] || "",
    ),
  });
  return {
    key: paperKey(fm, notePath),
    reading: fm.reading || "未读",
    importance: fm.importance ?? null,
    body: sha256(comparableBody(text)),
    metadata: sha256(metadata),
  };
};

function difference(before, after) {
  if (!before) return "added";
  if (
    before.reading !== after.reading ||
    before.importance !== after.importance
  )
    return "status";
  if (before.body !== after.body || before.metadata !== after.metadata)
    return "edited";
}
module.exports = { stateOf, difference, localDay, sha256 };
