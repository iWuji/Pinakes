"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { normalizeRects, readSelection, annotationPosition } = require("../src/views/pdf-reader.js");
const box = { left: 20, top: 100, width: 400, height: 500 };
const line = { left: 60, top: 150, right: 220, bottom: 170 };

test("PDF selections normalize to the text layer, combine nested boxes and survive zoom", () => {
  const expected = [{ x: .1, y: .1, w: .4, h: .14 - .1 }];
  const scale = obj => Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, v * 2]));
  assert.deepEqual(normalizeRects(box, [line, line]), expected);
  assert.deepEqual(normalizeRects(scale(box), [scale(line)]), expected);
  assert.deepEqual(normalizeRects(box, [{ ...line, left: 10, right: 450 }, { ...line, bottom: 80 }]),
    [{ x: 0, y: .1, w: 1, h: .14 - .1 }]);
});

test("PDF annotations are restricted to a single text layer and preserve page identity", () => {
  const layer = { closest: () => ({ dataset: { pageNumber: "4" } }), getBoundingClientRect: () => box };
  const node = { nodeType: 1, closest: () => layer };
  const selection = { rangeCount: 1, anchorNode: node, focusNode: node, toString: () => "Selec-\ntion",
    getRangeAt: () => ({ getClientRects: () => [line] }) };
  const root = { contains: () => true };
  assert.equal(readSelection(root, selection).quote, "Selection");
  assert.equal(readSelection(root, selection).page, 4);
  assert.equal(readSelection({ contains: () => false }, selection), undefined);
  assert.throws(() => readSelection(root, { ...selection, focusNode: null }), /同一页/);
});

test("opening a PDF again reuses and focuses its tab without resetting the page", async () => {
  const { plugin, app, leaves } = require("./test-host.cjs").fixture();
  const file = await app.vault.createBinary("papers/test/example.pdf", new ArrayBuffer(1));
  const existing = { type: "pdf", view: { file }, openFile: async (_, state) => { app.openedState = state; } };
  leaves.push(existing);
  app.workspace.revealLeaf = async leaf => assert.equal(leaf, existing);
  app.workspace.setActiveLeaf = leaf => { app.workspace.activeLeaf = leaf; };
  assert.equal(await plugin.openPdfPage(file.path), existing);
  assert.equal(app.workspace.activeLeaf, existing);
  assert.equal(app.openedState, undefined);
  await plugin.openPdfPage(file.path, 7);
  assert.equal(app.openedState.eState.subpath, "#page=7");
});

test("PDF annotation list shares a single right sidebar tab and switches documents without requesting text", async () => {
  const { createAnnotationDock } = require("../src/views/pdf-translation-view.js");
  const leaves = [];
  let factory;
  const workspace = {
    getLeavesOfType: () => leaves,
    getRightLeaf(split) {
      assert.equal(split, false);
      const leaf = { async setViewState() { this.view = factory(this); await this.view.onOpen(); } };
      leaves.push(leaf);
      return leaf;
    },
    async revealLeaf() {},
  };
  class ItemView {
    contentEl = {
      empty() { this.firstChild = null; },
      addClass() {}, createEl() { return {}; },
      append(panel) { this.firstChild = panel; },
    };
  }
  const dock = createAnnotationDock({
    app: { workspace }, registerView(_, create) { factory = create; }, register() {},
  }, ItemView, Error);
  const a = { annotations: { scrollTop: 128 }, cancel() { this.closed = true; } };
  await dock.show(a);
  const root = leaves[0].view.contentEl;
  assert.equal(root.firstChild, a.annotations);
  assert.equal(leaves[0].view.getDisplayText(), "PDF 批注");
  dock.focus({ title: "B", translate: () => assert.fail("unexpected auto-translation") });
  assert.equal(root.firstChild, null);
  await dock.show(a);
  assert.equal(root.firstChild.scrollTop, 128);
  assert.equal(leaves.length, 1);
  await leaves[0].view.onClose();
  assert.equal(a.closed, true);
});

test("a sidebar jump centers the first highlighted line in a scrolled PDF, including horizontal zoom", () => {
  const area = { scrollTop: 930, scrollLeft: 125, clientWidth: 480, clientHeight: 300,
    getBoundingClientRect: () => ({ top: 80, left: 300 }) };
  const layer = { left: 185, top: 50, width: 800, height: 1200 };
  const rect = { x: .55, y: .25, w: .15, h: .02 };
  assert.deepEqual(annotationPosition(area, layer, rect), { top: 1062, left: 270 });
  // The same source position must map to the same destination after manual scrolling.
  area.scrollTop += 70;
  layer.top -= 70;
  assert.deepEqual(annotationPosition(area, layer, rect), { top: 1062, left: 270 });
});

test("distant annotation jump uses page geometry even when the text layer is recycled", () => {
  const { pageBounds, annotationPosition } = require("../src/views/pdf-reader.js");
  const page = { clientLeft: 6, clientTop: 6, clientWidth: 600, clientHeight: 800,
    getBoundingClientRect: () => ({ left: 24, top: -3990 }) };
  const area = { scrollTop: 4100, scrollLeft: 0, clientWidth: 660, clientHeight: 500,
    getBoundingClientRect: () => ({ top: 116, left: 0 }) };
  assert.deepEqual(annotationPosition(area, pageBounds(page), { x: .25, w: .5, y: .49, h: .02 }),
    { left: 0, top: 150 });
});
