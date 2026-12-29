"use strict";

const { extractBlocks } = require("./pdf-blocks.js");
const { translateBlocks } = require("../ai/pdf-study.js");
const { translationEngine, engines } = require("../ai/pdf-translation.js");

function inside(box, x, y) {
  return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
}

function position(node, rect) {
  Object.assign(node.style, { left: rect.x * 100 + "%", top: rect.y * 100 + "%",
    width: rect.w * 100 + "%", height: rect.h * 100 + "%" });
}

function fit(node, height) {
  // Measure against the actual CJK font. Never let overflow cover the next block.
  let size = height * node.block.font;
  node.removeAttribute("title");
  for (let n = 0; n < 9; ++n) {
    node.style.fontSize = size + "px";
    if (node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1) return;
    size *= .92;
  }
  node.title = node.textContent;
}

function createBilingual({ plugin, leaf, root, language, Notice, onAnnotate, onHighlight, getEntries }) {
  const doc = root.ownerDocument, win = doc.defaultView;
  const { workspace } = plugin.app;
  const viewer = () => leaf.view.viewer?.child?.pdfViewer?.pdfViewer;
  const make = (parent, tag, cls) => {
    const node = doc.createElement(tag);
    node.className = cls;
    parent.append(node);
    return node;
  };
  let session;
  function stop() {
    const s = session;
    if (!s) return;
    session = null;
    s.cleanup();
    language.setAttribute("aria-pressed", "false");
    language.setAttribute("aria-label", "双语对照");
  }
  function toggle() {
    if (session) return stop();
    const pdf = viewer();
    if (!pdf?.container || !pdf.pagesCount || !pdf.container.clientWidth)
      return new Notice("请等待 PDF 加载完成。");
    const area = pdf.container;
    const parent = area.parentElement;
    const { rightSplit } = workspace;
    const restoreSidebar = rightSplit && !rightSplit.collapsed;
    const originalScale = pdf.currentScaleValue || "auto";
    const originalFile = leaf.view.file;
    const fingerprint = pdf.pdfDocument?.fingerprints?.[0];
    const life = new win.AbortController();
    const listen = (node, event, fn, options = {}) => node.addEventListener(event, fn, { ...options, signal: life.signal });
    const engine = translationEngine(plugin.settings);
    const rotation = pdf.pagesRotation;
    const records = new Map(), visible = new Map();
    let frame, timer, activeRequest, hover, targetPage;
    const mirror = make(parent, "div", "pnx-bilingual-mirror");
    mirror.tabIndex = 0;
    mirror.setAttribute("aria-label", "对照译文");
    const spacer = make(mirror, "div", "pnx-bilingual-spacer");
    const status = make(parent, "button", "pnx-bilingual-status");
    status.hidden = true;
    function message(text, retry) {
      status.textContent = text;
      status.hidden = !text;
      status.disabled = !retry;
      status.onclick = retry || null;
    }
    function scale(value) {
      const page = pdf.getPageView(pdf.currentPageNumber - 1)?.div;
      const ratio = page && (area.scrollTop - page.offsetTop) / page.offsetHeight;
      pdf.currentScaleValue = value;
      if (Number.isFinite(ratio)) area.scrollTop = page.offsetTop + page.offsetHeight * ratio;
    }
    const events = ["pagerendered", "textlayerrendered", "scalechanging", "pagesloaded", "rotationchanging"];
    session = { refresh, cleanup() {
      life.abort();
      clearTimeout(timer);
      win.cancelAnimationFrame(frame);
      resize.disconnect();
      for (const event of events) pdf.eventBus?.off(event, schedule);
      activeRequest?.abort();
      clearHover();
      mirror.remove();
      status.remove();
      parent.classList.remove("pnx-bilingual");
      if (restoreSidebar && rightSplit.collapsed) rightSplit.expand();
      if (viewer() === pdf && leaf.view.file === originalFile && area.isConnected) scale(originalScale);
    } };
    language.setAttribute("aria-pressed", "true");
    language.setAttribute("aria-label", "退出双语对照");
    parent.classList.add("pnx-bilingual");
    if (restoreSidebar) rightSplit.collapse();
    scale("page-width");

    function sync(source, dest) {
      if (Math.abs(source.scrollTop - dest.scrollTop) > .5) dest.scrollTop = source.scrollTop;
      if (Math.abs(source.scrollLeft - dest.scrollLeft) > .5) dest.scrollLeft = source.scrollLeft;
    }
    function clearHover() {
      hover?.element.remove();
      hover?.node.classList.remove("is-linked");
      hover = null;
    }
    function showHover(part, node) {
      if (hover?.node === node) return;
      clearHover();
      if (!node) return;
      const element = make(part.page, "div", "pnx-bilingual-hover");
      position(element, node.block);
      node.classList.add("is-linked");
      hover = { element, node };
    }
    function mark(part) {
      const entries = getEntries().filter(a => a.page === part.id && (!a.fingerprint || a.fingerprint === fingerprint));
      for (const node of part.nodes) {
        const a = entries.find(entry => entry.rects.some(r => inside(node.block, r.x + r.w / 2, r.y + r.h / 2)));
        node.entry = a;
        if (a) node.dataset.color = a.color;
        else delete node.dataset.color;
      }
    }
    function refresh() { for (const part of visible.values()) mark(part); }
    function paint(part, index, translation) {
      const block = records.get(part.id)?.blocks[index];
      if (!block || !translation || part.nodes.some(n => n.block === block)) return;
      const node = make(part.sheet, "div", "pnx-bilingual-block");
      node.block = block;
      node.textContent = translation;
      node.tabIndex = 0;
      node.setAttribute("role", "button");
      node.setAttribute("aria-description", "点击批注对应的原文段落");
      position(node, block);
      node.onpointerenter = () => showHover(part, node);
      node.onpointerleave = clearHover;
      node.onkeydown = e => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); node.click(); }
      };
      node.onclick = () => {
        if (!doc.getSelection()?.isCollapsed) return;
        if (node.entry) onHighlight(node.entry.id);
        else onAnnotate({ page: part.id, quote: block.text, rects: block.rects, color: "yellow", translation });
      };
      part.nodes.push(node);
      fit(node, part.sheet.clientHeight);
    }
    function addPage(id, page, canvas) {
      const sheet = make(spacer, "div", "pnx-bilingual-sheet");
      sheet.dataset.sourcePage = String(id);
      const copy = make(sheet, "canvas", "");
      copy.width = canvas.width;
      copy.height = canvas.height;
      copy.getContext("2d").drawImage(canvas, 0, 0);
      const part = { sheet, id, page, canvas, nodes: [] };
      visible.set(id, part);
      return part;
    }
    function schedule() {
      if (!frame && !life.signal.aborted) frame = win.requestAnimationFrame(update);
    }
    function update() {
      frame = 0;
      if (leaf.view.file !== originalFile || viewer() !== pdf || translationEngine(plugin.settings) !== engine) return stop();
      if (pdf.pagesRotation !== rotation) {
        stop();
        return new Notice("页面已旋转。请重新开启双语对照。");
      }
      if (!area.clientHeight) return;
      spacer.style.width = area.scrollWidth + "px";
      spacer.style.height = area.scrollHeight + "px";
      const viewport = area.getBoundingClientRect();
      const pages = pdf._getVisiblePages?.().views || [{ id: pdf.currentPageNumber }];
      const ids = new Set(pages.map(v => v.id));
      for (const [id, part] of visible) {
        if (ids.has(id) && part.canvas.isConnected && part.canvas === pdf.getPageView(id - 1)?.canvas) continue;
        part.sheet.remove();
        visible.delete(id);
      }
      let best, largest = 0;
      for (const { id } of pages) {
        const { div: page, canvas, renderingState } = pdf.getPageView(id - 1);
        const box = page.getBoundingClientRect();
        const amount = Math.min(box.bottom, viewport.bottom) - Math.max(box.top, viewport.top);
        if (amount > largest || (amount === largest && id === pdf.currentPageNumber)) {
          best = id;
          largest = amount;
        }
        if (!canvas?.width || renderingState !== 3) continue;
        const part = visible.get(id) || addPage(id, page, canvas);
        const { sheet } = part;
        const resized = sheet.clientHeight !== page.clientHeight;
        Object.assign(sheet.style, { top: page.offsetTop + page.clientTop + "px", left: page.offsetLeft + page.clientLeft + "px",
          width: page.clientWidth + "px", height: page.clientHeight + "px" });
        if (resized) for (const node of part.nodes) fit(node, sheet.clientHeight);
        const record = records.get(id);
        if (record && !part.nodes.length) {
          record.translations.forEach((text, i) => paint(part, i, text));
          mark(part);
        }
      }
      sync(area, mirror);
      if (best !== targetPage) {
        targetPage = best;
        clearTimeout(timer);
        timer = null;
        const record = records.get(best);
        if (record?.error) showError(best, record.error);
        else if (record && !record.blocks.length) message("第 " + best + " 页没有可翻译的正文");
        else if (activeRequest) message("正在翻译第 " + activeRequest.page + " 页 · " + engines[engine]);
        else message("");
      }
      if (!best || timer || activeRequest || records.has(best) || !visible.has(best)) return;
      const layer = visible.get(best).page.querySelector(".textLayer");
      if (!layer || (!layer.querySelector(".endOfContent") && !pdf.getPageView(best - 1)?.textLayer?.renderingDone)) {
        if (!layer && !pdf.getPageView(best - 1)?.textLayer) message("本页没有可读取的文字层");
        return;
      }
      timer = win.setTimeout(() => {
        timer = null;
        if (life.signal.aborted || !area.clientHeight) return;
        if (!layer.isConnected || engine !== translationEngine(plugin.settings)) return schedule();
        translate(best, layer);
      }, 650);
    }
    async function translate(id, layer) {
      const blocks = extractBlocks(layer);
      const record = { blocks, translations: [] };
      records.set(id, record);
      if (!blocks.length) return message("第 " + id + " 页没有可翻译的正文");
      const request = new AbortController();
      request.page = id;
      activeRequest = request;
      message("正在翻译第 " + id + " 页 · " + engines[engine]);
      try {
        const translated = await translateBlocks(plugin, blocks.map(b => b.text), {
          signal: request.signal, onBlock(index, text) {
            if (request.signal.aborted) return;
            record.translations[index] = text;
            const part = visible.get(id);
            if (part) { paint(part, index, text); mark(part); }
          },
        });
        if (request.signal.aborted) return;
        record.translations = translated;
        if (targetPage === id) message("");
      } catch (error) {
        if (request.signal.aborted) return;
        record.error = error.message;
        if (targetPage === id) showError(id, record.error);
      } finally {
        activeRequest = null;
        if (!request.signal.aborted && targetPage !== id) message("");
        schedule();
      }
    }
    function showError(id, reason) {
      message(reason + " · 重试", () => {
        records.delete(id);
        visible.get(id)?.sheet.remove();
        visible.delete(id);
        message("");
        schedule();
      });
    }
    listen(area, "scroll", () => { clearHover(); schedule(); });
    listen(mirror, "scroll", () => sync(mirror, area));
    listen(mirror, "wheel", event => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      area.dispatchEvent(new win.WheelEvent("wheel", {
        bubbles: true, cancelable: true, deltaMode: event.deltaMode, deltaY: event.deltaY,
        ctrlKey: event.ctrlKey, metaKey: event.metaKey,
        clientX: event.clientX - mirror.clientWidth, clientY: event.clientY,
      }));
    }, { passive: false });
    listen(area, "pointermove", e => {
      const page = e.target.closest(".page[data-page-number]");
      const part = visible.get(Number(page?.dataset.pageNumber));
      if (!part) return clearHover();
      const box = page.getBoundingClientRect();
      showHover(part, part.nodes.find(node => inside(node.block,
        (e.clientX - box.left - page.clientLeft) / page.clientWidth,
        (e.clientY - box.top - page.clientTop) / page.clientHeight)));
    });
    listen(area, "pointerleave", clearHover);
    const resize = new win.ResizeObserver(schedule);
    resize.observe(area);
    for (const event of events) pdf.eventBus?.on(event, schedule);
    schedule();
  }
  return { toggle, destroy: stop, refresh: () => session?.refresh() };
}

module.exports = { createBilingual };
