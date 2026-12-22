const assert = require('node:assert/strict');
const { createPaperSearch, prepareSearchEntry, searchEntries, searchEvidence } = require('../src/paper-search.js');
const { fixture, click, setOmnisearch } = require('./test-host.cjs');
const model = require('../src/main.js');
const paperPath = name => `papers/test/【2026】${name}/【2026】${name}.md`;
const record = (path, title, tags, summary, body) => prepareSearchEntry({ path, title, basename: path.split('/').pop().slice(0, -3), tags, summary, body });
const records = [
  record(paperPath('tiger'), 'TIGER: Generative Retrieval with Semantic IDs', ['semantic-id'], '用层次编码做生成式检索', '## 整体综述\n提出 vector quantization 机制。'),
  record(paperPath('rank'), 'Ranking with Language Models', ['ranking'], '排序与召回的对照', '## 整体综述\nGenerative Retrieval is a useful comparison.'),
  record(paperPath('embedding'), 'Embedding Alignment', ['representation'], '嵌入对齐', '## 整体综述\n偏好学习和用户表征。'),
];
function build(f, getOmnisearch = () => null) {
  return createPaperSearch({ vault: f.app.vault, schema: async () => model.DEFAULT_SCHEMA,
    parseFrontmatter: model.parseFrontmatter, kindOfPath: model.kindOfPath, fallbackSchema: model.DEFAULT_SCHEMA, getOmnisearch,
    extractOverview: content => model.browseNoteSnapshot(content).overview });
}
async function populated() {
  const f = fixture(true);
  for (const record of records) await f.app.vault.create(record.path, `---\ntitle: '${record.title}'\ntags: [${record.tags.join(', ')}]\nyear: 2026\nreading: 未读\ntable_summary: '${record.summary}'\n---\n${record.body}\n`);
  await f.app.vault.create('papers/test/【索引】test.md', '---\ntitle: TIGER Index\n---\nTIGER');
  await f.app.vault.create('_templates/example.md', '---\nkind: paper\ntitle: TIGER fake template\n---\n');
  return f;
}
const tests = [];
const test = (name, fn) => tests.push({ name, fn });
test('Partial titles, tags, Chinese keywords and body text return relevant papers', () => {
  assert.equal(searchEntries(records, 'generative')[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, 'semantic')[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, '层次编码')[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, 'quantization')[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, '偏好学习')[0].entry.path, records[2].path);
});
test('Unicode letters and numbers are searchable, including Greek and accented titles', () => {
  for (const title of ['α', 'β', 'é', '𠮷', '１２３', 'e\u0301']) {
    const item = record(paperPath('unicode'), title, [], '', '');
    assert.equal(searchEntries([item], title).length, 1, title);
    assert.ok(searchEvidence(item, title).label.includes('标题'));
  }
});
test('Body-only matches explain the result using actual text rather than an unrelated summary', async () => {
  const item = record(paperPath('body'), 'Example', [], '本文介绍推荐系统。',
    '## 整体综述\n普通综述。\n## 论文细节\n' + '背景说明。'.repeat(40) + '训练时使用 propensity 修正样本权重。');
  const evidence = searchEvidence(item, 'propensity');
  assert.equal(evidence.label, '正文');
  assert.ok(evidence.excerpt.includes('propensity')); assert.ok(!evidence.excerpt.includes('本文介绍推荐系统'));
  const f = await populated(); await f.plugin.onload();
  f.contents.set(records[0].path, "---\ntitle: Example\ntable_summary: 本文介绍推荐系统。\n---\n## 整体综述\n普通综述。\n## 论文细节\n训练使用 propensity 修正权重。\n");
  const list = await f.plugin.activateLibrary('papers', { q: 'propensity' });
  assert.equal(list.visibleEntries.length, 1);
  const row = list.list.children[0];
  assert.ok(row.children.some(child => child.textContent === '命中正文'));
  assert.ok(row.children.some(child => child.tag === 'p' && child.textContent.includes('propensity')));
});
test('Typo matches identify the actual tag and wiki aliases keep link-target evidence', async () => {
  const f = await populated(); await f.plugin.onload();
  f.contents.set(records[0].path, '---\ntitle: Neutral\ntags: [transformer]\n---\n## 整体综述\n只显示综述。\n## 论文细节\n[[needle|普通别名]]');
  const home = await f.plugin.activateHome();
  home.search.value = 'transformre'; await home.refreshSuggestions();
  assert.equal(home.searchResults[0].evidence.label, '标签：transformer（近似匹配）');
  assert.ok(home.suggestions.querySelectorAll('button')[0].children.some(e => e.textContent.includes('命中标签：transformer')));
  home.search.value = 'needle'; await home.refreshSuggestions();
  assert.equal(home.searchResults[0].evidence.label, '链接目标：needle');
  assert.equal(home.searchResults[0].excerpt, '只显示综述。');
  const list = await f.plugin.activateLibrary('papers', { q: 'needle' });
  assert.equal(list.visibleEntries.length, 1);
  assert.ok(list.list.children[0].children.some(e => e.tag === 'p' && e.textContent === '链接目标：needle'));
  const alias = await f.plugin.activateLibrary('papers', { q: '普通别名' });
  assert.ok(alias.list.children[0].children.some(e => e.tag === 'p' && e.textContent.includes('普通别名')));
});
test('English misspellings, transposition, omitted characters and abbreviations work', () => {
  for (const query of ['retrievel', 'retrieavl', 'retrival', 'grsi'])
    assert.equal(searchEntries(records, query)[0]?.entry.path, records[0].path, query);
});
test('Multiple query terms may occur across different fields; title outranks body-only matches', () => {
  assert.equal(searchEntries(records, 'tiger quantization')[0].entry.path, records[0].path);
  const matches = searchEntries(records, 'generative retrieval');
  assert.equal(matches.length, 2); assert.equal(matches[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, 'tiger nonexistent').length, 0);
});
test('Empty/punctuation queries are harmless and full-width text normalizes', () => {
  assert.equal(searchEntries(records, 'ＴＩＧＥＲ')[0].entry.path, records[0].path);
  assert.equal(searchEntries(records, '[] ()').length, 0);
  assert.equal(searchEntries(records, '').length, records.length);
});
test('Search cache reads notes once, filters non-papers and refreshes after invalidation', async () => {
  const f = await populated(); let reads = 0; const read = f.app.vault.cachedRead;
  f.app.vault.cachedRead = async file => { reads++; return read(file); };
  const engine = build(f); const first = await engine.suggest('tiger');
  assert.equal(first.results.length, 1); const initial = reads;
  await engine.suggest('semantic'); assert.equal(reads, initial);
  f.contents.set(records[2].path, f.contents.get(records[2].path).replace('偏好学习', 'specialtoken'));
  engine.invalidate(); assert.equal((await engine.suggest('specialtoken')).results[0].path, records[2].path);
  assert.ok(reads > initial);
});
test('Optional Omnisearch integration calls the public API and merges only current paper notes', async () => {
  const f = await populated(); let called;
  const engine = build(f, () => ({ search: async query => { called = query; return [
    { path: records[2].path, score: 100, excerpt: '<b>remote context</b>' },
    { path: records[2].path, score: 90, excerpt: 'duplicate' },
    { path: 'papers/test/【索引】test.md', score: 200 }, { path: 'missing.md', score: 300 },
  ]; } }));
  const result = await engine.suggest('omnisearch-only term');
  assert.equal(called, 'omnisearch-only term'); assert.equal(result.source, 'omnisearch');
  assert.equal(result.results.length, 1); assert.equal(result.results[0].path, records[2].path);
  assert.equal(result.results[0].excerpt, '偏好学习和用户表征。');
});
test('Candidate excerpts show only the overview, never PDF links, details or external snippets', async () => {
  const f = await populated();
  f.contents.set(records[0].path, "---\ntitle: TIGER\n---\n> [!note] 原文 PDF：[[paper.pdf]]\n## 整体概括\n<!-- 写作提示 -->\n只显示这段综述。\n## 论文细节\nquantization 的长篇细节\n## 阅读随记\n个人判断\n");
  const engine = build(f, () => ({ search: async () => [{ path: records[0].path, excerpt: 'PDF external detail' }] }));
  assert.equal((await engine.suggest('quantization')).results[0].excerpt, '只显示这段综述。');
  f.contents.set(records[0].path, '---\ntitle: TIGER\n---\n原文 PDF：paper.pdf\n## 论文细节\nquantization\n');
  engine.invalidate();
  assert.equal((await engine.suggest('quantization')).results[0].excerpt, '');
});
test('Missing, broken, rejected or slow Omnisearch falls back to the built-in search', async () => {
  const f = await populated();
  for (const api of [null, {}, { search: async () => { throw Error('not indexed'); } }, { search: async () => ({ broken: true }) }, { search: () => new Promise(() => {}) }]) {
    const result = await build(f, () => api).suggest('tiger');
    assert.equal(result.source, 'local'); assert.equal(result.results[0].path, records[0].path);
  }
});
test('Results are capped at six and remain local: no upload/HTTP API used', async () => {
  const f = await populated();
  for (let i = 0; i < 9; i++) await f.app.vault.create(paperPath('extra-' + i), `---\ntitle: TIGER example ${i}\n---\n`);
  const result = await build(f).suggest('tiger', 6);
  assert.equal(result.results.length, 6); assert.equal(result.source, 'local');
});
test('Home suggestions open matching papers and support arrow/Enter/Escape without moving Home scroll', async () => {
  const f = await populated(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  home.contentEl.scrollTop = 123; home.search.value = 'retrievel'; await home.refreshSuggestions();
  assert.equal(home.searchResults[0].path, records[0].path); assert.equal(home.search.getAttribute('aria-expanded'), 'true');
  home.search.events.keydown({ key: 'ArrowDown', preventDefault() {} }); assert.equal(home.searchActive, 0);
  assert.ok(home.search.getAttribute('aria-activedescendant'));
  home.search.events.keydown({ key: 'Enter', preventDefault() {} });
  await f.plugin.browseModal.opened; assert.equal(f.plugin.browseModal.file.path, records[0].path);
  assert.equal(home.contentEl.scrollTop, 123); await f.plugin.browseModal.close();
  home.search.value = 'alignment'; await home.refreshSuggestions();
  home.search.events.keydown({ key: 'Escape', preventDefault() {} });
  assert.equal(home.search.getAttribute('aria-expanded'), 'false'); assert.equal(home.searchResults.length, 0);
});
test('Candidate click opens note; plain submit still searches all results', async () => {
  const f = await populated(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  home.search.value = 'tiger'; await home.refreshSuggestions();
  const paper = home.searchResults.findIndex(result => result.path === records[0].path);
  assert.ok(paper >= 0);
  await home.suggestions.querySelectorAll('button')[paper].events.click(); await f.plugin.browseModal.opened;
  assert.equal(f.plugin.browseModal.file.path, records[0].path); await f.plugin.browseModal.close();
  home.search.value = 'retrievel';
  await home.page.children.find(child => child.tag === 'form').events.submit({ preventDefault() {} });
  const list = f.app.workspace.activeLeaf.view; assert.equal(list.filters.q, 'retrievel');
  assert.equal(list.visibleEntries[0].path, records[0].path);
});
test('Home can search author metadata and open a matching research direction', async () => {
  const f = await populated();
  f.contents.set(records[0].path, f.contents.get(records[0].path).replace('year: 2026', 'authors: [Harper Gonzales]\nyear: 2026'));
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  home.search.value = 'Harper Gonzales';
  await home.refreshSuggestions();
  assert.equal(home.searchResults[0].path, records[0].path);
  assert.match(home.searchResults[0].evidence.label, /作者/);
  home.search.value = 'tiger index';
  await home.refreshSuggestions();
  assert.equal(home.searchResults[0].directionResult, true);
  await home.openSearchResult(home.searchResults[0]);
  assert.equal(f.app.workspace.activeLeaf.view.filters.scope, 'papers/test/【索引】test.md');
  assert.equal(f.app.workspace.activeLeaf.view.visibleEntries.length, 3);
});

test('Search routes overview and notes to the card and selects details in the full Markdown editor', async () => {
  const f = await populated();
  const path = records[0].path;
  const doc = '---\ntitle: Search routing\n---\n## 整体综述\nOverview needleone.\n## 论文细节\nDetails needletwo.\n## 阅读随记\nNotes needlethree.';
  f.contents.set(path, doc);
  const getLeaf = f.app.workspace.getLeaf;
  let selection, scrolled;
  f.app.workspace.getLeaf = (...args) => {
    const leaf = getLeaf(...args);
    const open = leaf.openFile;
    leaf.openFile = async function(file, state) {
      await open.call(this, file, state);
      this.view.editor = { getValue: () => f.contents.get(file.path),
        setSelection: (from, to) => { selection = [from, to]; },
        scrollIntoView: range => { scrolled = range; } };
    };
    return leaf;
  };
  const topic = 'deep-research/test/【Deep Research】Search topic.md';
  await f.app.vault.create(topic, '---\nkind: topic\ntitle: Search topic\n---\nResearch needlefour.');
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  for (const [query, key] of [['needleone', 'overview'], ['needlethree', 'notes']]) {
    home.search.value = query;
    await home.refreshSuggestions();
    await home.openSearchResult(home.searchResults[0]);
    const modal = f.plugin.browseModal;
    await modal.opened;
    assert.ok(modal.sections[key].content.classes.has('pnx-search-target'));
    await modal.close();
  }
  const library = await f.plugin.activateLibrary('papers', { q: 'needletwo' });
  await click(library, 'Search routing');
  assert.equal(f.app.openedFile.path, path);
  assert.equal(f.app.openedState.state.mode, 'source');
  assert.deepEqual(selection.map(item => [item.line, item.ch]), [[6, 0], [6, 'Details needletwo.'.length]]);
  assert.equal(scrolled.from.line, 6);
  home.search.value = 'needlefour';
  await home.refreshSuggestions();
  await home.openSearchResult(home.searchResults[0]);
  assert.equal(f.app.openedFile.path, topic);
  assert.equal(selection[0].line, 4);
});

test('Rapid new input and closing Home discard old asynchronous search responses', async () => {
  const f = await populated(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  let release; const read = f.app.vault.cachedRead;
  f.app.vault.cachedRead = async file => { if (file.path === records[0].path && !release) await new Promise(resolve => { release = resolve; }); return read(file); };
  home.search.value = 'tiger'; const old = home.refreshSuggestions();
  while (!release) await Promise.resolve();
  home.search.value = 'alignment'; const next = home.refreshSuggestions(); release(); await Promise.all([old, next]);
  assert.equal(home.searchResults[0].path, records[2].path);
  home.search.value = 'tiger'; const search = home.refreshSuggestions(); home.onClose(); await search;
  assert.equal(home.searchResults.length, 0);
});
test('IME composition does not search or submit partial Chinese text and clearing removes suggestions', async () => {
  const f = await populated(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  home.search.events.compositionstart(); home.search.value = '层'; home.search.events.input();
  assert.equal(home.searchResults.length, 0); assert.equal(home.searchTimer, undefined);
  const count = f.leaves.length;
  await home.page.children.find(child => child.tag === 'form').events.submit({ preventDefault() {} }); assert.equal(f.leaves.length, count);
  home.search.value = '层次'; home.search.events.compositionend();
  home.closeSuggestions(); await home.refreshSuggestions(); assert.equal(home.searchResults[0].path, records[0].path);
  home.search.value = ''; home.search.events.input(); assert.equal(home.searchResults.length, 0);
  assert.equal(home.search.getAttribute('aria-expanded'), 'false');
});
test('Home detects the Omnisearch global and discards late API results for an old query', async () => {
  const f = await populated(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  let release;
  setOmnisearch({ search: async query => {
    if (query === 'oldquery') return new Promise(resolve => { release = resolve; });
    return [{ path: records[2].path, score: 100, excerpt: 'API result' }];
  } });
  try {
    home.search.value = 'oldquery'; const old = home.refreshSuggestions();
    while (!release) await Promise.resolve();
    home.search.value = 'alignment'; await home.refreshSuggestions();
    release([{ path: records[0].path, score: 500 }]); await old;
    assert.equal(home.searchResults[0].path, records[2].path);
    assert.ok(home.suggestions.children[0].textContent.includes('Omnisearch'));
    home.searchWrap.events.focusout({ relatedTarget: null });
    assert.equal(home.search.getAttribute('aria-expanded'), 'false');
    home.onClose();
  } finally { setOmnisearch(null); }
});

(async () => { for (const { name, fn } of tests) { await fn(); console.log('  ✓ ' + name); } console.log(`All ${tests.length} search workflows passed.`); })()
  .catch(error => { console.error(error); process.exitCode = 1; });
