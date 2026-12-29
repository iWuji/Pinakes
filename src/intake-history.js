"use strict";

// Only explicit intake entries backed by a paper in this vault are evidence.
// Never infer the acquisition date from a checkout, rename or bulk rewrite.
const { createHash } = require("crypto");
const digest = (key) =>
  "paper:" + createHash("sha256").update(key).digest("hex");
function paperKey(fm, path) {
  const value = String(fm.arxiv || fm.doi || fm.source_url || "");
  const arxiv = value.match(
    /(?:^|arxiv[.:/]|\/abs\/|\/pdf\/)(\d{4}\.\d{4,5})(?:v\d+)?(?:$|[?#]|\.pdf)/i,
  )?.[1];
  return digest(arxiv || path.normalize("NFC"));
}
function intakeHistory(text, keys, today) {
  const present = new Set(keys),
    first = new Map();
  for (const line of text.split(/\r?\n/)) {
    const match =
      /^##\s+\[(\d{4}-\d\d-\d\d)\]\s*(?:(?:Daily Paper|Codex|AI)\s*)?(?:收录|新增论文|录入|ingest\b)([^。；;]*)/i.exec(
        line,
      );
    if (!match) continue;
    const [, date, title] = match;
    const stamp = Date.parse(date);
    if (
      !Number.isFinite(stamp) ||
      new Date(stamp).toISOString().slice(0, 10) !== date ||
      date > today
    )
      continue;
    for (const [id] of title.matchAll(/(?<![\d.])\d{4}\.\d{4,5}(?!\d)/g)) {
      const key = digest(id);
      if (present.has(key) && (!first.has(key) || date < first.get(key)))
        first.set(key, date);
    }
  }
  return first;
}

// Legacy counters are anonymous. Use confirmed receipts as a lower bound,
// never sum a second copy of an already observed batch.
function mergeDesktop(history, text, today) {
  if (!text) return;
  for (const [key, date] of Object.entries(JSON.parse(text) || {})) {
    if (
      /^paper:[a-f0-9]{64}$/.test(key) &&
      typeof date === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(date) &&
      date <= today &&
      Number.isFinite(Date.parse(date)) &&
      new Date(date).toISOString().slice(0, 10) === date &&
      (!history.has(key) || date < history.get(key))
    )
      history.set(key, date);
  }
}
function reconcile(days, history) {
  for (const [date, row] of Object.entries(days)) {
    if (!Array.isArray(row?.ids)) continue;
    for (const key of row.ids) {
      if (!/^paper:[a-f0-9]{64}$/.test(key)) continue;
      row.added = Math.max(0, (row.added || 0) - 1);
      if (!history.has(key) || date < history.get(key)) history.set(key, date);
    }
  }
  const totals = new Map();
  for (const day of history.values())
    totals.set(day, (totals.get(day) || 0) + 1);
  for (const [date, n] of totals) {
    const row = (days[date] ||= { added: 0, edited: 0, status: 0, ids: [] });
    const imports = Array.isArray(row.ids)
      ? row.ids.filter((id) => String(id).startsWith("import:")).length
      : 0;
    row.added = Math.max(
      Number.isSafeInteger(row.added) ? row.added : 0,
      n + Math.min(imports, row.added || 0),
    );
  }
}
module.exports = { mergeDesktop, paperKey, intakeHistory, reconcile };
