"use strict";

const { randomUUID } = require("crypto");
const { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } = require("fs");
const { dirname } = require("path");

function validRect(rect) {
  if (!rect) return false;
  const { x, y, w, h } = rect;
  return [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
    x + w <= 1 + 1e-6 && y + h <= 1 + 1e-6;
}

function validEntry(entry) {
  return typeof entry?.id === "string" && entry.id.length > 0 &&
    Number.isSafeInteger(entry.page) && entry.page > 0 &&
    typeof entry.quote === "string" && entry.quote.trim().length > 0 &&
    Array.isArray(entry.rects) && entry.rects.length > 0 && Array.from(entry.rects).every(validRect) &&
    [entry.comment, entry.translation, entry.color].every(value => typeof value === "string") &&
    (entry.fingerprint == null || typeof entry.fingerprint === "string");
}

function parse(text) {
  try {
    const data = JSON.parse(text);
    if (data.version === 1 && data.files && typeof data.files === "object" && !Array.isArray(data.files)) {
      const files = new Map(Object.entries(data.files));
      if ([...files].every(([path, items]) => path && Array.isArray(items) && items.every(validEntry) &&
        new Set(items.map(item => item.id)).size === items.length)) return files;
    }
  } catch (_) { /* Keep both originals for recovery. */ }
  throw new Error("PDF 批注文件损坏或版本不兼容，已停止写入。请检查 pdf-annotations.json 和 .bak 备份。");
}

function writeAtomic(target, text) {
  const temporary = target + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temporary, text, { mode: 0o600, flag: "wx" });
    renameSync(temporary, target);
  } catch (error) {
    try { rmSync(temporary, { force: true }); } catch (_) { /* Keep the original error. */ }
    throw error;
  }
}

function readingOrder(a, b) {
  return a.page - b.page || a.rects[0].y - b.rects[0].y || a.rects[0].x - b.rects[0].x;
}

function createAnnotationStore(vault) {
  const path = vault?.adapter?.getFullPath?.(`${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/pdf-annotations.json`);
  if (!path) return null;
  const backup = path + ".bak";
  let cache;

  // Avoid reparsing the entire library as PDF pages are rendered. Writes always read fresh data.
  function read(target, cached) {
    const info = statSync(target, { throwIfNoEntry: false });
    if (!info) return null;
    const key = [target, info.ino, info.mtimeMs, info.size].join(":");
    if (cached && key === cache?.key) return cache;
    const text = readFileSync(target, "utf8");
    const record = { key, text, files: parse(text) };
    if (cached) cache = record;
    return record;
  }

  function list(pdfPath) {
    let current;
    try { current = read(path, true); }
    catch (error) {
      current = read(backup, true);
      if (!current) throw error;
    }
    current ??= read(backup, true);
    const items = current?.files.get(pdfPath) || [];
    return items.map(item => ({ ...item, rects: item.rects.map(rect => ({ ...rect })) })).sort(readingOrder);
  }

  function update(change) {
    const primary = read(path, false);
    const files = (primary || read(backup, false))?.files || new Map();
    const result = change(files);
    if (!result) return false;
    const text = JSON.stringify({ version: 1, files: Object.fromEntries(files) });
    mkdirSync(dirname(path), { recursive: true });
    if (primary) writeAtomic(backup, primary.text);
    writeAtomic(path, text);
    cache = null;
    return result;
  }

  return {
    list,
    addBatch: (pdfPath, entries) => update(files => {
      if (!pdfPath || !Array.isArray(entries) || !entries.length || entries.length > 10)
        throw Error("请选择需要添加的批注。");
      const items = files.get(pdfPath) || [];
      const added = [];
      const { overlaps } = require("./ai/annotate.js");
      for (const entry of entries) {
        const saved = { ...entry, id: randomUUID() };
        if (!validEntry(saved) || !saved.fingerprint) throw Error("批注位置无效。");
        if (items.some(m => overlaps(saved, m))) throw Error("批注已有变化，请重新生成，或取消勾选重叠原句。");
        items.push(saved);
        added.push(saved);
      }
      files.set(pdfPath, items);
      return added;
    }),
    undoBatch: (pdfPath, saved) => update(files => {
      const items = files.get(pdfPath) || [];
      const originals = new Map(saved.map(m => [m.id, JSON.stringify(m)]));
      const keep = items.filter(m => originals.get(m.id) !== JSON.stringify(m));
      if (!keep.length) files.delete(pdfPath);
      else files.set(pdfPath, keep);
      return items.length - keep.length;
    }) || 0,
    save: (pdfPath, entry) => update(files => {
      const items = files.get(pdfPath) || [];
      const index = items.findIndex(item => item.id === entry.id);
      const { page, quote, rects, comment = "", translation = "", color = "yellow", fingerprint } =
        { ...items[index], ...entry };
      const item = { id: entry.id || randomUUID(), page, quote, rects, comment, translation, color };
      if (fingerprint != null) item.fingerprint = fingerprint;
      if (typeof pdfPath !== "string" || !pdfPath || !validEntry(item)) throw new Error("PDF 批注内容或位置无效。");
      item.rects = rects.map(({ x, y, w, h }) => ({ x, y, w, h }));
      if (index < 0) items.push(item);
      else items[index] = item;
      files.set(pdfPath, items);
      return item;
    }),
    remove: (pdfPath, id) => update(files => {
      const items = files.get(pdfPath);
      const index = items?.findIndex(item => item.id === id) ?? -1;
      if (index < 0) return false;
      items.splice(index, 1);
      if (!items.length) files.delete(pdfPath);
      return true;
    }),
    rename: (from, to) => update(files => {
      if (!from || !to || from === to) return false;
      let changed = false;
      for (const [old, items] of [...files]) {
        if (old !== from && !old.startsWith(from + "/")) continue;
        const target = to + old.slice(from.length);
        if (files.has(target)) throw new Error("目标文件已有 PDF 批注，原批注已保留。");
        files.set(target, items);
        files.delete(old);
        changed = true;
      }
      return changed;
    }),
  };
}

module.exports = { createAnnotationStore };
