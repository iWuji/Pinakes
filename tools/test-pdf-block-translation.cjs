"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { translateBlocks, clearTranslationCache } = require("../src/ai/pdf-study.js");
const { machineTranslation } = require("../src/ai/pdf-translation.js");

function plugin(root, reply) {
  return {
    settings: { aiApiKey: "never-store-key", aiModel: "test" },
    calls: [], closes: 0,
    app: { vault: { adapter: root && { getFullPath: path => join(root, path) } } },
    createAiClient(options) {
      assert.deepEqual(options, { fullAccess: false, tools: false });
      return {
        close: () => this.closes++,
        ask: async prompt => {
          const input = JSON.parse(prompt.split("\n").at(-1));
          this.calls.push(input);
          const result = reply ? await reply(input) : input.map(({ id }) => ({ id, text: "译" + id })).reverse();
          return { text: JSON.stringify(result) };
        },
      };
    },
  };
}

async function temporary(t) {
  const root = await fs.mkdtemp(join(tmpdir(), "pinakes-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return { root, dir: join(root, ".obsidian/plugins/pinakes-explorer/pdf-translations") };
}

test("one AI request per page, deduplicated, mapped by ID, reusable per model across plugin reloads", async t => {
  const { root, dir } = await temporary(t);
  const first = plugin(root);
  const result = [];
  const texts = ["Private abstract", "Methods", "Methods", " "];
  const expected = ["译1", "译2", "译2", ""];
  assert.deepEqual(await translateBlocks(first, texts, { onBlock: (i, text) => { result[i] = text; } }), expected);
  assert.deepEqual(result, expected);
  assert.deepEqual(first.calls, [[{ id: 1, text: "Private abstract" }, { id: 2, text: "Methods" }]]);
  for (const name of await fs.readdir(dir)) {
    const data = await fs.readFile(join(dir, name), "utf8");
    assert.doesNotMatch(data, /Private abstract|Methods|never-store-key/);
  }
  const second = plugin(root);
  assert.deepEqual(await translateBlocks(second, texts), expected);
  assert.equal(second.calls.length, 0);
  await translateBlocks(second, ["Methods", "New"]);
  assert.deepEqual(second.calls[0], [{ id: 1, text: "New" }]);
  second.settings.aiModel = "next-model";
  await translateBlocks(second, texts);
  assert.equal(second.calls.length, 2);
  await fs.writeFile(join(dir, "keep.txt"), "private");
  await clearTranslationCache(second);
  assert.deepEqual(await fs.readdir(dir), ["keep.txt"]);
  await translateBlocks(second, texts);
  assert.equal(second.calls.length, 3);
});

test("missing, repeated, out-of-range or empty rows never render or poison the cache", async () => {
  const first = { id: 1, text: "译" };
  for (const bad of [[first], [first, first], [first, { id: 3, text: "译" }], [first, { id: 2, text: "" }]]) {
    const p = plugin(null, () => bad);
    for (let i = 0; i < 2; i++)
      await assert.rejects(translateBlocks(p, ["A", "B"], { onBlock: () => assert.fail() }), /段落编号/);
    assert.equal(p.calls.length, 2);
  }
});

test("aborting or clearing a pending translation prevents stale cache writes", async t => {
  const { root } = await temporary(t);
  const ctrl = new AbortController();
  const stopped = plugin(root, () => { ctrl.abort(); return [{ id: 1, text: "迟到" }]; });
  await assert.rejects(translateBlocks(stopped, ["A"], { signal: ctrl.signal, onBlock: () => assert.fail() }),
    { name: "AbortError" });
  assert.equal(stopped.closes, 1);
  const cleared = plugin(root, async () => {
    await clearTranslationCache(cleared);
    return [{ id: 1, text: "不缓存" }];
  });
  await translateBlocks(cleared, ["A"]);
  assert.equal(cleared.calls.length, 1);
  assert.deepEqual(await translateBlocks(plugin(root), ["A"]), ["译1"]);
});

test("oversized entries are evicted and corrupt buckets are cache misses", async t => {
  const { root, dir } = await temporary(t);
  await translateBlocks(plugin(root, () => [{ id: 1, text: "大".repeat(90000) }]), ["A"]);
  assert.deepEqual(await translateBlocks(plugin(root), ["A"]), ["译1"]);
  const name = (await fs.readdir(dir))[0];
  const path = join(dir, name);
  assert.ok((await fs.stat(path)).size < 256 * 1024);
  await fs.writeFile(path, "broken");
  const reload = plugin(root);
  await translateBlocks(reload, ["A"]);
  assert.equal(reload.calls.length, 1);
});

test("local translation batches by target language and preserves the order of interleaved blocks", async t => {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const { q, target } = JSON.parse(data);
    requests.push(q.length);
    res.end(JSON.stringify({ translatedText: q.map(text => target + ":" + text) }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const p = plugin();
  p.settings = { pdfTranslation: "local", pdfTranslationPort: server.address().port };
  const lines = ["One", "实验", ...Array.from({ length: 50 }, (_, i) => "Block " + i)];
  const result = await translateBlocks(p, lines);
  assert.deepEqual(result, lines.map(text => (text === "实验" ? "en:" : "zh:") + text));
  assert.deepEqual(requests, [1, 50, 1]);
  assert.equal(p.calls.length, 0);
});

test("DeepL batches retain ordering and reject incomplete output", async () => {
  const settings = { pdfTranslation: "deepl", pdfDeepLKey: "test:fx" };
  const batch = ["A", "B"];
  const request = async (_, init) => {
    assert.deepEqual(JSON.parse(init.body).text, batch);
    return { ok: true, json: async () => ({ translations: [{ text: "甲" }, { text: "乙" }] }) };
  };
  assert.deepEqual(await machineTranslation(settings, batch, undefined, request), ["甲", "乙"]);
  await assert.rejects(machineTranslation(settings, batch, undefined,
    async () => ({ ok: true, json: async () => ({ translations: [{ text: "甲" }] }) })), /不匹配/);
});
