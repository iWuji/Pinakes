"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const model = require("../src/main.js");
const { createLibraryService } = require("../src/library-service.js");
const { createPaperSearch, prepareSearchEntry, formatSearchEvidence } = require("../src/paper-search.js");
const { createActivityLog, activityCalendar } = require("../src/activity-log.js");
const adapters = require("../src/adapters.js");
const host = require("./test-host.cjs");

async function testLibraryService() {
  let cachedReads = 0;
  let schemaReads = 0;
  let schemaMtime = 100;
  let schemaSize = 10;
  let schemaJson = JSON.stringify({ ...model.DEFAULT_SCHEMA, schema_version: 2 });

  const fileA = { path: "papers/dir/【2026】a/【2026】a.md", basename: "【2026】a", extension: "md", stat: { mtime: 1, ctime: 1, size: 20 } };
  const fileB = { path: "papers/dir/【2026】b/【2026】b.md", basename: "【2026】b", extension: "md", stat: { mtime: 1, ctime: 1, size: 20 } };
  const files = [fileA, fileB];
  const byPath = new Map(files.map(f => [f.path, f]));
  const contents = new Map([
    [fileA.path, "---\ntitle: 'Alpha'\nkind: paper\nyear: 2026\n---\nBody A"],
    [fileB.path, "---\ntitle: 'Beta'\nkind: paper\nyear: 2026\n---\nBody B"],
  ]);

  const vault = {
    getMarkdownFiles: () => files,
    getAbstractFileByPath: p => byPath.get(p) || null,
    cachedRead: async f => {
      cachedReads++;
      await new Promise(resolve => setImmediate(resolve));
      return contents.get(f.path);
    },
    read: async f => contents.get(f.path),
    adapter: {
      exists: async p => p === "_schema/.compiled.json",
      stat: async p => p === "_schema/.compiled.json" ? { mtime: schemaMtime, size: schemaSize } : null,
      read: async p => {
        if (p === "_schema/.compiled.json") { schemaReads++; return schemaJson; }
        throw new Error("unexpected read: " + p);
      },
    },
  };

  const service = createLibraryService({ app: { vault }, plugin: { settings: { rootNote: "" } }, model });

  // Parallel snapshot coalescing: 3 concurrent calls must read each file only once.
  const [s1, s2, s3] = await Promise.all([
    service.snapshot({ reuseRecords: true }),
    service.snapshot({ reuseRecords: true }),
    service.snapshot({ reuseRecords: true }),
  ]);
  assert.equal(cachedReads, 2, "3 parallel reuseRecords snapshots must coalesce into one read per file");
  assert.equal(s1.records.length, 2);
  assert.equal(s2.records.length, 2);
  assert.equal(s3.records.length, 2);
  assert.equal(schemaReads, 1, "schema() must be read once during coalesced snapshots");

  // Schema cache hit when stat is unchanged, reload when mtime/size changes.
  const scSame = await service.schema();
  assert.equal(scSame.schema_version, 2);
  assert.equal(schemaReads, 1, "schema() must reuse cache when mtime and size are unchanged");

  schemaMtime = 200;
  schemaJson = JSON.stringify({ ...model.DEFAULT_SCHEMA, schema_version: 3 });
  const scUpdated = await service.schema();
  assert.equal(scUpdated.schema_version, 3);
  assert.equal(schemaReads, 2, "schema() must reload when stat mtime changes");

  // clear() must drop recordCache and cachedSchema.
  service.clear();
  await service.snapshot({ reuseRecords: true });
  assert.equal(cachedReads, 4, "clear() must evict recordCache so next snapshot re-reads files");
  assert.equal(schemaReads, 3, "clear() must evict cachedSchema so next schema() re-reads file");
}

function testAdaptersStatCache() {
  adapters.clearStatCache();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pnx-stat-"));
  try {
    fs.writeFileSync(path.join(dir, "one.txt"), "1");
    const first = adapters.statLocal(dir);
    assert.deepEqual({ ok: first.ok, isDir: first.isDir, files: first.files, dirs: first.dirs },
      { ok: true, isDir: true, files: 1, dirs: 0 });
    // Mutating caller copy must not pollute cached entry.
    first.files = 999;
    const second = adapters.statLocal(dir);
    assert.equal(second.files, 1, "cached statLocal result must return a shallow copy");

    // Adding a file must invalidate the directory cache immediately.
    const before = fs.statSync(dir);
    fs.writeFileSync(path.join(dir, "two.txt"), "2");
    // Ensure mtime shifts on fast filesystems where two ops land in the same tick.
    const after = fs.statSync(dir);
    if (after.mtimeMs === before.mtimeMs && after.ctimeMs === before.ctimeMs && after.size === before.size) {
      const next = new Date(Date.now() + 2000);
      fs.utimesSync(dir, next, next);
    }
    const third = adapters.statLocal(dir);
    assert.equal(third.files, 2, "statLocal must reflect newly created file");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const missing = adapters.statLocal(dir);
  assert.equal(missing.ok, false, "removed directory must report ok: false");
}

async function testPaperSearch() {
  // NFKC-expanding Unicode ligature (ﬁ -> fi) and fullwidth letters (ＡＢＣ -> abc) before matched term.
  const ligaturePrefix = "ﬁ".repeat(12) + " ＡＢＣ ".repeat(4) + "x ".repeat(30);
  const body = ligaturePrefix + "QuantumNeedle appears inside this sentence for verification.";
  const entry = prepareSearchEntry({
    path: "papers/d/【2026】q/【2026】q.md",
    basename: "【2026】q",
    title: "Quantum Test",
    body,
  });
  const needle = "quantumneedle";
  const offset = entry.search.fields.body[0].text.indexOf(needle);
  assert.ok(offset > 0);
  const evidence = formatSearchEvidence([{
    field: "body",
    mode: "exact",
    source: entry.search.fields.body[0],
    offset,
    term: needle,
  }]);
  assert.equal(evidence.label, "正文");
  assert.ok(evidence.excerpt.includes("QuantumNeedle"), "NFKC-expanded prefix must keep matched term inside excerpt");

  // ASCII / CJK fast-path accuracy.
  const cjk = prepareSearchEntry({
    path: "papers/d/【2026】c/【2026】c.md",
    basename: "【2026】c",
    title: "中文测试",
    body: "前文".repeat(40) + "关键机制就在这里并且需要完整出现在摘录中" + "后文".repeat(40),
  });
  const cjkTerm = "关键机制";
  const cjkOffset = cjk.search.fields.body[0].text.indexOf(cjkTerm);
  const cjkEvidence = formatSearchEvidence([{
    field: "body",
    mode: "exact",
    source: cjk.search.fields.body[0],
    offset: cjkOffset,
    term: cjkTerm,
  }]);
  assert.ok(cjkEvidence.excerpt.includes(cjkTerm));

  // suggest() limit + Omnisearch merge path.
  const docs = Array.from({ length: 12 }, (_, i) => ({
    path: `papers/d/【2026】p${i}/【2026】p${i}.md`,
    basename: `【2026】p${i}`,
    extension: "md",
    text: `---\ntitle: 'Transformer Paper ${i}'\nkind: paper\n---\n## 整体综述\nTransformer details ${i}\n`,
  }));
  const docMap = new Map(docs.map(d => [d.path, d]));
  const vault = {
    getMarkdownFiles: () => docs,
    getAbstractFileByPath: p => docMap.get(p) || null,
    cachedRead: async f => f.text,
    getName: () => "vault",
  };
  const search = createPaperSearch({
    vault,
    schema: async () => model.DEFAULT_SCHEMA,
    parseFrontmatter: model.parseFrontmatter,
    kindOfPath: model.kindOfPath,
    fallbackSchema: model.DEFAULT_SCHEMA,
    extractOverview: text => model.browseNoteSnapshot(text).overview,
    getOmnisearch: () => ({
      search: async () => [
        { path: docs[10].path, vault: "vault" },
        { path: docs[11].path, vault: "vault" },
      ],
    }),
  });
  const localOnly = await search.suggest("transformer", 4, false);
  assert.equal(localOnly.source, "local");
  assert.equal(localOnly.results.length, 4);
  assert.ok(localOnly.results.every(r => r.evidence && typeof r.excerpt === "string"));

  const merged = await search.suggest("transformer", 4, true);
  assert.equal(merged.source, "omnisearch");
  assert.equal(merged.results.length, 4);
  assert.ok(merged.results.some(r => r.path === docs[10].path), "Omnisearch-boosted hit must appear in top results");
  assert.ok(merged.results.every(r => r.evidence && typeof r.excerpt === "string"));
}

async function testActivityLog() {
  // activityCalendar across leap year boundary (2024-03-01).
  const cal = activityCalendar({
    version: 1,
    startedOn: "2024-01-01",
    days: {
      "2024-02-28": { added: 1, status: 0, edited: 0 },
      "2024-02-29": { added: 0, status: 2, edited: 0 },
      "2024-03-01": { added: 0, status: 0, edited: 1 },
    },
  }, new Date(2024, 2, 1, 12));
  assert.equal(cal.today, "2024-03-01");
  assert.equal(cal.streak, 3, "streak must include leap day 2024-02-29");
  assert.equal(cal.activeDays, 3);
  assert.equal(cal.total, 4);
  assert.equal(cal.todayCount, 1);

  // init() skips skip_dirs before reading and parses frontmatter once per paper.
  const files = [
    { path: ".obsidian/ignored.md", basename: "ignored", extension: "md" },
    { path: "papers/d/【2026】p1/【2026】p1.md", basename: "【2026】p1", extension: "md" },
    { path: "papers/d/【索引】d.md", basename: "【索引】d", extension: "md" },
  ];
  const readPaths = [];
  let parseCount = 0;
  const schema = { ...model.DEFAULT_SCHEMA, scan: { skip_dirs: [".obsidian"], skip_files: [] } };
  const log = createActivityLog({
    vault: {
      configDir: ".obsidian",
      getMarkdownFiles: () => files,
      getAbstractFileByPath: p => files.find(f => f.path === p) || null,
      cachedRead: async f => {
        readPaths.push(f.path);
        return f.path.includes("p1") ? "---\nkind: paper\ntitle: P1\n---\nBody" : "---\nkind: direction\n---\n";
      },
      adapter: { exists: async () => false, write: async () => {}, mkdir: async () => {} },
    },
    schema: async () => schema,
    model: {
      kindOfPath: model.kindOfPath,
      parseFrontmatter: text => { parseCount++; return model.parseFrontmatter(text); },
    },
  });
  await log.init();
  assert.deepEqual(readPaths, [files[1].path, files[2].path], "skip_dirs files must be excluded before reading");
  assert.equal(parseCount, 2, "init() must parse frontmatter only once per read file");
  await log.dispose();
}

async function testExplorerViewLifecycle() {
  const vm = require("node:vm");
  const source = fs.readFileSync(path.resolve(__dirname, "../src/main.js"), "utf8");
  const docListeners = [];
  const docStub = {
    body: { classList: { contains: () => false } },
    addEventListener(type, fn, capture) { docListeners.push({ type, fn, capture }); },
    removeEventListener(type, fn, capture) {
      const idx = docListeners.findIndex(item => item.type === type && item.fn === fn && item.capture === capture);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  let clearedTimers = 0;
  const winStub = {
    setTimeout,
    clearTimeout(id) { clearedTimers++; clearTimeout(id); },
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: true }),
  };
  const views = new Map();
  class PluginBase {
    register() {}
    registerEvent() {}
    registerInterval(id) { clearInterval(id); }
    loadData() { return Promise.resolve({ welcomed: true }); }
    saveData() { return Promise.resolve(); }
    addSettingTab() {}
    registerView(type, factory) { views.set(type, factory); }
    addRibbonIcon() {}
    addCommand() {}
  }
  class ItemViewBase {
    constructor(leaf) { this.leaf = leaf; this.app = leaf.app; this.contentEl = new host.Element(); }
    registerEvent() {}
  }
  const moduleStub = { exports: {} };
  vm.runInNewContext(source, {
    module: moduleStub,
    exports: moduleStub.exports,
    Buffer,
    Math,
    setInterval,
    clearInterval,
    setTimeout,
    clearTimeout,
    document: docStub,
    window: winStub,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    navigator: { clipboard: { writeText: async () => {} } },
    require: name => name === "obsidian" ? {
      Plugin: PluginBase,
      ItemView: ItemViewBase,
      PluginSettingTab: class {},
      SuggestModal: class {},
      Modal: class {},
      Menu: class {},
      Component: class {},
      TFile: class {},
      Notice: class {},
      setIcon: () => {},
      addIcon: () => {},
      debounce: fn => fn,
      MarkdownRenderer: { render: async () => {} },
    } : name.startsWith("./") ? require(path.resolve(__dirname, "../src", name)) : require(name),
  });
  const Plugin = moduleStub.exports;
  const plugin = new Plugin();
  const app = {
    vault: {
      configDir: ".obsidian",
      on: () => ({}),
      getMarkdownFiles: () => [],
      getAbstractFileByPath: () => null,
      adapter: { exists: async () => false, read: async () => "", write: async () => {}, mkdir: async () => {} },
    },
    workspace: {
      on: () => ({}),
      onLayoutReady: () => {},
      getLeavesOfType: () => [],
      activeLeaf: null,
    },
  };
  plugin.app = app;
  plugin.settings = { welcomed: true, readingStates: [] };
  await plugin.onload();

  const viewFactory = views.get("pinakes-explorer-view");
  assert.ok(viewFactory, "ExplorerView must be registered");
  const view = viewFactory({ app });
  view.stageEl = new host.Element();
  view.stageEl.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  view.canvas = new host.Element("canvas");
  view.canvas.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 600 });
  view.canvas.setPointerCapture = () => {};
  view.canvas.focus = () => {};
  view.tipEl = new host.Element();
  view.statusEl = new host.Element();
  const simNode = { id: "a", x: 0, y: 0, r: 10, fixed: false, node: { path: "a", basename: "a", title: "A" } };
  view.simNodes = [simNode];
  view.simEdges = [];
  view.index = { nodes: new Map([["a", simNode.node]]) };
  view.k = 1; view.tx = 0; view.ty = 0; view.w = 800; view.h = 600;
  view.requestDraw = () => {};
  view.startLoop = () => {};
  view.wireCanvas();

  // pointercancel during node drag must release dragSim and fixed flag.
  view.canvas.events.pointerdown({ clientX: 0, clientY: 0, pointerId: 1 });
  assert.equal(view.dragSim, simNode);
  assert.equal(simNode.fixed, true);
  view.canvas.events.pointercancel({ pointerId: 1 });
  assert.equal(view.dragSim, null, "pointercancel must clear dragSim");
  assert.equal(simNode.fixed, false, "pointercancel must unfix dragged node");

  // openRelPicker must not leak extra document listeners after closeMenu() / onClose().
  view.setStatus("hello", "ok");
  assert.ok(view.statusTimer, "statusTimer should be active after setStatus");
  view.openRelPicker(simNode.node, { x: 10, y: 10 });
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(docListeners.length, 2, "openRelPicker should attach only openTypeMenu's pointerdown + keydown listeners");

  await view.onClose();
  assert.equal(view.statusTimer, null, "onClose() must clear statusTimer");
  assert.ok(clearedTimers >= 1, "onClose() must invoke clearTimeout on active statusTimer");
  assert.equal(docListeners.length, 0, "onClose() must remove all document listeners attached by open menu");
}

(async () => {
  await testLibraryService();
  testAdaptersStatCache();
  await testPaperSearch();
  await testActivityLog();
  await testExplorerViewLifecycle();
  console.log("PASS: test-engineering (libraryService, adapters stat cache, paperSearch, activityLog, ExplorerView lifecycle)");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
