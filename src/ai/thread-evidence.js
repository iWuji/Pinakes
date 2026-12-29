"use strict";

const { createHash } = require("crypto");
const digest = value => createHash("sha256").update(value).digest("hex");

// Codex retains the actual earlier messages. Keep only fingerprints here, never
// excerpt text, grants or tool results. Revalidate against this turn's sources.
function threadEvidence(request, catalog, supplement) {
  if (!request.paperPrompt) return;
  const { key, render } = request.paperPrompt;
  const skills = digest(catalog);
  const entries = request.preview.map(source => ({
    hash: digest(JSON.stringify([source.kind, source.path, source.page, source.section, source.body, source.truncated])), id: source.id,
  }));
  // Stateless APIs retain Q&A only. Remove repeated headers and the extra copy
  // of the last Q&A, but include every current passage in full.
  const prepare = previous => {
    const prior = previous?.key === key ? previous.entries : [];
    const next = [];
    const sources = request.preview.map((source, index) => {
      const entry = entries[index];
      const match = prior.find(item => item.hash === entry.hash && item.age < 4);
      if (match) {
        next.push({ ...match, age: match.age + 1 });
        return { id: entry.id, section: source.section || (source.page ? "PDF 第 " + source.page + " 页" : "题录"), priorId: match.id, turnsAgo: match.age + 1 };
      }
      next.push({ ...entry, age: 0 });
      const { path, ...current } = source;
      return current;
    });
    const repeated = sources.some(item => item.priorId);
    const sameCatalog = repeated && previous.skills === skills && previous.catalogAge < 4;
    const text = repeated ? render(sources) + (sameCatalog ? "\n技能目录同前，按需 load_skill。" : catalog) + supplement : null;
    return { text, state: { key, entries: next, skills, catalogAge: sameCatalog ? previous.catalogAge + 1 : 0 } };
  };
  prepare.standalone = () => render(request.preview.map(({ path, title, ...source }) => source), true) + catalog + supplement;
  return prepare;
}

module.exports = { threadEvidence, digest };
