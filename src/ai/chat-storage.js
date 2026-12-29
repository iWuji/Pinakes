"use strict";

const { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, promises } = require("fs");
const { join } = require("path");

const RECORD = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.json$/i;
const validContext = context => context && typeof context.type === "string" && typeof context.title === "string";
const validTurn = turn => turn && typeof turn.question === "string" && typeof turn.reply === "string" &&
  validContext(turn.context) && Array.isArray(turn.sources);

function parseRecord(text, name) {
  const record = JSON.parse(text);
  if (record?.version !== 1 || record.id + ".json" !== name || !validContext(record.context) ||
    !Array.isArray(record.turns) || !record.turns.every(validTurn)) throw new Error("Invalid session");
  return record;
}

function signature(target) {
  const info = statSync(target);
  return [info.ino, info.mtimeMs, info.size].join(":");
}

function summaryOf(record) {
  const { id, context, title, name, createdAt, lastUsed, archivedAt, turns, draft, activeSkill, research } = record;
  const references = new Set();
  for (const path of context.paths || []) references.add(path);
  for (const turn of turns) for (const path of [turn.context.path, turn.context.pdf, turn.editCheckpoint?.path, ...(turn.context.paths || []), ...turn.sources.map(item => item.path)]) {
    if (path) references.add(path);
  }
  return { id, context, name, createdAt, lastUsed, archivedAt, title: (name || title || turns[0]?.question || draft || activeSkill?.name || "").slice(0, 240),
    hasContent: Boolean(draft || activeSkill || turns.length || research), turnCount: turns.length, references: [...references],
    researchPhase: research?.phase, researchStarted: Boolean(research?.question) };
}

function createChatStorage(vault) {
  const path = `${vault?.configDir || ".obsidian"}/plugins/pinakes-explorer/ai-chats`;
  const directory = vault?.adapter?.getFullPath?.(path);
  if (!directory) return null;

  function listFiles() {
    try { return readdirSync(directory); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }

  function writeAtomic(target, data) {
    const temporary = target + ".tmp";
    try {
      writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, encoding: "utf8" });
      renameSync(temporary, target);
    } catch (error) {
      try { rmSync(temporary, { force: true }); } catch (_) { /* Keep the last committed file. */ }
      throw error;
    }
  }

  function readCached(target, id) {
    const cached = JSON.parse(readFileSync(target + ".summary", "utf8"));
    if (cached.signature !== signature(target) || cached.summary?.id !== id ||
      !validContext(cached.summary.context)) throw new Error("Stale summary");
    return cached.summary;
  }

  function updateCache(target, record) {
    try { writeAtomic(target + ".summary", { signature: signature(target), summary: summaryOf(record) }); }
    catch (_) { /* A missing cache is rebuilt from the record. */ }
  }

  return {
    read(repairCache = true) {
      const summaries = [];
      let damaged = 0;
      for (const name of listFiles().filter(file => RECORD.test(file))) {
        const target = join(directory, name);
        try { summaries.push(readCached(target, name.slice(0, -5))); }
        catch (_) {
          try {
            const record = parseRecord(readFileSync(target, "utf8"), name);
            summaries.push(summaryOf(record));
            if (repairCache) updateCache(target, record);
          } catch (_) { damaged++; }
        }
      }
      return { summaries, damaged };
    },

    open(id) {
      const name = id + ".json";
      if (!RECORD.test(name)) throw new Error("Invalid session");
      return parseRecord(readFileSync(join(directory, name), "utf8"), name);
    },

    async search(id) {
      const name = id + ".json";
      if (!RECORD.test(name)) return null;
      try { return parseRecord(await promises.readFile(join(directory, name), "utf8"), name); }
      catch (_) { return null; }
    },

    write(record) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const target = join(directory, record.id + ".json");
      writeAtomic(target, record);
      updateCache(target, record);
    },

    clear() {
      for (const name of listFiles())
        if (RECORD.test(name.replace(/(?:\.summary)?(?:\.tmp)?$/, ""))) rmSync(join(directory, name), { force: true });
    },

    remove(record) {
      const name = record.id + ".json";
      if (!RECORD.test(name)) return;
      for (const suffix of [".tmp", ".summary", ".summary.tmp", ""]) rmSync(join(directory, name + suffix), { force: true });
    },
  };
}

module.exports = { createChatStorage };
