"use strict";

const { entityLabel } = require("../components/entity-labels.js");

const GENERAL = { type: "general", title: "普通对话" };
const PAPER_MODES = new Set(["papers", "queue"]);

function contextKey(context) {
  const type = context.type === "pdf" && context.path ? "paper" : context.type;
  return JSON.stringify([type, context.path || context.pdf || "", context.filterKey || ""]);
}

function libraryContext(view) {
  const path = view.filters?.scope || "";
  if (!PAPER_MODES.has(view.mode)) {
    const doc = view.research?.byPath.get(path);
    return doc ? { type: view.mode, path, title: entityLabel(doc) || doc.title } : GENERAL;
  }
  const paths = view.visibleEntries?.map(entry => entry.path);
  const direction = view.catalog?.byPath.get(path);
  const filters = Object.entries(view.filters || {}).filter(([name, value]) => value && !["sort", "scope"].includes(name));
  if (view.mode === "queue") filters.unshift(["queue", "active"]);
  const title = direction?.fullLabel || view.catalog?.byDomain.get(path)?.label || (view.mode === "queue" ? "阅读队列" : "论文库");
  return { type: direction && direction !== view.catalog.unfiled ? "direction" : "library", path, title, paths,
    directionCount: direction?.count,
    filterKey: filters.length ? JSON.stringify(filters) : "", filtered: !!filters.length };
}

function nodeContext(node) {
  if (!node) return null;
  const common = { path: node.path, title: entityLabel(node) || node.title || node.basename };
  if (["paper", "direction", "topic", "idea"].includes(node.kind)) return { ...common, type: node.kind };
  if (["domain", "partition", "library", "root"].includes(node.kind)) return { ...common, type: "library" };
  return null;
}

function visibleAtTop(container, selector) {
  const bounds = container?.getBoundingClientRect?.();
  const items = container?.querySelectorAll?.(selector);
  if (!bounds || bounds.bottom <= bounds.top || !items?.length) return null;
  const readingLine = bounds.top + Math.min(90, Math.max(12, (bounds.bottom - bounds.top) * 0.16));
  return [...items].findLast(item => item.getBoundingClientRect().top <= readingLine) || items[0];
}

function readingSelection(view, area = view.contentEl) {
  const selection = area?.ownerDocument?.getSelection?.();
  if (selection?.anchorNode && area.contains(selection.anchorNode) && area.contains(selection.focusNode)) return selection.toString().trim().slice(0, 5000);
  if (view.getMode?.() !== "preview") return view.editor?.getSelection()?.trim().slice(0, 5000) || "";
  return "";
}

function readingSection(view, cache) {
  const line = view.getMode?.() === "preview" ? null : view.editor?.getCursor()?.line;
  if (Number.isFinite(line)) return (cache?.headings || []).findLast(item => item.position.start.line <= line)?.heading;
  const preview = view.contentEl?.querySelector?.(".markdown-preview-view");
  return visibleAtTop(preview, "h1, h2, h3, h4, h5, h6")?.textContent?.trim();
}

function fileContext(view, app, identify) {
  const file = view.file;
  if (!file) return null;
  if (file.extension === "pdf") {
    const sibling = app.vault.getAbstractFileByPath(file.path.replace(/\.pdf$/i, ".md"));
    const paper = sibling && identify(sibling).kind === "paper" ? identify(sibling) : null;
    const area = view.contentEl?.querySelector?.(".pdf-viewer-container") || view.contentEl;
    const page = Number(visibleAtTop(area, ".page[data-page-number]")?.getAttribute("data-page-number") || view.getState?.()?.page);
    const selected = area?.ownerDocument?.getSelection?.();
    const pageOf = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest?.(".page[data-page-number]");
    const first = pageOf(selected?.anchorNode), last = pageOf(selected?.focusNode);
    const selectionPage = Number(first?.getAttribute("data-page-number"));
    const selection = first && first === last && Number.isSafeInteger(selectionPage) && selectionPage > 0 ? readingSelection(view, area) : "";
    return { type: "pdf", path: paper?.path, pdf: file.path, page: Number.isInteger(page) && page > 0 ? page : undefined,
      title: paper?.title || file.basename, selection, selectionPage: selection ? selectionPage : undefined };
  }
  const context = nodeContext(identify(file));
  if (!context) return null;
  const cache = app.metadataCache?.getFileCache(file);
  return { ...context, section: readingSection(view, cache), selection: readingSelection(view) };
}

module.exports = { GENERAL, contextKey, libraryContext, nodeContext, fileContext };
