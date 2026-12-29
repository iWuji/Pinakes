"use strict";

const { createHash, randomUUID } = require("crypto");
const { lstat, mkdir, readFile, rename, rm, writeFile } = require("fs/promises");
const { join } = require("path");

// 64 fixed buckets, each up to 256 KiB. Only the translated text and opaque
// content keys are persisted. A page touches only the buckets it needs.
const LIMIT = 256 * 1024;
const stores = new WeakMap();
const digest = value => createHash("sha256").update(value).digest("hex");
const bucket = key => parseInt(key.slice(0, 2), 16) % 64;

async function available(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
}

function blockCache(plugin) {
  if (stores.has(plugin)) return stores.get(plugin);
  const vault = plugin.app?.vault;
  const dir = vault?.adapter?.getFullPath?.(`${vault.configDir || ".obsidian"}/plugins/pinakes-explorer/pdf-translations`);
  const memory = new Map();
  const file = n => join(dir, n + ".json");
  let queue = Promise.resolve();
  function enqueue(operation) {
    const work = queue.then(operation);
    queue = work.catch(() => {});
    return work;
  }
  async function load(n) {
    if (memory.has(n)) return memory.get(n);
    const data = new Map();
    memory.set(n, data);
    if (!dir) return data;
    try {
      const stat = await available(file(n));
      if (!stat?.isFile() || stat.size > LIMIT) return data;
      const rows = JSON.parse(await readFile(file(n), "utf8"));
      for (const [key, text] of rows) {
        if (/^[0-9a-f]{64}$/.test(key) && typeof text === "string" && text.trim()) data.set(key, text);
      }
    } catch (_) { data.clear(); } // A corrupt or unavailable cache is a miss.
    return data;
  }
  async function save(n) {
    const data = memory.get(n);
    let bytes = 2;
    const rows = [];
    for (const pair of [...data].reverse()) {
      const json = JSON.stringify(pair);
      const size = Buffer.byteLength(json) + 1;
      if (bytes + size > LIMIT) { data.delete(pair[0]); continue; }
      bytes += size;
      rows.push(json);
    }
    if (!dir) return;
    const temp = file(n) + "." + randomUUID() + ".tmp";
    try {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      if (!(await lstat(dir)).isDirectory()) return;
      await writeFile(temp, "[" + rows.reverse().join(",") + "]", { mode: 0o600, flag: "wx" });
      await rename(temp, file(n));
    } catch (_) {
      await rm(temp, { force: true }).catch(() => {});
    }
  }
  const cache = {
    generation: 0,
    get: keys => enqueue(async () => {
      if (dir && (await available(dir).catch(() => null))?.isSymbolicLink()) return [];
      await Promise.all([...new Set(keys.map(bucket))].map(load));
      return keys.map(key => memory.get(bucket(key)).get(key));
    }),
    put: (rows, generation) => enqueue(async () => {
      if (generation !== cache.generation) return;
      const touched = new Set();
      for (const [key, value] of rows) {
        const n = bucket(key);
        if (!memory.has(n)) continue;
        memory.get(n).set(key, value);
        touched.add(n);
      }
      await Promise.all([...touched].map(save));
    }),
    clear() {
      cache.generation++;
      return enqueue(async () => {
        memory.clear();
        if (!dir || !(await available(dir))?.isDirectory()) return;
        await Promise.all(Array.from({ length: 64 }, (_, n) => rm(file(n), { force: true })));
      });
    },
  };
  stores.set(plugin, cache);
  return cache;
}

module.exports = { blockCache, digest };
