"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { extractBlocks } = require("../src/views/pdf-blocks.js");

function layer(lines, scale = 1) {
  const rect = (x, y, w, h) => () => ({ left: x * scale + 23, top: y * scale - 71, width: w * scale, height: h * scale });
  return {
    getBoundingClientRect: rect(0, 0, 600, 800),
    querySelectorAll: () => lines.map(([textContent, x, y, w, h = 10, transform = ""]) => ({
      textContent, style: { transform }, getBoundingClientRect: rect(x, y, w, h),
    })),
  };
}

test("interleaved PDF columns keep separate line anchors and normalize consistently at zoom", () => {
  const lines = [
    ["This is gener-", 50, 100, 235], ["Another paragraph", 307, 100, 225],
    ["ative retrieval.", 50, 112, 170], ["in a separate column.", 307, 112, 178],
  ];
  const blocks = extractBlocks(layer(lines));
  assert.deepEqual(blocks.map(b => b.text), ["This is generative retrieval.", "Another paragraph in a separate column."]);
  assert.deepEqual(blocks, extractBlocks(layer(lines, 1.5)));
  assert.deepEqual(blocks[0].rects[1], { x: 50 / 600, y: 112 / 800, w: 170 / 600, h: 10 / 800 });
  assert.equal(blocks[0].font, 10 / 800);
  assert.equal(blocks[0].h, 22 / 800);
});

test("join fragments without collapsing indent, heading, math, caption or rotated margin text into prose", () => {
  const lines = [
    ["1 Introduction", 60, 90, 100], ["Multi", 60, 102, 20], ["modal", 80, 102, 25],
    ["models are useful.", 109, 102, 130], ["The next paragraph", 75, 114, 141],
    ["is indented.", 60, 126, 89], ["p = sum(X)", 95, 138, 120],
    ["Figure 1: Accuracy", 60, 150, 132], ["Score 1.45 2.90 4.25", 60, 162, 130],
    ["Margin label", 8, 20, 12, 90, "rotate(-90deg)"],
  ];
  assert.deepEqual(extractBlocks(layer(lines)).map(b => b.text), [
    "1 Introduction", "Multimodal models are useful.", "The next paragraph is indented.",
  ]);
});

test("hidden pages and empty layout markers contribute no blocks", () => {
  assert.deepEqual(extractBlocks(layer([["hidden", 10, 5, 200]], 0)), []);
  assert.deepEqual(extractBlocks(layer([[" ", 100, 40, 35], ["text", -90, 45, 60]])), []);
});

test("metrics are prose, email addresses are not, and a wider line cannot cover adjacent text", () => {
  const blocks = extractBlocks(layer([
    ["test@example.edu", 60, 65, 90],
    ["Objective.", 60, 80, 80], ["Study the budget.", 160, 80, 170],
    ["Recall@10 improves by 15.5–46.3% across datasets.", 60, 92, 290],
  ]));
  assert.equal(blocks.length, 3);
  assert.match(blocks[2].text, /Recall@10/);
  assert.ok(blocks[0].x + blocks[0].w <= blocks[1].x);
});
