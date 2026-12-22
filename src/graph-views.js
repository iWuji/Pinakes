"use strict";

const GRAPH_VIEWS = [
  ["structure", "知识结构"],
  ["relations", "论文关系"],
  ["timeline", "研究演进"],
];

const yearOf = node => /^\d{4}$/.test(String(node.year)) ? String(node.year) : "unknown";

function graphPerspective(index, graph, mode, relationTypes, maxNodes = 220, expandedYear = "") {
  if (mode === "structure") {
    if (graph.nodes.length <= 600) return graph;
    const ranks = new Map();
    for (const edge of graph.edges) if (relationTypes.includes(edge.type)) {
      ranks.set(edge.src, (ranks.get(edge.src) || 0) + 1);
      ranks.set(edge.dst, (ranks.get(edge.dst) || 0) + 1);
    }
    const nodes = [...graph.nodes].sort((a, b) => {
      if (a.path === graph.root || b.path === graph.root) return a.path === graph.root ? -1 : 1;
      return Number(a.kind === "paper") - Number(b.kind === "paper") ||
        (ranks.get(b.path) || 0) - (ranks.get(a.path) || 0);
    }).slice(0, 600);
    const kept = new Set(nodes.map(node => node.path));
    return { ...graph, nodes, edges: graph.edges.filter(edge => kept.has(edge.src) && kept.has(edge.dst)),
      omitted: graph.nodes.length - nodes.length };
  }
  const relations = graph.edges.filter(edge => relationTypes.includes(edge.type) &&
    index.nodes.get(edge.src)?.kind === "paper" && index.nodes.get(edge.dst)?.kind === "paper");
  const papers = graph.nodes.filter(node => node.kind === "paper");
  const degree = new Map();
  for (const { src, dst } of relations) {
    degree.set(src, (degree.get(src) || 0) + 1);
    degree.set(dst, (degree.get(dst) || 0) + 1);
  }
  let candidates = papers.filter(node => mode === "timeline" || degree.has(node.path));
  candidates.sort((a, b) => (a.path === graph.root ? -1 : b.path === graph.root ? 1 : 0) ||
    (degree.get(b.path) || 0) - (degree.get(a.path) || 0) || Number(b.year || 0) - Number(a.year || 0) || a.path.localeCompare(b.path));
  let years;
  if (mode === "timeline") {
    const groups = new Map();
    for (const node of candidates) {
      const year = yearOf(node);
      if (!groups.has(year)) groups.set(year, []);
      groups.get(year).push(node);
    }
    years = [...groups].sort(([a], [b]) => a.localeCompare(b)).map(([year, items]) => ({ year, count: items.length }));
    const typical = Math.min(4, Math.max(1, Math.floor(maxNodes / (groups.size || 1))));
    const reserved = [...groups].reduce((total, [year, items]) => total + (year === expandedYear ? 0 : Math.min(items.length, typical)), 0);
    const expanded = Math.max(typical, Math.min(36, maxNodes - reserved));
    candidates = [...groups].flatMap(([year, items]) => items.slice(0, year === expandedYear ? expanded : typical));
  }
  const nodes = candidates.slice(0, maxNodes);
  const allowed = new Set(nodes.map(node => node.path));
  return { ...graph, nodes, edges: relations.filter(({ src, dst }) => allowed.has(src) && allowed.has(dst)),
    omitted: (mode === "timeline" ? papers.length : graph.nodes.length) - nodes.length,
    years, paperCount: papers.length, noRelations: mode === "relations" && !relations.length };
}

function timelineLayout(nodes) {
  const columns = new Map();
  for (const item of nodes) {
    const year = /^\d{4}$/.test(String(item.node.year)) ? Number(item.node.year) : Infinity;
    if (!columns.has(year)) columns.set(year, []);
    columns.get(year).push(item);
  }
  const sorted = [...columns].sort(([a], [b]) => a === b ? 0 : a - b);
  const labels = [];
  for (const [column, [year, items]] of sorted.entries()) {
    const x = column * 170;
    items.sort((a, b) => a.id.localeCompare(b.id));
    labels.push({ x, year: Number.isFinite(year) ? String(year) : "年份待补" });
    for (let i = 0; i < items.length; i++) {
      items[i].x = x;
      items[i].y = (i - (items.length - 1) / 2) * 48;
    }
  }
  return labels;
}

// Nearby nodes still repel exactly. Distant cells use their centroid in large graphs.
function repelNodes(nodes, alpha, force) {
  const grid = new Map();
  const size = 100;
  for (const node of nodes) {
    const x = Math.floor(node.x / size), y = Math.floor(node.y / size);
    const key = x + "," + y;
    let cell = grid.get(key);
    if (!cell) grid.set(key, cell = { x, y, sx: 0, sy: 0, nodes: [] });
    cell.nodes.push(node);
    cell.sx += node.x;
    cell.sy += node.y;
  }
  function repel(node, x, y, count) {
    let dx = node.x - x, dy = node.y - y;
    let distanceSquared = dx * dx + dy * dy;
    if (distanceSquared < 1) { dx = Math.random() - 0.5; dy = Math.random() - 0.5; distanceSquared = 1; }
    const value = Math.min(force * alpha * count / distanceSquared, 4) / Math.sqrt(distanceSquared);
    node.vx += dx * value;
    node.vy += dy * value;
  }
  for (const cell of grid.values()) {
    for (const node of cell.nodes) {
      for (const other of grid.values()) {
        if (Math.abs(cell.x - other.x) <= 1 && Math.abs(cell.y - other.y) <= 1) {
          for (const neighbor of other.nodes) if (node !== neighbor) repel(node, neighbor.x, neighbor.y, 1);
        } else {
          const count = other.nodes.length;
          repel(node, other.sx / count, other.sy / count, count);
        }
      }
    }
  }
}

module.exports = { GRAPH_VIEWS, graphPerspective, timelineLayout, repelNodes };
