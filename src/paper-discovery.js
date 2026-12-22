"use strict";

const RELATIONS = new Set(["extends", "uses", "competes", "contradicts"]);
const MAX_TRAIL = 80;
const MAX_SCOPES = 12;
const MAX_SKIPS = 16;

function browsePool(papers) {
  const unread = papers.filter(paper => !paper.reading || paper.reading === "未读");
  if (unread.length) return { pool: unread, reason: "优先未读" };
  const unrated = papers.filter(paper => paper.importance == null);
  if (unrated.length) return { pool: unrated, reason: "优先未设置重要度" };
  return { pool: papers, reason: "随机回顾" };
}

function pickBrowsePaper(papers, previousPath = null, random = Math.random) {
  const { pool, reason } = browsePool(papers.filter(paper => paper.kind === "paper" && paper.path !== previousPath));
  return { paper: pool[Math.floor(random() * pool.length)] || null, reason, count: pool.length };
}

function relatedPapers(index, history) {
  const recent = new Set(history.slice(0, 6).map(entry => entry.path));
  const related = new Map();
  for (const { src, dst, type } of index.edges) {
    if (!RELATIONS.has(type)) continue;
    if (recent.has(src) && index.nodes.get(dst)?.kind === "paper" && !related.has(dst)) related.set(dst, index.nodes.get(src));
    if (recent.has(dst) && index.nodes.get(src)?.kind === "paper" && !related.has(src)) related.set(src, index.nodes.get(dst));
  }
  return related;
}

function discoveryInput(state, catalog, vault) {
  return {
    index: state.index, catalog,
    papers: [...state.index.nodes.values()].filter(node => node.kind === "paper"),
    createdAt: path => vault.getAbstractFileByPath(path)?.stat?.ctime,
  };
}

function createPaperDiscovery(plugin, random = Math.random, now = Date.now) {
  let pending = Promise.resolve();
  const data = () => plugin.settings.paperDiscovery ??= { scope: "", tracks: [], skipped: [] };
  const scope = () => plugin.settings.paperDiscovery?.scope || "";
  const save = () => {
    const task = pending.then(() => plugin.saveData(plugin.settings));
    pending = task.catch(error => console.warn("Pinakes: could not save paper discovery", error));
    return task;
  };

  function select(input, { scope: requested = scope(), step = 0, path, skipped = false, reconsider = false } = {}) {
    const { index, catalog, createdAt } = input;
    const state = data();
    const active = catalog.byDomain.has(requested) || catalog.byPath.has(requested) ? requested : "";
    const track = state.tracks.find(entry => entry.scope === active) || { scope: active, trail: [], cursor: -1, seen: [] };
    const matches = input.papers.filter(paper => {
      if (!active) return true;
      const dir = catalog.byPaper.get(paper.path);
      return dir?.path === active || dir?.groupPath === active;
    });
    const byPath = new Map(matches.map(paper => [paper.path, paper]));
    const present = track.trail[track.cursor];
    const trail = track.trail.filter(item => byPath.has(item));
    let cursor = byPath.has(present) ? track.trail.slice(0, track.cursor + 1).filter(item => byPath.has(item)).length - 1
      : track.trail.slice(0, track.cursor).filter(item => byPath.has(item)).length - 1;
    let seen = track.seen.filter(item => byPath.has(item));
    const history = plugin.settings.readingHistory || [];
    const recent = history.slice(0, 6);
    const related = relatedPapers(index, recent);

    const append = next => {
      trail.splice(cursor + 1, trail.length, next);
      if (trail.length > MAX_TRAIL) trail.shift();
      cursor = trail.length - 1;
      if (!seen.includes(next)) seen.push(next);
    };
    if (path && byPath.has(path) && trail[cursor] !== path) append(path);
    const current = byPath.get(trail[cursor]);
    if (step < 0 && cursor > 0) cursor--;
    else if (step > 0 && cursor + 1 < trail.length) cursor++;
    else if (step >= 0 && (!current || step > 0 || (reconsider && browsePool(matches).reason !== browsePool([current]).reason))) {
      const alternatives = matches.filter(paper => paper.path !== current?.path);
      const visited = new Set(seen);
      let fresh = alternatives.filter(paper => !visited.has(paper.path));
      if (!fresh.length && alternatives.length) {
        seen = current ? [current.path] : [];
        fresh = alternatives;
      }
      if (!current && recent[0] && fresh.some(paper => paper.path !== recent[0].path))
        fresh = fresh.filter(paper => paper.path !== recent[0].path);
      const { pool, reason } = browsePool(fresh);
      if (pool.length) {
        if (skipped && current) state.skipped = [...state.skipped, current.path].slice(-MAX_SKIPS);
        const near = catalog.byPaper.get(recent[0]?.path);
        const recentPaths = new Set(recent.map(entry => entry.path));
        const cutoff = now() - 90 * 86400000;
        const weights = pool.map(paper => {
          let weight = 1;
          const direction = catalog.byPaper.get(paper.path);
          if (related.has(paper.path)) weight *= 2.5;
          if (direction && (direction.path === near?.path || direction.groupPath && direction.groupPath === near?.groupPath)) weight *= 1.5;
          const added = createdAt(paper.path);
          if (reason === "优先未读" && added > 0 && added < cutoff) weight *= 1.25;
          if (recentPaths.has(paper.path)) weight *= 0.5;
          for (const skip of state.skipped) if (skip === paper.path) weight *= 0.75;
          return weight;
        });
        let ticket = random() * weights.reduce((sum, weight) => sum + weight, 0);
        const chosen = weights.findIndex(weight => (ticket -= weight) < 0);
        append(pool[chosen < 0 ? pool.length - 1 : chosen].path);
      }
    }

    const changed = state.scope !== active || cursor !== track.cursor || trail.length !== track.trail.length ||
      trail.some((item, i) => item !== track.trail[i]) || seen.length !== track.seen.length ||
      seen.some((item, i) => item !== track.seen[i]);
    if (changed) {
      state.scope = active;
      state.tracks = [{ scope: active, trail, cursor, seen }, ...state.tracks.filter(entry => entry !== track)].slice(0, MAX_SCOPES);
      save().catch(() => {});
    }
    const paper = byPath.get(trail[cursor]) || null;
    return {
      scope: active, paper, related: paper && related.get(paper.path),
      canBack: cursor > 0, canNext: matches.length > 1,
    };
  }

  function rekey(oldPath, newPath) {
    const state = plugin.settings.paperDiscovery;
    if (!state) return Promise.resolve();
    let changed = false;
    const replace = path => {
      if (path !== oldPath && !path.startsWith(oldPath + "/")) return path;
      changed = true;
      return newPath + path.slice(oldPath.length);
    };
    state.scope = replace(state.scope);
    state.skipped = state.skipped.map(replace);
    for (const track of state.tracks) {
      track.scope = replace(track.scope);
      track.trail = track.trail.map(replace);
      track.seen = track.seen.map(replace);
    }
    return changed ? save() : Promise.resolve();
  }

  return { scope, select, rekey, flush: () => pending };
}

module.exports = { createPaperDiscovery, discoveryInput, pickBrowsePaper };
