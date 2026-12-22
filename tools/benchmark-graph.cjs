"use strict";

const { performance } = require("node:perf_hooks");
const model = require("../src/main.js");
const { graphPerspective, timelineLayout } = require("../src/graph-views.js");

const root = "【索引】研究总览.md";
const indexPath = "papers/benchmark/【索引】benchmark.md";
const relationTypes = Object.keys(model.REL_META);

function recordsFor(count) {
  const records = [
    { path: root, basename: root.slice(0, -3), content: "---\nkind: root\n---\n" },
    { path: indexPath, basename: "【索引】benchmark", content: "---\nkind: direction\n---\n" },
  ];
  for (let i = 0; i < count; i++) {
    const year = 2015 + i % 11;
    const basename = `【${year}】paper-${i}`;
    const target = `【${2015 + (i + 1) % 11}】paper-${i + 1}`;
    const relation = i + 1 < count ? `uses: ["[[${target}]]"]\n` : "";
    records.push({ path: `papers/benchmark/${basename}/${basename}.md`, basename,
      content: `---\nkind: paper\nyear: ${year}\ntitle: Paper ${i}\n${relation}---\n` });
  }
  return records;
}

function medianMs(fn) {
  const samples = [];
  for (let i = 0; i < 7; i++) {
    const start = performance.now();
    fn();
    samples.push(performance.now() - start);
  }
  return Number(samples.sort((a, b) => a - b)[3].toFixed(2));
}

for (const papers of [500, 2000]) {
  const buildIndexMs = medianMs(() => model.buildWikiIndex(recordsFor(papers), { rootNote: root }));
  const index = model.buildWikiIndex(recordsFor(papers), { rootNote: root });
  const subgraphMs = medianMs(() => model.computeSubGraph(index, indexPath));
  const graph = model.computeSubGraph(index, indexPath);
  const timelineMs = medianMs(() => {
    const view = graphPerspective(index, graph, "timeline", relationTypes);
    timelineLayout(view.nodes.map(node => ({ id: node.path, node })));
  });
  const { years, nodes } = graphPerspective(index, graph, "timeline", relationTypes);
  console.log(JSON.stringify({ papers, buildIndexMs, subgraphMs, timelineMs, years: years.length, renderedPapers: nodes.length }));
}
