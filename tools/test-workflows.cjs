const assert = require('node:assert/strict');
const fs = require('node:fs/promises'); const os = require('node:os'); const path = require('node:path');
const { fixture, click, clickMenu, openedModals, getClipboardText } = require('./test-host.cjs');
const model = require('../src/main.js');
const { createLibraryService } = require('../src/library-service.js');
const createService = (f) => createLibraryService({ app: f.app, plugin: f.plugin, model });
const directionIndex = 'papers/test/【索引】test.md';
const source = 'papers/test/【2026】a/【2026】a.md';
const target = 'papers/test/【2026】b/【2026】b.md';
const nodes = [{ path: source, basename: '【2026】a' }, { path: target, basename: '【2026】b' }];
const pdf = { name: 'paper.pdf', arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45, 49]).buffer };
const payload = { file: pdf, dirName: 'test', year: '2026', slug: 'imported', title: 'Imported paper', tags: ['test'], authors: ['Author'], summary: 'Meaningful summary', abstract: '' };
const importedPath = 'papers/test/【2026】imported/【2026】imported.md';
async function ready() {
  const f = fixture();
  await f.app.vault.create('【索引】研究总览.md', '---\ntitle: 研究总览\n---\n');
  return f;
}
async function relationFixture() {
  const f = await ready();
  f.contents.set(source, model.patchRelation(f.contents.get(source), { add: { field: 'extends', target: nodes[1].basename } }));
  return f;
}
const has = (f, path, base) => model.readRelation(f.contents.get(path), 'extends').includes(base);
const tests = [];
const test = (name, run) => tests.push({ name, run });

test('Relation flip commits both endpoints and preserves unrelated notes', async () => {
  const f = await relationFixture(); const service = createService(f);
  await service.reverseRelation(...nodes, 'extends');
  assert.equal(has(f, source, nodes[1].basename), false);
  assert.equal(has(f, target, nodes[0].basename), true);
  assert.ok(f.contents.get(source).includes('不可覆盖的方法a'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Failure of the second relation write restores the original', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => {
    if (file.path === source && once) { once = false; throw new Error('disk full'); }
    return process(file, fn);
  };
  const service = createService(f);
  await assert.rejects(service.reverseRelation(...nodes, 'extends'), /原关系已恢复/);
  assert.equal(has(f, source, nodes[1].basename), true);
  assert.equal(has(f, target, nodes[0].basename), false);
  assert.deepEqual(await service.pendingOperations(), []);
});
test('A write that mutates then throws is also compensated', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => {
    const result = await process(file, fn);
    if (++count === 2) throw new Error('write completed but callback failed');
    return result;
  };
  await assert.rejects(createService(f).reverseRelation(...nodes, 'extends'), /原关系已恢复/);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
});
test('Compensation failure leaves a surviving relation and can be recovered after restart', async () => {
  const f = await relationFixture(); const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => {
    if ([2, 4].includes(++count)) throw new Error('injected failure');
    return process(file, fn);
  };
  const service = createService(f);
  await assert.rejects(service.reverseRelation(...nodes, 'extends'), /恢复未完成操作/);
  assert.ok(has(f, source, nodes[1].basename) || has(f, target, nodes[0].basename));
  assert.equal((await service.pendingOperations()).length, 1);
  // Other edits made between the failure and recovery must survive.
  f.contents.set(source, f.contents.get(source) + '\n人工新增批注\n');
  f.app.vault.process = process;
  const restarted = createService(f);
  assert.equal((await restarted.recoverRelations())[0].ok, true);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
  assert.ok(f.contents.get(source).includes('人工新增批注'));
  assert.deepEqual(await restarted.pendingOperations(), []);
});
test('A pre-existing reverse edge is not removed by compensation', async () => {
  const f = await relationFixture();
  f.contents.set(target, model.patchRelation(f.contents.get(target), { add: { field: 'extends', target: nodes[0].basename } }));
  const process = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => { if (file.path === source && once) { once = false; throw Error('fail'); } return process(file, fn); };
  await assert.rejects(createService(f).reverseRelation(...nodes, 'extends'));
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(has(f, target, nodes[0].basename));
});
test('Interrupted operation-record write recovers from the last good backup', async () => {
  const f = await relationFixture(); const service = createService(f);
  const process = f.app.vault.process; let count = 0;
  f.app.vault.process = async (file, fn) => { if ([2, 4].includes(++count)) throw Error('stop'); return process(file, fn); };
  await assert.rejects(service.reverseRelation(...nodes, 'extends'));
  const journal = '.obsidian/plugins/pinakes-explorer/operations.json';
  await f.app.vault.adapter.write(journal + '.bak', await f.app.vault.adapter.read(journal));
  await f.app.vault.adapter.write(journal, '{interrupted');
  f.app.vault.process = process;
  assert.equal((await createService(f).recoverRelations())[0].ok, true);
  assert.ok(has(f, source, nodes[1].basename)); assert.ok(!has(f, target, nodes[0].basename));
});
test('PDF source-read failure creates no paper directory', async () => {
  const f = await ready(); const service = createService(f);
  await assert.rejects(service.importPaper({ ...payload, file: { arrayBuffer: async () => { throw Error('cannot read'); } } }));
  assert.equal(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported'), undefined);
  assert.deepEqual(await service.pendingOperations(), []);
});
test('PDF copy failure is retryable with exactly one PDF and note', async () => {
  const f = await ready(); const original = f.app.vault.createBinary; let once = true;
  f.app.vault.createBinary = async (...args) => { if (once) { once = false; throw Error('copy failed'); } return original(...args); };
  await assert.rejects(createService(f).importPaper(payload), /重试导入/);
  assert.ok(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported'));
  const service = createService(f); const result = await service.importPaper(payload);
  assert.equal(result.notePath, importedPath);
  assert.equal(f.app.vault.getAbstractFileByPath(result.folderPath).children.length, 2);
  assert.ok(f.contents.get('papers/test/【索引】test.md').includes('Imported paper'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Note creation failure resumes with an already copied PDF', async () => {
  const f = await ready(); const original = f.app.vault.create; let once = true;
  f.app.vault.create = async (path, text) => { if (path === importedPath && once) { once = false; throw Error('note failed'); } return original(path, text); };
  const service = createService(f);
  await assert.rejects(service.importPaper(payload));
  await service.importPaper(payload);
  assert.equal(f.app.vault.getAbstractFileByPath('papers/test/【2026】imported').children.length, 2);
});
test('Index write failure can be completed from persisted recovery records', async () => {
  const f = await ready(); const original = f.app.vault.process; let once = true;
  f.app.vault.process = async (file, fn) => { if (file.path.endsWith('【索引】test.md') && once) { once = false; throw Error('index failed'); } return original(file, fn); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  const operation = (await service.pendingOperations())[0]; assert.ok(f.contents.has(importedPath));
  await createService(f).finishImport(operation.id);
  assert.ok(f.contents.get('papers/test/【索引】test.md').includes('Imported paper'));
  assert.deepEqual(await service.pendingOperations(), []);
});
test('Retry never overwrites manually changed imported notes', async () => {
  const f = await ready(); const original = f.app.vault.process;
  f.app.vault.process = async () => { throw Error('index blocked'); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  f.contents.set(importedPath, f.contents.get(importedPath) + '\n人工内容\n');
  f.app.vault.process = original;
  await assert.rejects(service.importPaper(payload), /已被修改/);
  await assert.rejects(service.cancelImport((await service.pendingOperations())[0].id), /已被修改/);
  assert.ok(f.contents.get(importedPath).includes('人工内容'));
});
test('Undo only trashes unchanged files created by this import', async () => {
  const f = await ready(); f.app.vault.createBinary = async () => { throw Error('copy failed'); };
  const service = createService(f); await assert.rejects(service.importPaper(payload));
  const op = (await service.pendingOperations())[0];
  await service.cancelImport(op.id);
  assert.equal(f.app.vault.getAbstractFileByPath(op.folderPath), undefined);
  assert.ok(f.contents.has(source)); assert.ok(f.contents.has(target));
});
test('First-paper import records its classification before writing, and recovery completes unfinished indexes', async () => {
  const f = fixture(true);
  const service = createService(f);
  const category = { domain: 'Methods', direction: 'Retrieval' };
  const create = f.app.vault.create;
  f.app.vault.create = async (path, text) => {
    if (path.endsWith('【索引】Methods-Retrieval.md')) throw new Error('index unavailable');
    return create(path, text);
  };
  await assert.rejects(service.importPaper({ ...payload, newDirection: category }), /导入未完成/);
  const [pending] = await service.pendingOperations();
  assert.equal(pending.classification.dirName, 'Methods-Retrieval');
  assert.ok(f.contents.has(pending.notePath));
  f.app.vault.create = create;
  await createService(f).finishImport(pending.id);
  const snapshot = await service.snapshot();
  assert.equal(snapshot.index.nodes.get(pending.notePath).parent, pending.classification.directionPath);
  assert.deepEqual(await service.pendingOperations(), []);
});

test('A 500-paper refresh rereads changed Markdown and graph perspectives preserve authored edges', async () => {
  const { graphPerspective, timelineLayout } = require('../src/graph-views.js');
  const f = await ready();
  const service = createService(f);
  const paths = [];
  for (let i = 0; i < 500; i++) {
    const year = 2020 + (i % 6);
    const base = `【${year}】sample-${i}`;
    const notePath = `papers/test/${base}/${base}.md`;
    await f.app.vault.create(notePath, `---\ntitle: Paper ${i}\nyear: ${year}\n---\n`);
    paths.push(notePath);
  }
  f.contents.set(paths[0], model.patchRelation(f.contents.get(paths[0]), {
    add: { field: 'extends', target: '【2021】sample-1' },
  }));
  for (const file of f.app.vault.getMarkdownFiles()) file.stat = { mtime: 1, ctime: 1, size: f.contents.get(file.path).length };
  let reads = 0;
  const read = f.app.vault.cachedRead;
  f.app.vault.cachedRead = async file => { reads++; return read(file); };
  await service.snapshot({ reuseRecords: true });
  assert.ok(reads >= 500);
  const changed = f.app.vault.getAbstractFileByPath(paths[13]);
  f.contents.set(changed.path, f.contents.get(changed.path).replace('Paper 13', 'New title'));
  service.invalidateRecord(changed);
  reads = 0;
  const state = await service.snapshot({ reuseRecords: true });
  assert.equal(reads, 1);
  assert.equal(state.index.nodes.get(changed.path).title, 'New title');
  const graph = model.computeSubGraph(state.index, directionIndex);
  const structure = graphPerspective(state.index, graph, 'structure', ['extends']);
  assert.equal(structure, graph);
  assert.ok(structure.nodes.some(node => node.path === changed.path));
  assert.ok(structure.edges.some(edge => edge.type === 'extends' && edge.src === paths[0] && edge.dst === paths[1]));
  assert.ok(structure.edges.some(edge => edge.type === 'hier'));
  const view = graphPerspective(state.index, graph, 'relations', ['extends']);
  assert.deepEqual(view.edges.map(edge => edge.type), ['extends']);
  assert.equal(view.omitted, view.paperCount - view.nodes.length);
  const timeline = graphPerspective(state.index, graph, 'timeline', ['extends']);
  assert.equal(timeline.nodes.length, 26);
  assert.ok(timeline.omitted > 0);
  assert.equal(timeline.years.reduce((sum, group) => sum + group.count, 0), 502);
  const items = timeline.nodes.map(node => ({ id: node.path, node }));
  assert.deepEqual(timelineLayout(items).map(item => item.year), ['2020', '2021', '2022', '2023', '2024', '2025', '2026']);
  const expanded = graphPerspective(state.index, graph, 'timeline', ['extends'], 220, '2020');
  assert.equal(expanded.nodes.filter(node => node.year === '2020').length, 36);
  assert.deepEqual(expanded.years, timeline.years);
  const empty = graphPerspective(state.index, { ...graph, edges: [] }, 'relations', ['extends']);
  assert.equal(empty.noRelations, true);
  assert.equal(empty.nodes.length, 0);
});

test('A newly created empty direction is a valid drop target and subtree', async () => {
  const f = await ready(); await f.plugin.onload();
  await f.app.vault.createFolder('papers/empty');
  await f.app.vault.create('papers/empty/【索引】empty.md', '---\nkind: direction\ntitle: Empty\n---\n## 论文\n');
  const service = createService(f); const state = await service.snapshot();
  const view = f.plugin.views.get('pinakes-explorer-view')({ app: f.app });
  view.index = state.index; view.schema = state.schema; view.dragPath = source;
  const node = state.index.nodes.get('papers/empty/【索引】empty.md');
  assert.equal(node.children.length, 0);
  assert.equal(view.canMoveTo(node), true);
  assert.equal(view.canMoveTo(state.index.root), false);
  assert.equal(model.computeSubGraph(state.index, node.path).mode, 'subtree');
  const sourcePdf = source.replace(/\.md$/, '.pdf');
  await f.app.vault.createBinary(sourcePdf, await pdf.arrayBuffer());
  let undo;
  f.plugin.offerUndo = (_message, callback) => { undo = callback; };
  await view.moveGraphPaper(source, node.path);
  const movedPath = 'papers/empty/【2026】a/【2026】a.md';
  assert.ok(f.contents.has(movedPath)); assert.equal(f.contents.has(source), false);
  assert.ok(f.contents.has(movedPath.replace(/\.md$/, '.pdf'))); assert.equal(f.contents.has(sourcePdf), false);
  assert.ok(f.contents.get(movedPath).includes('[[【索引】empty]]'));
  assert.ok(f.contents.get(node.path).includes('【2026】a'));
  assert.equal(typeof undo, 'function');
  await undo();
  assert.ok(f.contents.has(source));
  assert.ok(f.contents.has(sourcePdf));
  assert.equal(f.contents.has(movedPath), false);

});
test('Standalone empty-vault Home opens all four native content pages and can create research notes', async () => {
  const f = fixture(true); await f.plugin.onload(); const home = await f.plugin.activateHome();
  for (const [label, mode] of [['阅读队列', 'queue'], ['论文库', 'papers'], ['专题研究', 'topic'], ['研究想法', 'idea']]) {
    await click(home, label); const view = f.app.workspace.activeLeaf.view;
    assert.equal(view.mode, mode); assert.equal(view.entries.length, 0);
    assert.ok(view.list.children.length > 0);
  }
  const service = createService(f);
  await service.ensurePaperStructure();
  await service.importPaper({ ...payload, file: null, dirName: '_unfiled' });
  await click(home, '阅读队列');
  const queue = f.app.workspace.activeLeaf.view; assert.equal(queue.entries.length, 1);
  await click(queue, 'Imported paper'); const reader = f.plugin.browseModal; await reader.opened;
  assert.ok(reader.file.path.includes('imported')); await click(reader, '已读'); await reader.close();
  assert.equal(queue.list.children[0].tag, 'div', 'Read papers leave the active reading queue');
  await click(home, '专题研究'); const topic = f.app.workspace.activeLeaf.view;
  const enter = { key: 'Enter', preventDefault() {}, stopPropagation() {} };
  await click(topic, '新建专题');
  topic.researchCreate.querySelector('input').value = '研究问题';
  await topic.researchCreate.querySelector('input').events.keydown(enter);
  assert.ok(topic.filters.scope.includes('【Deep Research】'));
  assert.equal(topic.visibleEntries[0].title, '研究问题');
  await topic.refresh();
  const question = topic.list.querySelectorAll('textarea')[0];
  question.value = '能否保留长序列中的关键行为？';
  question.events.input();
  await topic.refresh();
  assert.equal(topic.list.querySelectorAll('textarea')[0].value, '能否保留长序列中的关键行为？');
  await click({ contentEl: topic.list }, '保存');
  assert.match(f.contents.get(topic.filters.scope), /## 研究问题\n\n能否保留长序列中的关键行为？/);
  assert.equal(topic.scopeHeader.visible, false);

  const idea = await f.plugin.activateLibrary('idea');
  await click(idea, '记录想法');
  idea.researchCreate.querySelector('input').value = '新的方案';
  await idea.researchCreate.querySelector('input').events.keydown(enter);
  assert.ok(idea.filters.scope.includes('【idea】'));
  assert.equal(model.parseFrontmatter(f.contents.get(idea.filters.scope)).stage, '待探索');
  assert.equal(idea.add.visible, false);
  assert.equal(idea.visibleEntries[0].title, '新的方案');
  const parent = idea.filters.scope;
  await clickMenu({ contentEl: idea.list }, '想法操作', '新建子文档');
  const field = idea.list.querySelector('.pnx-name-inline');
  field.value = '子文档';
  await field.events.keydown(enter);
  assert.equal(idea.research.directChildren(parent)[0].path, idea.filters.scope);
  assert.equal(f.leaves.filter(l => l.type === 'pinakes-explorer-view').length, 0);
});
test('Empty home opens a fresh AI conversation only on submit and restores search for a real direction', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  assert.equal(home.searchForm.visible, false);
  const chat = await f.plugin.revealAiChat();
  const previous = chat.session;
  previous.draft = chat.input.value = '未发出的草稿';
  previous.attachments.push({ path: source });
  previous.fullAccess = true;
  chat.pinned = true;
  const sent = [];
  chat.submit = async () => { sent.push(chat.input.value); };
  const input = home.firstQuestion;
  const submit = () => input.parentElement.events.submit({ preventDefault() {} });
  await submit();
  assert.deepEqual(sent, []);
  input.value = '如何入门数据分析？';
  await home.refresh();
  assert.equal(home.firstQuestion, input);
  await submit();
  assert.deepEqual(sent, ['如何入门数据分析？']);
  assert.equal(input.value, '');
  assert.notEqual(chat.session, previous);
  assert.equal(previous.draft, '未发出的草稿');
  assert.equal(chat.pinned, false);
  assert.deepEqual(chat.session.attachments, []);
  assert.ok(!chat.session.fullAccess);
  await createService(f).createPaperClassification({ domain: '数据分析', direction: '召回' });
  await home.refresh();
  assert.equal(home.searchForm.visible, true);
  home.onClose();
});

test('Home shows all domains and preserves independent expansion across refresh', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const service = createService(f);
  for (let i = 0; i < 7; i++) {
    const count = i < 2 ? 6 : 4;
    for (let j = 0; j < count; j++) {
      await service.createPaperClassification({ domain: '组' + i, direction: '方向' + j });
    }
  }
  const home = await f.plugin.activateHome();
  const extras = () => home.directionEl.querySelectorAll('div').filter(el => el.classes.has('pnx-home-extra'));
  assert.equal(home.directionEl.querySelectorAll('article').length, 7);
  assert.deepEqual(extras().map(el => el.inert), [true, true]);
  await click(home, '展开其余 2 个');
  await home.refresh();
  assert.deepEqual(extras().map(el => el.inert), [false, true]);
  await click(home, '收起');
  assert.ok(extras().every(el => el.inert));
  home.onClose();
});

test('Home category cards can move in either direction and keep their saved order across refresh', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const service = createService(f);
  for (const domain of ['Alpha', 'Beta', 'Gamma']) await service.createPaperClassification({ domain, direction: 'Methods' });
  const home = await f.plugin.activateHome();
  const cards = () => home.directionEl.querySelectorAll('article');
  const ids = () => cards().map(card => card.getAttribute('data-domain-id'));
  const original = ids();
  let persisted;
  f.plugin.saveData = async settings => { persisted = [...settings.homeDomainOrder]; };
  const drop = async (from, to) => {
    const nodes = cards();
    const grid = home.directionEl.querySelectorAll('div').find(el => el.classes.has('pnx-home-direction-grid'));
    const pointer = { button: 0, isPrimary: true, pointerId: 1, pointerType: 'mouse',
      target: { closest: () => null, setPointerCapture() {} }, clientX: 120, clientY: 150, preventDefault() {} };
    grid.ownerDocument.elementFromPoint = () => ({ closest: () => nodes[to] });
    nodes[from].events.pointerdown(pointer);
    grid.events.pointermove({ ...pointer, clientY: 250 });
    assert.equal(nodes[to].classes.has('is-drop-target'), true);
    await grid.events.pointerup({ ...pointer, clientY: 250 });
    assert.ok(nodes.every(node => !node.classes.has('is-drop-target') && !node.classes.has('is-dragging')));
  };
  await drop(0, 2);
  assert.deepEqual(ids(), [original[1], original[2], original[0]]);
  await drop(2, 1);
  assert.deepEqual(persisted, [original[1], original[0], original[2]]);
  await home.refresh();
  assert.deepEqual(ids(), persisted);
  await cards()[0].querySelectorAll('button')[0].events.keydown({ altKey: true, key: 'ArrowDown', preventDefault() {} });
  assert.deepEqual(persisted, original);
  home.onClose();
});

test('Canceling any creation form leaves an empty vault untouched', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  for (const label of ['新建论文', '新建专题', '新建想法']) {
    if (label === '新建论文') await click(home, label);
    else await clickMenu(home, '新建', label);
    const modal = openedModals.at(-1);
    assert.equal(f.contents.size, 0);
    modal.close();
    assert.equal(f.contents.size, 0);
    assert.equal(f.app.vault.getAbstractFileByPath('papers'), undefined);
  }
});

test('Vault events coalesce external additions and refresh the open home and library', async () => {
  const f = fixture();
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  const library = await f.plugin.activateLibrary('papers');
  const refresh = home.refresh.bind(home);
  let updates = 0;
  let resolve;
  const refreshed = new Promise(done => { resolve = done; });
  home.refresh = async state => { ++updates; await refresh(state); resolve(); };
  library.search.value = 'external';
  await library.search.events.input();
  for (const suffix of ['one', 'two']) {
    const folder = `papers/test/【2026】external-${suffix}`;
    const note = await f.app.vault.create(`${folder}/【2026】external-${suffix}.md`, `---\ntitle: External ${suffix}\nyear: 2026\n---\n`);
    await f.events.get('vault:create')(note);
  }
  let timeout;
  try {
    await Promise.race([refreshed, new Promise((_, reject) => { timeout = setTimeout(() => reject(Error('Home refresh timed out')), 2000); })]);
  } finally { clearTimeout(timeout); }
  assert.equal(updates, 1);
  assert.match(home.stats.textContent, /4 篇论文/);
  assert.equal(library.search.value, 'external');
});

test('Home opens both research forms directly and opens each created note', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  for (const [label, kind] of [['新建专题', 'topic'], ['新建想法', 'idea']]) {
    await clickMenu(home, '新建', label);
    const modal = openedModals.at(-1);
    assert.equal(f.app.workspace.activeLeaf.view, home);
    modal.contentEl.querySelectorAll('input')[0].value = kind;
    await click(modal, '创建');
    assert.equal(model.parseFrontmatter(f.contents.get(f.app.openedFile.path)).kind, kind);
    await f.plugin.activateHome();
  }
});

test('Import dialog retains its form on async failure and closes only after a successful result', async () => {
  const f = await ready(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  await click(home, '新建论文'); const modal = openedModals.at(-1);
  const form = modal.contentEl.querySelector('.pnx-add-form');
  assert.equal(form.visible, false);
  await click(modal, '添加论文');
  assert.equal(form.visible, true);
  assert.match(textOf(modal.contentEl), /请填写论文标题/);
  const inputs = modal.contentEl.querySelectorAll('input');
  inputs.find(i => i.getAttribute('aria-label') === '年份').value = '2026';
  inputs.find(i => i.getAttribute('aria-label') === '文件名').value = 'dialog';
  inputs.find(i => i.getAttribute('aria-label') === '论文标题').value = 'Dialog paper';
  await click(modal, 'Test');
  let resolve; let calls = 0;
  modal.onSubmit = async () => { calls++; return new Promise(r => { resolve = r; }); };
  const save = click(modal, '添加论文');
  await Promise.resolve(); assert.equal(modal.nativeClosed, undefined); assert.equal(calls, 1);
  modal.close(); assert.equal(modal.nativeClosed, undefined, 'Close during writing must not discard form');
  resolve(null); await save;
  assert.equal(modal.nativeClosed, undefined); assert.ok(modal.contentEl.querySelectorAll('input').length > 0);
  assert.equal(inputs.find(i => i.getAttribute('aria-label') === '论文标题').value, 'Dialog paper');
  modal.onSubmit = async (input) => createService(f).importPaper(input);
  await click(modal, '重试导入');
  assert.equal(modal.nativeClosed, true);
  assert.ok([...f.contents.keys()].some(path => path.endsWith('【2026】dialog.md')));
});
test('Index display names stay consistent while legacy direction keys still resolve', async () => {
  const { entityLabel } = require('../src/components/entity-labels.js');
  assert.equal(entityLabel({ kind: 'root', title: '【索引】研究总览' }), '研究总览');
  assert.equal(entityLabel({ kind: 'domain', title: '【索引】Earth' }), 'Earth');
  assert.equal(entityLabel({ kind: 'idea_library', title: '【索引】Ideas' }), '研究想法');
  assert.equal(entityLabel({ kind: 'direction', title: '3-Point Methods', basename: '【索引】custom-methods' }), '3-Point Methods');
  assert.equal(entityLabel({ kind: 'paper', title: '【2026】Experiment 01' }), '【2026】Experiment 01');

  const f = fixture(true);
  await f.plugin.onload();
  const service = createService(f);
  const direction = await service.createPaperClassification({ domain: 'Earth', direction: '02-观测方法' });
  f.contents.set(direction.path, f.contents.get(direction.path).replace('"02-观测方法"', '"【索引】02-观测方法"'));
  const paper = await service.importPaper({ ...payload, file: null, dirName: direction.dirName });
  const home = await f.plugin.activateHome();
  await click(home, '观测方法');
  const library = f.app.workspace.activeLeaf.view;
  assert.equal(library.scopeHeading.textContent, 'Earth / 观测方法');
  assert.equal(library.visibleEntries[0].path, paper.notePath);
  home.search.value = 'Earth-02';
  await home.refreshSuggestions();
  assert.equal(home.searchResults[0].path, direction.path);
  assert.equal(home.searchResults[0].title, 'Earth / 观测方法');
  await click(library, 'Imported paper');
  await f.plugin.browseModal.opened;
  assert.equal(f.plugin.browseModal.breadcrumb.textContent, 'Earth / 观测方法');
  assert.equal(model.parseFrontmatter(f.contents.get(paper.notePath)).direction, '[[【索引】Earth-02-观测方法]]');
  await f.plugin.browseModal.close();
  home.onClose();
});

test('Topic and idea list actions preserve attachments, verify backups and guard concurrent edits', async () => {
  for (const [kind, trigger] of [['idea', '想法操作'], ['topic', '专题操作']]) {
    const f = fixture(true);
    await f.plugin.onload();
    const path = await createService(f).createResearchNote(kind, '原题');
    const attachment = path.replace(/[^/]+$/, '图.png');
    await f.app.vault.createBinary(attachment, await pdf.arrayBuffer());
    const view = await f.plugin.activateLibrary(kind);
    const open = async label => {
      await clickMenu(view, trigger, label);
      const modal = openedModals.at(-1);
      await modal.opened;
      return modal;
    };
    const edit = await open('编辑');
    edit.contentEl.querySelectorAll('input')[0].value = "Lab's idea";
    const body = '## 记录\n[[原始材料]]\n\n背景\n\n问题\n\n详细实验结果';
    edit.contentEl.querySelectorAll('textarea')[0].value = body;
    if (kind === 'idea') edit.contentEl.querySelectorAll('select')[0].value = '在做';
    await click(edit, '保存');
    assert.equal(view.entries[0].title, "Lab's idea");
    assert.ok(f.contents.get(path).endsWith(body));
    if (kind === 'idea') assert.equal(view.entries[0].fm.stage, '在做');
    await click({ contentEl: view.list }, "Lab's idea");
    await clickMenu({ contentEl: view.list }, trigger, '批注');
    const card = openedModals.at(-1);
    await card.opened;
    const status = kind === 'idea' ? '已成稿' : '调研中';
    const stageControl = card.contentEl.querySelectorAll('select')[0];
    const notesEditor = card.contentEl.querySelectorAll('textarea')[0];
    const renders = () => card.contentEl.querySelectorAll('div').filter(el => el.rendered);
    assert.ok(renders().some(el => el.rendered.includes('[[原始材料]]') && el.sourcePath === path));
    assert.ok(renders().every(el => !el.rendered.includes('详细实验结果')));
    assert.equal(notesEditor.visible, false);
    await click(card, '编辑批注');
    assert.equal(notesEditor.visible, true);
    stageControl.value = status;
    notesEditor.value = '下次核对';
    notesEditor.events.input();
    await click(card, '保存');
    assert.ok(renders().some(el => el.rendered.trim() === '下次核对'));
    assert.equal(notesEditor.visible, false);
    await click(card, '打开原文');
    const annotated = f.contents.get(path);
    assert.ok(annotated.includes('[[原始材料]]') && annotated.includes('## 我的批注') && annotated.includes(status));
    await click({ contentEl: view.tree }, kind === 'idea' ? '全部想法' : '全部专题');
    await clickMenu(view, trigger, '归档');
    assert.equal(view.entries[0].fm.archived, true);
    assert.equal(view.list.querySelectorAll('details')[0].open, false);
    await clickMenu(view, trigger, '取消归档');
    assert.equal(f.contents.get(path), annotated);
    const stale = await open('编辑');
    stale.contentEl.querySelectorAll('textarea')[0].value = '旧稿';
    f.contents.set(path, f.contents.get(path) + '外部修改');
    await click(stale, '保存');
    assert.ok(f.contents.get(path).endsWith('外部修改'));
    await click(stale, '关闭');
    await view.refresh();
    await click(await open('删除'), '关闭');
    const saved = f.contents.get(path);
    const remove = await open('删除');
    const adapter = f.app.vault.adapter;
    const write = adapter.write;
    adapter.write = async () => { throw Error('disk full'); };
    await click(remove, '移到回收站');
    assert.equal(f.contents.get(path), saved);
    let backup;
    adapter.write = async (key, data) => { backup = key; await write(key, data); };
    await click(remove, '移到回收站');
    assert.equal(await adapter.read(backup), saved);
    assert.ok(f.contents.has(attachment));
    assert.ok(!f.contents.has(path));
    assert.equal(view.entries.length, 0);
  }
});

test('Legacy archive folders support restoring a note in place', async () => {
  const f = fixture(true);
  const path = 'ideas/project/archive/【idea】旧稿.md';
  await f.app.vault.create(path, '旧稿正文');
  await f.plugin.onload();
  const view = await f.plugin.activateLibrary('idea');
  assert.equal(view.entries[0].fm.archived, true);
  await clickMenu(view, '想法操作', '取消归档');
  assert.equal(view.entries[0].fm.archived, false);
  assert.ok(f.contents.get(path).endsWith('旧稿正文'));
});

test('Research lists display legacy notes and package names without their storage markers', async () => {
  const f = fixture(true);
  const topicPath = 'deep-research/tokenization/【Deep Research】语义编码.md';
  const packagePath = 'ideas/anchor/【索引】SamplePlan 方案包.md';
  const ideaPath = 'ideas/anchor/【idea】离线验证.md';
  const ideaText = '---\ntitle: "【idea】离线验证【第一轮】"\nstage: 在做\n---\n\n研究记录\n';
  await f.app.vault.create('【索引】研究总览.md', '# 研究总览');
  await f.app.vault.create('deep-research/【索引】深度调研专题总览.md', '# 概览');
  await f.app.vault.create(topicPath, '---\ntitle: "【Deep Research】语义编码：码本设计"\n---\n');
  await f.app.vault.create('ideas/【索引】Ideas.md', '# 索引');
  await f.app.vault.create(packagePath, '---\ntitle: "【索引】SamplePlan 方案包"\n---\n');
  await f.app.vault.create(ideaPath, ideaText);
  await f.plugin.onload();
  const view = await f.plugin.activateLibrary('topic');
  assert.equal(view.visibleEntries[0].title, '语义编码：码本设计');
  assert.equal(view.visibleEntries[0].direction, '');
  assert.equal(view.filterControl.visible, true);
  assert.ok(view.filterControl.contains(view.selects.sort));
  await click({ contentEl: view.list }, '语义编码：码本设计');
  await clickMenu({ contentEl: view.list }, '专题操作', '打开原文');
  assert.equal(f.app.openedFile.path, topicPath);
  await f.plugin.activateLibrary('idea', { q: 'SamplePlan' });
  const matchedIdea = view.visibleEntries.find(e => e.title === '离线验证【第一轮】');
  assert.ok(matchedIdea);
  assert.equal(matchedIdea.direction, 'SamplePlan');
  await click({ contentEl: view.list }, '离线验证【第一轮】');
  await clickMenu({ contentEl: view.list }, '想法操作', '打开原文');
  assert.equal(f.app.openedFile.path, ideaPath);
  assert.equal(f.contents.get(ideaPath), ideaText);
});

test('Classification editor saves display names independently of folder names and links', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const service = createService(f);
  const direction = await service.createPaperClassification({ domain: 'My research', direction: '02-Methods' });
  const domainPath = 'papers/【索引】My-research.md';
  const beforeDomain = f.contents.get(domainPath);
  const beforeDirection = f.contents.get(direction.path);
  const home = await f.plugin.activateHome();
  await click(home, '管理分类');
  const library = f.app.workspace.activeLeaf.view;
  assert.equal(library.navOpen, true);
  assert.ok(library.addClassification);
  await click(library, 'My research');
  const editDomain = f.plugin.openClassificationEdit(domainPath, 'domain');
  await editDomain.opened;
  const domainName = editDomain.contentEl.querySelectorAll('input')[0];
  assert.equal(domainName.value, 'My research');
  domainName.value = "My Lab's R&D";
  f.fail();
  await click(editDomain, '保存');
  assert.equal(editDomain.nativeClosed, undefined);
  assert.equal(domainName.value, "My Lab's R&D");
  assert.equal(f.contents.get(domainPath), beforeDomain);
  await click(editDomain, '保存');
  assert.equal(editDomain.nativeClosed, true);
  assert.equal(f.contents.get(domainPath), beforeDomain.replace('"My research"', "'My Lab''s R&D'"));
  assert.equal(library.scopeHeading.textContent, "My Lab's R&D");

  await click(library, '02-Methods');
  const editDirection = f.plugin.openClassificationEdit(direction.path, 'direction');
  await editDirection.opened;
  const directionName = editDirection.contentEl.querySelectorAll('input')[0];
  assert.equal(directionName.value, '02-Methods');
  directionName.value = '03-实验设计';
  await click(editDirection, '保存');
  assert.equal(f.contents.get(direction.path), beforeDirection.replace('"02-Methods"', "'03-实验设计'"));
  assert.equal(library.filters.scope, direction.path);
  assert.equal(library.scopeHeading.textContent, "My Lab's R&D / 03-实验设计");
  const editIndex = f.plugin.openClassificationEdit(direction.path, 'direction');
  await editIndex.opened;
  await click(editIndex, '打开笔记');
  assert.equal(editIndex.nativeClosed, true);
  home.onClose();
});

test('Direct paper drop moves the selection and undo restores classification without losing note edits', async () => {
  const f = await ready();
  await f.plugin.onload();
  const service = createService(f);
  const destination = await service.createPaperClassification({ domain: 'Methods', direction: 'Models' });
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'sub_directions', `["[[${destination.path.split('/').pop().slice(0, -3)}]]"]`));
  const original = model.parseFrontmatter(f.contents.get(source));
  f.plugin.settings.readingHistory = [{ path: source, title: 'a', position: { top: 120 } }];
  const library = await f.plugin.activateLibrary('papers');
  library.selectedPapers.add(source);
  library.selectedPapers.add(target);
  library.setSelectionMode(true);
  let undo;
  f.plugin.offerUndo = (_message, action) => { undo = action; };
  const row = library.list.querySelectorAll('article').find(item => textOf(item).includes('简介a'));
  row.events.dragstart({ dataTransfer: { setData() {} } });
  const goal = library.tree.querySelectorAll('button').find(item => item.getAttribute('title') === 'Models');
  assert.ok(goal);
  const before = openedModals.length;
  await goal.events.drop({ preventDefault() {}, stopPropagation() {} });
  assert.equal(openedModals.length, before);
  assert.ok(undo);
  assert.equal(f.contents.has(source), false);
  assert.equal(f.contents.has(target), false);
  const moved = f.plugin.settings.readingHistory[0].path;
  assert.notEqual(moved, source);
  f.contents.set(moved, f.contents.get(moved) + '\n移动之后补写的正文\n');
  await undo();
  assert.equal(f.plugin.settings.readingHistory[0].path, source);
  assert.equal(f.plugin.settings.readingHistory[0].position.top, 120);
  assert.equal(model.parseFrontmatter(f.contents.get(source)).sub_directions, original.sub_directions);
  assert.match(f.contents.get(source), /移动之后补写的正文/);
  assert.ok(f.contents.has(target));
});

test('A directly linked topic can be undone while preserving existing references', async () => {
  const f = await ready(); await f.plugin.onload();
  const service = createService(f);
  const path = await service.createResearchNote('topic', 'Review', { paperPaths: [source] });
  const original = f.contents.get(path);
  const result = await service.addTopicPapers(path, [source, target]);
  assert.equal(result.added, 1);
  assert.match(f.contents.get(path), /【2026】b/);
  await result.undo();
  assert.equal(f.contents.get(path), original);
});

test('First paper requires a user-defined classification and is indexed under it on save', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  await click(home, '新建论文');
  const modal = openedModals.at(-1);
  const input = label => modal.contentEl.querySelectorAll('input').find(node => node.attributes['aria-label'] === label);
  const pdfInput = modal.contentEl.querySelectorAll('input').find(node => node.attributes.accept);
  pdfInput.files = [{ ...pdf, name: '【2026】first-paper.pdf', size: 6 }];
  await pdfInput.events.change();
  await click(modal, '添加论文');
  assert.ok(![...f.contents.keys()].some(path => path.includes('first-paper')));

  input('新大类别名称').value = '我的研究';
  input('新研究方向名称').value = '方向一';
  await click(modal, '添加论文');
  const domain = 'papers/【索引】我的研究.md';
  const dir = 'papers/我的研究-方向一';
  const direction = dir + '/【索引】我的研究-方向一.md';
  const note = dir + '/【2026】first-paper/【2026】first-paper.md';
  const state = await createService(f).snapshot();
  assert.equal(state.index.nodes.get(domain).parent, 'papers/【索引】papers.md');
  assert.equal(state.index.nodes.get(direction).parent, domain);
  assert.equal(state.index.nodes.get(note).parent, direction);
  assert.equal(model.parseFrontmatter(f.contents.get(note)).direction, '[[【索引】我的研究-方向一]]');
  assert.ok(f.contents.has(note.replace(/\.md$/, '.pdf')));
  assert.equal(modal.nativeClosed, true);
  await f.plugin.browseModal.opened;
  assert.equal(f.plugin.browseModal.file.path, note);
  await f.plugin.browseModal.close();
  assert.match(f.contents.get(direction), /first-paper/);
  assert.ok(![...f.contents.keys()].some(path => /Earth|Ocean|Physics/.test(path)));
});

test('Adding a direction to an existing category preserves its index and retries without duplicate links', async () => {
  const f = fixture(true);
  const service = createService(f);
  const initial = await service.createPaperClassification({ domain: 'Physics', direction: 'Optics' });
  assert.equal(initial.dirName, 'Physics-Optics');
  const domainPath = 'papers/【索引】Physics.md';
  await f.app.vault.process(f.app.vault.getAbstractFileByPath(domainPath), text => text + '\n## 我的备注\n\n保留这段内容。\n');
  await service.createPaperClassification({ domainPath, direction: 'Quantum Mechanics' });
  await service.createPaperClassification({ domainPath, direction: 'Quantum Mechanics' });
  const links = model.sectionNoteLinks(f.contents.get(domainPath), ['## 方向']);
  assert.deepEqual(links, ['【索引】Physics-Optics', '【索引】Physics-Quantum-Mechanics']);
  assert.match(f.contents.get(domainPath), /## 我的备注\n\n保留这段内容。/);
  assert.deepEqual(model.sectionNoteLinks(f.contents.get(initial.libraryPath), ['## 大类别']), ['【索引】Physics']);
});

test('Direction move resumes after one index write fails while preserving note paths and manual content', async () => {
  const f = fixture(true);
  const service = createService(f);
  const first = await service.createPaperClassification({ domain: 'First', direction: 'Origin' });
  const second = await service.createPaperClassification({ domain: 'Second', direction: 'Spare' });
  const oldDomain = 'papers/【索引】First.md';
  const newDomain = 'papers/【索引】Second.md';
  const note = await service.importPaper({ ...payload, file: null, dirName: first.dirName });
  const process = f.app.vault.process;
  f.app.vault.process = async (file, apply) => {
    if (file.path === oldDomain) throw new Error('interrupted move');
    return process(file, apply);
  };
  await assert.rejects(service.moveDirection(first.path, newDomain), /interrupted/);
  f.contents.set(oldDomain, f.contents.get(oldDomain) + '\n## 其他记录\n期间新增的描述\n');
  f.app.vault.process = process;
  const pending = (await service.pendingOperations())[0];
  await service.recoverOperation(pending.id);
  const state = await service.snapshot();
  assert.equal(state.index.nodes.get(first.path).parent, newDomain);
  assert.equal(state.index.nodes.get(note.notePath).parent, first.path);
  assert.match(f.contents.get(oldDomain), /期间新增的描述/);
  assert.ok(state.index.nodes.has(second.path));
  assert.deepEqual(await service.pendingOperations(), []);
});

test('Generated filenames use an ASCII fallback and suffix collisions across directions', async () => {
  const { slugFromTitle } = require('../src/modals/add-paper-modal.js');
  const name = slugFromTitle('中文标题');
  assert.match(name, /^paper-[a-f0-9]{10}$/);
  assert.equal(slugFromTitle('Research — A / B: Café'), 'research-a-b-cafe');
  assert.ok(slugFromTitle('long '.repeat(100)).length <= 80);
  const f = await ready();
  const service = createService(f);
  const second = await service.createPaperClassification({ domain: 'Group', direction: 'Topic' });
  const generated = { ...payload, file: null, slug: name, autoSlug: true, title: '中文标题' };
  const first = await service.importPaper(generated);
  await assert.rejects(service.importPaper({ ...generated, dirName: second.dirName }),
    error => error.duplicates?.[0]?.path === first.notePath);
  const next = await service.importPaper({ ...generated, dirName: second.dirName, confirmedDuplicates: [first.notePath] });
  assert.match(first.notePath, new RegExp(name + '\\.md$'));
  assert.match(next.notePath, new RegExp(name + '-2\\.md$'));
});

test('Duplicate title prompts before creating a requested classification and allows an explicit override', async () => {
  const f = await ready();
  await f.plugin.onload();
  const service = createService(f);
  const original = await service.importPaper({ ...payload, file: null, title: 'A Study of SI', autoSlug: true });
  const before = new Map(f.contents);
  const newDirection = { domain: 'Physics', direction: 'Optics' };
  await assert.rejects(service.importPaper({ ...payload, newDirection, title: 'Ａ STUDY-of SI!', year: '2025' }),
    error => error.duplicates?.[0]?.path === original.notePath);
  assert.deepEqual(f.contents, before);
  const copy = await service.importPaper({ ...payload, file: null, newDirection, title: 'Ａ STUDY-of SI!', year: '2025',
    confirmedDuplicates: [original.notePath] });
  assert.match(copy.notePath, /Physics-Optics/);
  assert.equal(model.parseFrontmatter(f.contents.get(copy.notePath)).importance, undefined);
});

test('Turning off the AI guide excludes existing copies from both the preview and ZIP', async () => {
  const { openZipReader } = require('../src/library-bundle.js');
  const f = await ready();
  const service = createService(f);
  await f.app.vault.create('AGENTS.md', 'local root guide');
  await f.app.vault.create('_pinakes/AI-GUIDE.md', 'local AI guide');
  await f.app.vault.create('papers/AGENTS.md', 'scoped local guide');
  const options = { mode: 'notes', includeAiGuide: false };
  const preview = await service.previewBundleExport(options);
  assert.ok(!preview.files.includes('AGENTS.md') && !preview.files.includes('_pinakes/AI-GUIDE.md'));
  const result = await service.exportBundle({ ...options, expectedPaths: preview.paths, outputPath: null });
  const reader = await openZipReader(result.buffer);
  try {
    assert.equal(reader.get('AGENTS.md'), null);
    assert.equal(reader.get('_pinakes/AI-GUIDE.md'), null);
    assert.equal(reader.get('papers/AGENTS.md'), null);
    assert.ok(reader.get(source));
  } finally { await reader.close(); }
});

test('DOI and arXiv aliases and identical PDFs find the same paper across titles and versions', async () => {
  const f = await ready();
  const service = createService(f);
  const first = await service.importPaper({ ...payload, doi: 'https://doi.org/10.1234/Example?ref=local',
    arxiv: 'https://arxiv.org/pdf/2501.12345v2.pdf', autoSlug: true });
  const fm = model.parseFrontmatter(f.contents.get(first.notePath));
  assert.equal(fm.doi, '10.1234/example');
  assert.equal(fm.arxiv, '2501.12345');
  const check = async (options, reason) => assert.rejects(service.importPaper({
    ...payload, slug: 'unrelated', title: 'A differently titled version', file: null, ...options,
  }), error => error.duplicates?.some(item => item.path === first.notePath && item.reasons.includes(reason)));
  await check({ doi: 'doi:10.1234/EXAMPLE' }, 'DOI 相同');
  await check({ arxiv: 'arXiv:2501.12345v9' }, 'arXiv ID 相同');
  await check({ file: pdf }, 'PDF 内容相同');
  const before = f.contents.get(source);
  await assert.rejects(service.replacePdf(source, pdf),
    error => error.duplicates?.some(item => item.path === first.notePath && item.reasons.includes('PDF 内容相同')));
  assert.equal(f.contents.get(source), before);
  await service.replacePdf(source, pdf, { confirmedDuplicates: [first.notePath] });
  assert.ok(model.parseFrontmatter(f.contents.get(source)).pdf);
});

test('Share exports an explicit selection with generated indexes and strips private material', async () => {
  const { openZipReader } = require('../src/library-bundle.js');
  const f = await relationFixture();
  const service = createService(f);
  const original = model.patchScalarField(f.contents.get(source), 'pdf', "'【2026】a.pdf'") +
    '\n## 论文细节\n\n公开步骤 [[私人项目|私人别名]]\n\n' +
    '### 我的批注\n隐藏方案\n\n### 公开算法\n保留算法\n%%隐藏注释%%';
  f.contents.set(source, original);
  await f.app.vault.createBinary(source.replace(/\.md$/, '.pdf'), await pdf.arrayBuffer());
  await f.app.vault.create('journal/day.md', '私人日记');
  await f.app.vault.create('ideas/【idea】内部计划.md', '内部计划');
  await f.app.vault.create('AGENTS.md', '私人配置');
  const options = { purpose: 'share', mode: 'notes', directionPath: directionIndex, paperPath: source, outputPath: null };
  const preview = await service.previewBundleExport(options);
  assert.equal(preview.paperCount, 1);
  assert.equal(preview.pdfCount, 0);
  assert.ok(preview.files.includes(source) && !preview.files.includes(target));
  const expectedSharePlan = preview.planKey;
  f.contents.set(source, original.replace('公开步骤', '更新公开步骤'));
  await assert.rejects(service.exportBundle({ ...options, expectedSharePlan }), /分享内容已变化/);
  f.contents.set(source, original);
  const zip = await service.exportBundle({ ...options, expectedSharePlan });
  const reader = await openZipReader(zip.buffer);
  try {
    assert.deepEqual(reader.entries.map(item => item.path).sort(), [...preview.files, 'pinakes-manifest.json'].sort());
    const text = await reader.readText(reader.get(source));
    assert.match(text, /综述a|公开步骤/);
    assert.match(text, /保留算法/);
    assert.doesNotMatch(text, /个人记录a|隐藏方案|隐藏注释|私人项目|私人别名|extends:|importance:|reading:/);
    assert.equal(model.parseFrontmatter(text).pdf, '');
    const index = await reader.readText(reader.get(directionIndex));
    assert.ok(index.includes('【2026】a.md') && !index.includes('【2026】b.md'));
    assert.equal(f.contents.get(source), original);
  } finally { await reader.close(); }
  const full = await service.exportBundle({ ...options, mode: 'full' });
  assert.equal(full.pdfCount, 1);
  const dst = await ready();
  dst.contents.set(source, '## 阅读随记\n真实本地批注');
  const local = dst.contents.get(source);
  const importer = createService(dst);
  const inspected = await importer.previewBundleImport(zip.buffer);
  assert.equal(inspected.purpose, 'share');
  await importer.importBundle(zip.buffer, { conflictPolicy: 'backup-and-replace', expectedPreview: inspected.planKey });
  assert.equal(dst.contents.get(source), local);
  const blank = fixture(true);
  await createService(blank).importBundle(full.buffer);
  assert.ok(blank.contents.get(source).includes('公开步骤'));
  assert.ok(blank.contents.has(source.replace(/\.md$/, '.pdf')));
});

test('Share import attaches a new direction to an existing domain and resumes idempotently', async () => {
  const from = await ready();
  const publisher = createService(from);
  const group = { domain: 'Vision', direction: 'Imaging' };
  const imaging = await publisher.createPaperClassification(group);
  const paper = await publisher.importPaper({ ...payload, file: null, dirName: imaging.dirName, title: 'Imaging paper A' });
  const bundle = await publisher.exportBundle({ purpose: 'share', mode: 'notes', outputPath: null, directionPath: imaging.path });
  const dst = await ready();
  const domainPath = 'papers/【索引】Vision.md';
  const receiver = createService(dst);
  const tools = await receiver.createPaperClassification({ domain: 'Vision', direction: 'Tools' });
  let text = dst.contents.get(domainPath) + '\n## 研究问题\n\n本地撰写的方向背景。\n';
  dst.contents.set(domainPath, text);
  const preview = await receiver.previewBundleImport(bundle.buffer);
  assert.deepEqual(preview.hierarchyRepairs, [imaging.path]);
  const process = dst.app.vault.process;
  dst.app.vault.process = async (file, fn) => {
    if (file.path === domainPath) throw new Error('分类写入中断');
    return process(file, fn);
  };
  await assert.rejects(receiver.importBundle(bundle.buffer, { expectedPreview: preview.planKey }), /分类写入中断/);
  assert.ok(dst.contents.get(paper.notePath));
  text += '继续导入之前写下的补充。\n';
  dst.contents.set(domainPath, text);
  dst.app.vault.process = process;
  const restarted = createService(dst);
  await restarted.importBundle(bundle.buffer);
  const state = await restarted.snapshot();
  assert.equal(state.index.nodes.get(imaging.path).parent, domainPath);
  assert.equal(state.index.nodes.get(tools.path).parent, domainPath);
  assert.equal(state.index.nodes.get(domainPath).parent, 'papers/【索引】papers.md');
  assert.equal(state.index.nodes.get(paper.notePath).parent, imaging.path);
  assert.match(dst.contents.get(domainPath), /继续导入之前写下的补充/);
  await restarted.importBundle(bundle.buffer);
  const linked = dst.contents.get(domainPath);
  assert.equal(linked.split('[[【索引】Vision-Imaging]]').length, 2);
  assert.equal(linked.replace('- [[【索引】Vision-Imaging]]\n', ''), text);
  assert.deepEqual(await restarted.pendingOperations(), []);
});

test('The export form switches to sharing, selects one paper, and keeps PDF opt-in', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.openLibraryAttachment();
  const modal = openedModals.at(-1);
  await modal.opened;
  const select = label => modal.contentEl.querySelectorAll('select').find(item => item.getAttribute('aria-label') === label);
  const purpose = select('用途');
  purpose.value = 'share';
  await purpose.events.change();
  await click(modal, 'Test');
  const paper = select('论文');
  assert.ok(paper.children.some(item => item.attributes.value === source));
  paper.value = source;
  await paper.events.change();
  const original = f.plugin.library.exportBundle;
  let exported;
  f.plugin.library.exportBundle = async config => {
    exported = config;
    return original({ ...config, outputPath: null });
  };
  await click(modal, '导出分享包');
  assert.equal(exported.purpose, 'share');
  assert.equal(exported.paperPath, source);
  assert.equal(exported.mode, 'notes');
  assert.equal(exported.includeAiGuide, false);
  assert.ok(exported.expectedSharePlan);
});

test('Creating a research idea first still initializes a usable graph root for later paper import', async () => {
  const f = fixture(true); const service = createService(f);
  await service.createResearchNote('idea', 'First idea');
  const imported = await service.importPaper({ ...payload, file: null, dirName: '_unfiled' });
  const state = await service.snapshot();
  assert.ok(state.index.root);
  assert.ok(state.index.nodes.get(imported.notePath).parent);
  assert.equal(state.index.nodes.get(imported.notePath).statusField, 'reading');
  assert.equal([...state.index.nodes.values()].filter(n => n.kind === 'idea').length, 1);
});
test('Native paper list filters year, state, importance, tags and summary without a template', async () => {
  const f = await ready(); await f.plugin.onload();
  f.contents.set(source, f.contents.get(source).replace('year: 2026', 'year: 2025').replace('importance: 1\n', '').replace('简介a', 'ranking method'));
  const view = await f.plugin.activateLibrary('papers');
  assert.equal(view.entries.length, 2);
  const filter = async (key, value) => { view.selects[key].value = value; await click(view, '应用'); };
  await filter('year', '2025'); assert.equal(view.list.children.length, 1); assert.ok(view.list.children[0].querySelectorAll('button')[0].textContent.includes('a'));
  await filter('year', ''); await filter('importance', 'none'); assert.equal(view.list.children.length, 1);
  await filter('importance', ''); view.search.value = 'ranking'; view.search.events.input(); assert.equal(view.list.children.length, 1);
  view.search.value = ''; view.search.events.input(); await filter('tag', 'missing'); assert.equal(view.list.children[0].tag, 'div');
  await filter('tag', ''); await filter('reading', '已读'); assert.equal(view.list.children[0].tag, 'div');
});
test('Library keeps the full title and lets readers reveal tags or enter paper selection', async () => {
  const f = await ready(); await f.plugin.onload();
  const fullTitle = 'A longer title about discrete representations for generative retrieval and ranking';
  f.contents.set(source, f.contents.get(source).replace("title: 'a'", `title: '${fullTitle}'`).replace('tags: [test]', 'tags: [retrieval, ranking, representation, generation]'));
  const view = await f.plugin.activateLibrary('papers');
  assert.equal(view.result.textContent, '2 篇');
  const row = view.list.children.find(card => card.querySelectorAll('button').some(button => button.textContent === fullTitle));
  assert.ok(row);
  const tags = row.querySelectorAll('button').find(button => button.getAttribute('aria-label') === '展开全部标签');
  await tags.events.click();
  assert.equal(tags.getAttribute('aria-expanded'), 'true');
  await view.selectionToggle.events.click();
  assert.equal(view.selectionToggle.getAttribute('aria-pressed'), 'true');
  await click(view, fullTitle);
  assert.equal(view.selectedPapers.has(source), true);
  assert.equal(f.plugin.browseModal, undefined);
  await view.selectionToggle.events.click();
  assert.equal(view.selectedPapers.size, 0);
  await click(view, fullTitle);
  await f.plugin.browseModal.opened;
  assert.equal(f.plugin.browseModal.title.textContent, fullTitle);
});
test('Home and graph navigation reuse the same page without a split', async () => {
  const f = fixture(true); await f.plugin.onload();
  await f.plugin.activateHome();
  const leaf = f.app.workspace.activeLeaf;
  let leafRequests = 0;
  const getLeaf = f.app.workspace.getLeaf;
  f.app.workspace.getLeaf = (...args) => { leafRequests++; assert.notEqual(args[0], 'split'); return getLeaf(...args); };
  // This test checks routing, not Canvas rendering.
  f.plugin.views.set('pinakes-explorer-view', () => ({ getViewType: () => 'pinakes-explorer-view', onOpen: async () => {} }));
  await f.plugin.activateView();
  assert.equal(f.app.workspace.activeLeaf, leaf);
  assert.equal(leafRequests, 0);
  await f.plugin.activateHome();
  assert.equal(f.app.workspace.activeLeaf, leaf);
  assert.equal(leaf.view.getViewType(), 'pinakes-home-view');
  assert.equal(leafRequests, 0);
});
test('Late PDF parsing cannot overwrite a newer file selection or manual title', async () => {
  const f = await ready(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  await click(home, '新建论文'); const modal = openedModals.at(-1);
  const input = modal.contentEl.querySelectorAll('input').find(i => i.attributes.accept);
  const title = modal.contentEl.querySelectorAll('input').find(i => i.getAttribute('aria-label') === '论文标题');
  let release; const slow = { name: '2026-first.pdf', size: 8, arrayBuffer: () => new Promise(r => { release = r; }) };
  input.files = [slow]; const first = input.events.change();
  input.files = [{ name: '2026-second.pdf', size: 8, arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 /Title (Second Paper)').buffer }];
  await input.events.change(); title.value = '我的标题'; title.events.input();
  release(new TextEncoder().encode('%PDF-1.4 /Title (First Delayed Paper)').buffer); await first;
  assert.equal(title.value, '我的标题'); assert.equal(modal.file.name, '2026-second.pdf');
  const third = { name: '2026-third.pdf', size: 8, arrayBuffer: () => new Promise(r => { release = r; }) };
  input.files = [third]; const pending = input.events.change();
  title.value = '人工输入'; title.events.input();
  release(new TextEncoder().encode('%PDF-1.4 /Title (Should Not Replace Manual Title)').buffer); await pending;
  assert.equal(title.value, '人工输入'); modal.close();
});

test('The single-paper form saves a PDF-detected arXiv ID and keeps manual fields', async () => {
  const f = await ready(); await f.plugin.onload(); const home = await f.plugin.activateHome();
  await click(home, '新建论文'); const modal = openedModals.at(-1);
  await click(modal, 'Test');
  const input = modal.contentEl.querySelectorAll('input').find(field => field.attributes.accept);
  input.files = [{ name: '2025 Metadata test.pdf',
    arrayBuffer: async () => new TextEncoder().encode('%PDF-1.4 /Title (Metadata test paper) arXiv:2504.03751').buffer }];
  await input.events.change();
  const fields = modal.contentEl.querySelectorAll('input');
  const title = fields.find(field => field.getAttribute('aria-label') === '论文标题');
  title.value = '人工确认的测试标题';
  title.events.input();
  assert.equal(fields.find(field => field.getAttribute('aria-label') === '论文链接或标识').value, '2504.03751');
  await click(modal, '添加论文');
  const saved = [...f.contents.values()].find(text => typeof text === 'string' && text.includes('arxiv: "2504.03751"'));
  assert.ok(saved);
  assert.match(saved, /人工确认的测试标题/);
});

test('Attachment preflight counts unique PDFs and broken relations without saving settings or notes', async () => {
  const f = fixture(); const service = createService(f);
  f.app.vault.getName = () => 'Independent research';
  f.app.vault.adapter.getBasePath = () => '/Users/test/Research Vault';
  await f.app.vault.create('【索引】另一座库.md', '---\nkind: root\n---\n');
  await f.app.vault.createBinary(source.replace(/[^/]+$/, 'a.pdf'), await pdf.arrayBuffer());
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'pdf', 'a.pdf'));
  f.contents.set(target, model.patchRelation(f.contents.get(target), { add: { field: 'extends', target: 'Missing reference' } }));
  const before = [...f.contents]; const settings = JSON.stringify(f.plugin.settings);
  f.plugin.saveData = async () => { throw Error('preflight wrote settings'); };
  const report = await service.preflightAttachment();
  assert.equal(report.paperCount, 2); assert.equal(report.pdfCount, 1);
  assert.equal(report.missingPdf[0].path, target); assert.equal(report.dangling.length, 1);
  assert.equal(report.selectedRoot, '【索引】另一座库.md'); assert.equal(report.vaultName, 'Independent research');
  assert.deepEqual([...f.contents], before); assert.equal(JSON.stringify(f.plugin.settings), settings);
  const prompt = service.attachmentIngestPrompt('/Users/test/Pinakes source', report);
  assert.match(prompt, /deep-research\/.*只放基于公开资料[\s\S]*只写入 `ideas\/`/);
  assert.ok(prompt.includes('"/Users/test/Research Vault"')); assert.ok(prompt.includes('"/Users/test/Pinakes source"'));
  assert.throws(() => service.attachmentIngestPrompt('relative', report), /源码仓库绝对路径/);
  f.app.vault.adapter.getBasePath = () => '/Users/test/Other';
  assert.throws(() => service.attachmentIngestPrompt('/Users/test/Pinakes', report), /重新预检/);
});
const servicePrompt = (f) => {
  f.app.vault.adapter.getBasePath = () => '/v';
  return createLibraryService({ app: f.app, plugin: f.plugin, model }).attachmentIngestPrompt('/r', { vaultPath: '/v', agentSupported: true });
};
const textOf = (el) => el.textContent + el.children.map(textOf).join('');
test('Attaching a regular Markdown folder creates nothing; explicit confirmation builds only missing indexes', async () => {
  const plain = fixture(true); await plain.app.vault.create('普通笔记.md', '自己的 Markdown');
  const bare = await createService(plain).preflightAttachment();
  assert.equal(bare.compatible, false); assert.deepEqual(bare.plan, []);
  await assert.rejects(createService(plain).confirmAttachment(), /尚未识别/);
  const f = fixture(true); const service = createService(f);
  await f.app.vault.create(source, '---\ntitle: "Old paper"\n---\n\n## 阅读随记\n原有批注\n');
  const old = f.contents.get(source);
  const report = await service.preflightAttachment();
  assert.deepEqual(report.plan.map(entry => entry.path), ['papers/【索引】papers.md', 'papers/test/【索引】test.md', '【索引】研究总览.md']);
  await service.confirmAttachment(); assert.equal(f.contents.size, 1);
  const result = await service.confirmAttachment({ indexes: report.plan });
  assert.equal(result.created.length, 3); assert.equal(f.contents.get(source), old);
  assert.match(f.contents.get('papers/test/【索引】test.md'), /Old paper/);
  assert.equal((await service.preflightAttachment()).plan.length, 0);
  await assert.rejects(service.confirmAttachment({ indexes: report.plan }), /已经变化/);
});
test('Attachment from the command chooses an existing root and opens the original PDF', async () => {
  const f = await ready(); await f.plugin.onload();
  await f.app.vault.create('【索引】自定义.md', '---\nkind: root\n---\n');
  const file = source.replace(/[^/]+$/, 'attached.pdf'); await f.app.vault.createBinary(file, await pdf.arrayBuffer());
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'pdf', 'attached.pdf'));
  const original = f.contents.get(source);
  f.app.vault.adapter.getBasePath = () => '/Users/test/Detached Research Vault';
  assert.ok(!f.plugin.commands.some(command => command.id === 'git-sync'));
  const command = f.plugin.commands.find(command => command.id === 'attach-current-library');
  assert.equal(command.name, '导入与导出');
  const bundle = command.callback(); await bundle.opened;
  assert.equal(bundle.titleEl.textContent, '导入与导出');
  assert.doesNotMatch(textOf(bundle.contentEl), /初始化 Git|图谱根索引/);
  bundle.close();
  const ai = f.plugin.openAiGuide(); await ai.opened;
  ai.contentEl.querySelectorAll('input')[0].value = 'Sample paper';
  await click(ai, '复制 AI 指令');
  assert.match(getClipboardText(), /^ingest Sample paper/);
  assert.match(getClipboardText(), /deep-research\/.*只放基于公开资料[\s\S]*只写入 `ideas\/`/);
  assert.match(getClipboardText(), /目标知识库.*"\/Users\/test\/Detached Research Vault"/);
  ai.close();
  const modal = f.plugin.openLibraryCheck(); await modal.opened;
  const select = modal.contentEl.querySelectorAll('select').find(el => el.attributes['aria-label'] === '图谱根索引');
  select.value = '【索引】自定义.md';
  await click(modal, '打开论文库');
  assert.equal(f.plugin.settings.rootNote, select.value);
  assert.equal(f.contents.get(source), original);
  const view = f.app.workspace.activeLeaf.view;
  await click(view, view.visibleEntries.find(entry => entry.path === source).title.replace(/^【\d{4}】\s*/, ''));
  const card = f.plugin.browseModal; await card.opened;
  await click(card, 'PDF'); assert.equal(f.app.openedFile.path, file);
  await card.close();
});

test('ZIP exports use distinct destinations and reject missing files without leaving a partial archive', async () => {
  const f = await ready();
  const service = createService(f);
  assert.notEqual(await service.defaultBundlePath(), await service.defaultBundlePath());
  await f.app.vault.adapter.write('.gitignore', 'local rules');
  assert.ok(!(await service.previewBundleExport()).paths.includes('.gitignore'));
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-incomplete-'));
  try {
    f.app.vault.getFiles = () => [{ path: 'papers/missing.pdf' }];
    const outputPath = path.join(dir, 'missing.pinakes.zip');
    await assert.rejects(service.exportBundle({ mode: 'full', outputPath }), /missing.pdf/);
    assert.deepEqual(await fs.readdir(dir), []);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('Self-contained .pinakes.zip exports notes or full PDFs and merges incrementally without overwriting local edits', async () => {
  const { openZipReader, sanitizeZipPath } = require('../src/library-bundle.js');
  assert.equal(sanitizeZipPath('../etc/passwd'), null);
  assert.equal(sanitizeZipPath('/abs/path.md'), null);
  assert.equal(sanitizeZipPath('papers/test/【2026】a/【2026】a.md'), 'papers/test/【2026】a/【2026】a.md');

  const src = await ready();
  const pdfPath = source.replace(/\.md$/, '.pdf');
  await src.app.vault.createBinary(pdfPath, await pdf.arrayBuffer());
  src.app.vault.getFiles = () => [...src.contents.keys()].map(p => src.app.vault.getAbstractFileByPath(p)).filter(Boolean);
  const srcService = createService(src);
  await srcService.rebuildDirection('papers/test');

  // 1. Lightweight notes bundle excludes PDFs and embeds self-contained AI guide.
  const notesBundle = await srcService.exportBundle({ mode: 'notes', includeAiGuide: true, outputPath: null });
  assert.ok(notesBundle.buffer && notesBundle.buffer.length > 0);
  assert.equal(notesBundle.pdfCount, 0);
  assert.equal(notesBundle.paperCount, 2);
  const notesReader = await openZipReader(notesBundle.buffer);
  try {
    assert.ok(notesReader.get('pinakes-manifest.json'));
    assert.ok(notesReader.get(source));
    assert.ok(notesReader.get('_pinakes/AI-GUIDE.md'));
    assert.ok(notesReader.get('AGENTS.md'));
    assert.equal(notesReader.get(pdfPath), null);
  } finally { await notesReader.close(); }

  // 2. Full bundle streams to disk and includes PDFs.
  const outDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-bundle-out-'));
  const fullPath = path.join(outDir, 'library-full.pinakes.zip');
  const fullBundle = await srcService.exportBundle({ mode: 'full', includeAiGuide: true, outputPath: fullPath });
  assert.equal(fullBundle.outputPath, fullPath);
  assert.equal(fullBundle.pdfCount, 1);
  assert.equal(fullBundle.paperCount, 2);

  // 3. Import into a fresh vault with one modified local note: keep-local preserves edits, adds missing files.
  const dst = fixture(true);
  dst.app.vault.getFiles = () => [...dst.contents.keys()].map(p => dst.app.vault.getAbstractFileByPath(p)).filter(Boolean);
  await dst.app.vault.create(source, '---\ntitle: Local edited A\n---\n\n## 阅读随记\n我本地写的想法\n');
  const dstService = createService(dst);
  const preview = await dstService.previewBundleImport(fullPath);
  assert.equal(preview.mode, 'full');
  assert.equal(preview.conflicts.length, 1);
  assert.equal(preview.conflicts[0].path, source);
  assert.ok(preview.added.some(e => e.path === target));
  assert.ok(preview.added.some(e => e.path === pdfPath));

  const kept = await dstService.importBundle(fullPath, { conflictPolicy: 'keep-local' });
  assert.equal(kept.skipped, 1);
  assert.equal(kept.updated, 0);
  assert.ok(kept.added >= 3);
  assert.match(dst.contents.get(source), /我本地写的想法/, 'keep-local must preserve user edits');
  assert.ok(dst.contents.has(target));
  assert.ok(dst.contents.has(pdfPath));

  // 4. Backup-and-replace backs up local version before updating (both modified paper and its rebuilt direction index).
  const replaced = await dstService.importBundle(fullPath, { conflictPolicy: 'backup-and-replace' });
  assert.ok(replaced.updated >= 1);
  assert.ok(replaced.backupDir.includes('backups/bundle-'));
  assert.match(dst.contents.get(source), /不可覆盖的方法a/);
  const backupFile = `${replaced.backupDir}/${source}`;
  assert.ok(await dst.app.vault.adapter.exists(backupFile), 'previous local file backed up before overwrite');

  // 5. Re-importing after full sync is completely idempotent.
  const after = await dstService.previewBundleImport(fullPath);
  assert.equal(after.added.length, 0);
  assert.equal(after.conflicts.length, 0);
  assert.equal(after.identical.length, after.totalFiles);

  // 6. Rejects invalid non-zip buffers cleanly.
  await assert.rejects(dstService.previewBundleImport(Buffer.from('not a zip')), /不是有效的 ZIP/);
  await fs.rm(outDir, { recursive: true, force: true });
});

test('Bundle resume after a PDF write failure keeps edits and rebuilds the original direction', async () => {
  const src = await ready();
  const pdfPath = target.replace(/\.md$/, '.pdf');
  await src.app.vault.createBinary(pdfPath, await pdf.arrayBuffer());
  src.app.vault.getFiles = () => [...src.contents.keys()].map(p => src.app.vault.getAbstractFileByPath(p)).filter(Boolean);
  const staleIndex = src.contents.get(directionIndex);
  await createService(src).rebuildDirection('papers/test');
  const { buffer } = await createService(src).exportBundle({ mode: 'full', includeAiGuide: false, outputPath: null });
  const dst = fixture(true);
  await dst.app.vault.create(directionIndex, staleIndex);
  const savedCreateBinary = dst.app.vault.createBinary;
  dst.app.vault.createBinary = async (path, bytes) => {
    if (path === pdfPath) throw new Error('simulated disk full');
    return savedCreateBinary(path, bytes);
  };
  await assert.rejects(createService(dst).importBundle(buffer), /simulated disk full/);
  assert.ok(dst.contents.has(target));
  assert.equal(dst.contents.get(directionIndex), staleIndex);
  assert.ok(!dst.contents.has(pdfPath));
  dst.contents.set(target, dst.contents.get(target) + '\n本地补充的阅读随记');
  dst.app.vault.createBinary = savedCreateBinary;

  const restarted = createService(dst);
  const pending = await restarted.pendingOperations();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, 'bundle');
  assert.equal((await restarted.previewBundleImport(buffer)).pending, true);
  const result = await restarted.importBundle(buffer, { conflictPolicy: 'backup-and-replace' });
  assert.equal(result.added, pending[0].files.length);
  assert.equal(result.updated, 0);
  assert.equal(result.skipped, 1);
  assert.equal(result.directionsRebuilt, 1);
  assert.deepEqual(result.missingDirections, []);
  assert.match(dst.contents.get(target), /本地补充的阅读随记/);
  assert.deepEqual(Buffer.from(dst.contents.get(pdfPath)), Buffer.from(await pdf.arrayBuffer()));
  assert.match(dst.contents.get(directionIndex), /【2026】b/);
  assert.deepEqual(await restarted.pendingOperations(), []);
});

test('Bundle resume after index failure preserves overwrite backups and reports the full import', async () => {
  const src = await ready();
  const { buffer } = await createService(src).exportBundle({ mode: 'notes', includeAiGuide: false, outputPath: null });
  const dst = fixture(true);
  await dst.app.vault.create(source, 'a local version');
  const processNote = dst.app.vault.process;
  dst.app.vault.process = async (file, fn) => {
    if (file.path === directionIndex) throw new Error('simulated index failure');
    return processNote(file, fn);
  };
  const first = createService(dst);
  await assert.rejects(first.importBundle(buffer, { conflictPolicy: 'backup-and-replace' }), /simulated index failure/);
  const [pending] = await first.pendingOperations();
  assert.equal(pending.nextFile, pending.files.length);
  const backup = pending.result.backupDir + '/' + source;
  assert.equal(Buffer.from(await dst.app.vault.adapter.readBinary(backup)).toString(), 'a local version');
  dst.app.vault.process = processNote;

  const restarted = createService(dst);
  const preview = await restarted.previewBundleImport(buffer);
  assert.equal(preview.pending, true);
  assert.equal(preview.added.length, 0);
  assert.equal(preview.conflicts.length, 0);
  const result = await restarted.importBundle(buffer);
  assert.equal(result.updated, 1);
  assert.equal(result.added, pending.result.added);
  assert.equal(result.directionsRebuilt, 1);
  assert.equal(Buffer.from(await dst.app.vault.adapter.readBinary(backup)).toString(), 'a local version');
  assert.deepEqual(await restarted.pendingOperations(), []);
});

test('Bundle export cancellation removes partial ZIP and import pause resumes its checkpoint', async () => {
  const f = await ready();
  const service = createService(f);
  const vaultDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-cancel-bundle-'));
  const output = path.join(vaultDirectory, 'cancelled.pinakes.zip');
  const exportAbort = new AbortController();
  await assert.rejects(service.exportBundle({ outputPath: output, signal: exportAbort.signal,
    onProgress: () => exportAbort.abort() }), /导出已取消/);
  assert.deepEqual(await fs.readdir(vaultDirectory), []);
  const { buffer } = await service.exportBundle({ outputPath: null });
  const dest = fixture(true);
  const importer = createService(dest);
  const abort = new AbortController();
  await assert.rejects(importer.importBundle(buffer, { signal: abort.signal, onProgress: () => abort.abort() }), /导入已暂停/);
  assert.equal((await importer.pendingOperations())[0].nextFile, 1);
  await importer.importBundle(buffer);
  assert.ok(dest.contents.has(source));
  assert.deepEqual(await importer.pendingOperations(), []);
});

test('Paper AI tasks report review differences and research notes retain only intended source material', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.app.vault.adapter.getBasePath = () => '/Users/test/Local Vault';
  const task = f.plugin.openPaperAiTask(source);
  await task.opened;
  await click(task, '复制 AI 指令');
  assert.match(getClipboardText(), /目标知识库 "\/Users\/test\/Local Vault"/);
  assert.ok(getClipboardText().includes(source) && getClipboardText().includes('Schema 1'));
  f.contents.set(source, f.contents.get(source).replace('综述a', '新的综述'));
  const review = f.plugin.openPaperAiTask(source, true);
  await review.opened;
  assert.match(textOf(review.contentEl), /整体综述.*当前内容新的综述/s);
  assert.match(textOf(review.contentEl), /阅读随记、状态、重要度、主方向和关系均已保留/);
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'direction', '"[[【索引】Other]]"'));
  const changedReview = f.plugin.openPaperAiTask(source, true);
  await changedReview.opened;
  assert.match(textOf(changedReview.contentEl), /主方向有变动.*分类树归属不一致/s);
  assert.doesNotMatch(textOf(changedReview.contentEl), /均已保留/);
  const service = createService(f);
  const topic = await service.createResearchNote('topic', 'Paper comparison', { paperPaths: [source, target], readingNotes: '私人待办' });
  const idea = await service.createResearchNote('idea', 'Follow up', { paperPaths: [source], readingNotes: '私人待办' });
  assert.ok(f.contents.get(topic).includes(source.slice(0, -3)));
  assert.doesNotMatch(f.contents.get(topic), /私人待办/);
  assert.match(f.contents.get(idea), /私人待办/);
  await service.addTopicPapers(topic, [source]);
  assert.equal(f.contents.get(topic).split(source.slice(0, -3)).length, 2);
});

test('Automatic chat skills respect PDF authorization and preserve the draft after a failed send', async () => {
  const f = await ready();
  await f.plugin.onload();
  const sent = [];
  const pdfPath = source.replace(/\.md$/, '.pdf');
  await f.app.vault.createBinary(pdfPath, Buffer.from('PDF fixture'));
  f.contents.set(source, model.patchScalarField(f.contents.get(source), 'pdf', JSON.stringify(pdfPath.split('/').pop())));
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.readAiFullPdf = () => assert.fail('Declining authorization must not read the PDF');
  let shouldFail = true;
  f.plugin.createAiClient = () => ({ close() {}, interrupt() {}, listModels: async () => ({ models: [] }),
    ask: async (prompt, _update, options) => {
      sent.push(prompt);
      if (shouldFail) { shouldFail = false; throw new Error('mock connection failure'); }
      const review = options.onTool('load_skill', { skill: 'review' });
      assert.match(review.note, /未授权 PDF 全文/);
      return { text: '已核对消融。' };
    },
  });
  const chat = await f.plugin.revealAiChat();
  chat.pinned = true;
  chat.setContext({ type: 'paper', path: source, title: 'a' }, true);
  const question = '通读整篇论文，重点审查消融实验';
  chat.input.value = question;
  chat.input.events.input();
  assert.equal(chat.skillButton, undefined);
  await chat.openSkillManager();
  assert.equal(chat.slashMenu.visible, false);
  const skills = openedModals.at(-1);
  assert.match(textOf(skills.contentEl), /论文评审/);
  assert.match(textOf(skills.contentEl), /\/review/);
  await skills.close();
  assert.equal(chat.input.value, question);
  await click(chat, '发送');
  const preview = openedModals.at(-1);
  assert.equal(sent.length, 0);
  await click(preview, '仅用当前资料');
  assert.equal(chat.input.value, question);
  assert.match(sent[0], /"id":"review"/);
  await click(chat, '发送');
  await click(openedModals.at(-1), '仅用当前资料');
  assert.equal(chat.session.turns.at(-1).skill.id, 'review');
  assert.equal(chat.input.value, '');
  assert.match(sent[1], /"id":"review"/);
});

test('PDF annotation command previews verified sentences, writes once and preserves manual changes on undo', async () => {
  const f = await ready();
  await f.plugin.onload();
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-ai-mark-'));
  const pdfPath = 'papers/test/source.pdf';
  await f.app.vault.createBinary(pdfPath, Buffer.from('PDF fixture'));
  const store = f.plugin.annotationStore = require('../src/pdf-annotations').createAnnotationStore({
    adapter: {getFullPath: name => path.join(dir, name)}
  });
  let refreshes = 0, requests = 0;
  f.plugin.refreshAnnotations = () => { refreshes++; };
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.annotationText = async () => ({ fingerprint: 'v1', candidates: [1,2].map(page => ({
    page, quote: 'We keep the original model frozen during training ' + page + '.',
    rects: [{x:.1,y:.1,w:.3,h:.05}]
  })) });
  f.plugin.createAiClient = opts => ({ close() {}, listModels: async () => ({ models: [] }),
    ask: async prompt => {
      requests++;
      assert.equal(opts.fullAccess, false);
      assert.equal(opts.tools, false);
      assert.doesNotMatch(prompt, /rects|PRIVATE/);
      return { text: JSON.stringify([2,1,1,999].map(id => ({ id, kind:'method', title:'参数冻结', comment:'冻结模型权重后仍然可以反向传播梯度。' }))) };
    },
  });
  const chat = await f.plugin.revealAiChat();
  chat.pinned = true;
  chat.setContext({ type:'pdf', pdf:pdfPath, page:1, title:'Demo' }, true);
  chat.input.value = '/annotate';
  chat.input.events.input();
  await click(chat,'发送');
  await click(chat,'取消');
  assert.equal(requests,0);
  await click(chat,'发送');
  await click(chat,'授权全文并发送');
  const turn = chat.session.turns.at(-1);
  assert.equal(turn?.annotationBatch?.entries.length,2,turn?.phase);
  assert.equal(store.list(pdfPath).length,0);
  await click(chat,'添加批注');
  assert.equal(store.list(pdfPath).length,2);
  store.save(pdfPath,{...store.list(pdfPath)[0],comment:'保留我的改动'});
  await click(chat,'撤销本批');
  assert.deepEqual(store.list(pdfPath).map(e=>e.comment),['保留我的改动']);
  assert.equal(refreshes,2);
  await fs.rm(dir,{recursive:true,force:true});
});

test('Whole PDF study requires a fresh grant and builds a pending two-section preview', async () => {
  const f = await ready();
  await f.plugin.onload();
  const pdfPath = source.replace(/\.md$/, '.pdf');
  await f.app.vault.createBinary(pdfPath, Buffer.from('PDF fixture'));
  const original = model.patchScalarField(f.contents.get(source), 'pdf', JSON.stringify(pdfPath.split('/').pop())) + '\n## 阅读随记\nNEVER_SEND_THIS';
  f.contents.set(source, original);
  const sent = [];
  let reads = 0;
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.readAiFullPdf = async () => {
    reads++;
    return { pageCount: 3, read: n => ('Table ' + n + ' example results. ').repeat(20) };
  };
  f.plugin.createAiClient = options => ({ close() {}, listModels: async () => ({ models: [] }),
    ask: async prompt => {
      assert.equal(options.fullAccess, false);
      assert.equal(options.tools, false);
      assert.doesNotMatch(prompt, /NEVER_SEND_THIS/);
      sent.push(prompt);
      return { text: sent.length === 1 ? '证据 [1][2][3]' :
        '## 整体综述\n' + '原文证据和适用范围。'.repeat(9) + '[1]\n## 论文细节\n### 方法\n' + '对照组与方法的区别。'.repeat(26) + '[2][3]' };
    },
  });
  const chat = await f.plugin.revealAiChat();
  chat.pinned = true;
  chat.setContext({ type: 'paper', path: source, title: 'a' }, true);
  assert.equal(chat.skillCall('$ingest').skill.id, 'ingest');
  assert.equal(chat.skillCall('/prior 对照已有研究').skill.id, 'prior');
  chat.input.value = '/ingest 重点检查消融';
  chat.input.events.input();
  await click(chat, '发送');
  await click(chat, '取消');
  assert.equal(reads, 0);
  assert.equal(sent.length, 0);
  await click(chat, '发送');
  await click(chat, '授权全文并发送');
  const turn = chat.session.turns.at(-1);
  assert.equal(turn?.edit?.changes.length, 2, turn?.phase);
  assert.equal(sent.length, 2);
  assert.match(sent[1], /Table 3 example/);
  assert.match(turn.edit.next, /#page=3/);
  assert.ok(turn.edit.next.includes('NEVER_SEND_THIS'));
  assert.equal(f.contents.get(source), original);
  await click(chat, '查看修改');
  const { view } = f.app.workspace.getLeavesOfType('pinakes-ai-edit')[0];
  await click(view, '应用修改');
  assert.equal(f.contents.get(source), turn.edit.next);
  await click(view, '撤销修改');
  assert.equal(f.contents.get(source), original);
});

test('Slash commands run locally while references and natural-language comparisons use the model', async () => {
  const f = await relationFixture();
  f.contents.set(target, model.patchScalarField(f.contents.get(target), 'title', '"LETTER"'));
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  const sent = [];
  f.plugin.createAiClient = () => ({
    listModels: async () => ({ models: [] }), close() {},
    ask: async (prompt, channel, options) => { sent.push({ prompt, question: options.question }); return { text: '已完成。' }; },
  });
  const chat = await f.plugin.revealAiChat();
  chat.pinned = true;
  chat.setContext({ type: 'paper', path: source, title: 'ORBIT' }, true);
  chat.input.value = '／';
  chat.input.events.input();
  const entries = chat.slashMatches.map(item => item.suffix);
  assert.equal(new Set(entries).size, entries.length);
  assert.deepEqual(entries, ['/annotate', '/ingest', '/compare', '/research', '/update']);
  for (const id of ['new', 'clear', 'reset-input', 'resume']) {
    chat.input.value = '/' + id;
    chat.input.events.input();
    assert.equal(chat.slashMatches[0].suffix, '/' + id);
  }
  for (const skill of chat.composerSkills()) {
    chat.input.value = '/' + skill.id;
    chat.input.events.input();
    assert.equal(chat.slashMatches[0].suffix, chat.input.value);
    assert.equal(chat.skillCall(chat.input.value)?.skill?.id, skill.id);
  }
  chat.input.value = '／批注';
  chat.input.events.input();
  chat.input.events.keydown({ key: 'Tab', preventDefault() {} });
  assert.equal(chat.input.value, '/annotate ');
  chat.input.events.input();
  assert.equal(chat.slashMenu.visible, false);
  assert.equal(chat.skillCall('／ＡＮＮＯＴＡＴＥ：核心方法').text, '核心方法');
  assert.equal(chat.skillCall('/Users/test/file.pdf'), undefined);
  chat.input.value = '/ann';
  chat.input.events.input();
  chat.input.events.keydown({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.equal(chat.slashMenu.visible, false);
  chat.input.value = '';
  chat.input.events.input();
  await click(chat, '添加参考资料');
  assert.equal(chat.manualPalette, 'reference');
  await chat.referenceRequest;
  chat.paletteSearch.value = 'LET';
  chat.paletteSearch.events.input();
  assert.equal(chat.slashMatches[0].label, 'LETTER');
  await click(chat, 'LETTER');
  assert.equal(chat.session.attachments[0].path, target);
  assert.equal(chat.input.value, '');

  chat.input.value = '请对比 @LET  只比方法';
  chat.input.selectionStart = '请对比 @LET'.length;
  chat.input.events.input();
  await chat.referenceRequest;
  assert.equal(chat.slashMatches.length, 0, 'A selected reference is excluded from suggestions');
  chat.input.value = '请对比两篇论文，只比方法';
  chat.input.selectionStart = chat.input.value.length;
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(sent.at(-1).question, '请对比两篇论文，只比方法');
  assert.match(sent.at(-1).prompt, /LETTER/);
  assert.match(sent.at(-1).prompt, /"id":"compare"/);

  const beforeSkill = chat.session;
  chat.input.value = '核对消融实验 $rev';
  chat.input.selectionStart = chat.input.value.length;
  chat.input.events.input();
  assert.equal(chat.slashMatches[0].suffix, '$review');
  chat.slashMatches[0].choose();
  assert.equal(chat.input.value, '$review 核对消融实验');
  assert.equal(chat.session, beforeSkill);
  await click(chat, '发送');
  assert.equal(sent.at(-1).question, '核对消融实验');
  assert.match(sent.at(-1).prompt, /本轮技能：论文评审/);
  chat.input.value = '/review';
  chat.input.events.input();
  assert.equal(chat.slashMatches[0].suffix, '/review');
  await click(chat, '发送');
  assert.match(sent.at(-1).prompt, /本轮技能：论文评审/);
  const count = sent.length;
  chat.input.value = '/bad-skill 这是私有草稿';
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(sent.length, count);

  const savedConversation = chat.session;
  chat.addAttachment({ type: 'paper', path: target, key: target, title: 'LETTER' });
  chat.input.value = '/reset';
  chat.input.events.input();
  await click(chat, '清空输入');
  assert.equal(chat.input.value, '/reset-input');
  assert.equal(chat.session.attachments.length, 1);
  await click(chat, '发送');
  assert.equal(chat.input.value, '');
  assert.equal(chat.session, savedConversation);
  assert.equal(chat.session.attachments.length, 0);
  chat.input.value = '/ne';
  chat.input.events.input();
  assert.equal(chat.slashMatches[0].suffix, '/new');
  chat.input.events.keydown({ key: 'Enter', preventDefault() {} });
  assert.equal(chat.session, savedConversation);
  assert.equal(chat.input.value, '/new');
  assert.equal(chat.slashMenu.visible, false);
  await click(chat, '发送');
  assert.notEqual(chat.session, savedConversation);
  assert.ok(f.plugin.chatSessions.list().includes(savedConversation));
  assert.equal(chat.session.turns.length, 0);
  chat.input.value = '/history';
  chat.input.events.input();
  await click(chat, '发送');
  assert.match(textOf(openedModals.at(-1).contentEl), /请对比两篇论文/);
  assert.equal(sent.length, 3);
});

test('Slash clear confirms deletion, removes only the current transcript and starts with a fresh model client', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-chat-clear-'));
  const f = await ready();
  f.app.vault.adapter.getFullPath = relative => path.join(root, relative);
  try {
    await f.plugin.onload();
    f.plugin.aiConnectionVersion = async () => 'fixture';
    let nextClient = 0;
    const closed = new Set();
    const requests = [];
    f.plugin.createAiClient = () => {
      const client = ++nextClient;
      return { listModels: async () => ({ models: [] }), close: () => closed.add(client),
        ask: async prompt => { requests.push({ client, prompt }); return { text: '收到。' }; } };
    };
    const chat = await f.plugin.revealAiChat();
    const send = text => { chat.input.value = text; chat.input.events.input(); return click(chat, '发送'); };
    await send('保留的对话内容');
    const retained = chat.session;
    await send('/new');
    await send('要清空的对话内容');
    const discarded = chat.session;
    const client = requests.at(-1).client;
    f.plugin.chatSessions.flush();
    const record = session => path.join(root, '.obsidian/plugins/pinakes-explorer/ai-chats', session.id + '.json');

    await send('/clear');
    assert.equal(chat.session, discarded);
    await click(openedModals.at(-1), '取消');
    assert.match(await fs.readFile(record(discarded), 'utf8'), /要清空的对话内容/);
    await send('/clear');
    await click(openedModals.at(-1), '清空对话');
    assert.notEqual(chat.session, discarded);
    assert.equal(chat.session.turns.length, 0);
    assert.equal(chat.session.attachments.length, 0);
    assert.equal(chat.input.value, '');
    assert.ok(closed.has(client));
    assert.deepEqual(f.plugin.chatSessions.list(), [retained]);
    await assert.rejects(fs.stat(record(discarded)), { code: 'ENOENT' });
    await assert.rejects(fs.stat(record(discarded) + '.summary'), { code: 'ENOENT' });
    assert.match(await fs.readFile(record(retained), 'utf8'), /保留的对话内容/);
    assert.equal(requests.length, 2);
    await send('清空后的新问题');
    assert.notEqual(requests.at(-1).client, client);
    assert.doesNotMatch(requests.at(-1).prompt, /要清空的对话内容|保留的对话内容/);
    chat.onClose();
  } finally {
    f.plugin.chatSessions?.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Explicit update opens a note-edit plan, and topic references use public sections', async () => {
  const f = await ready();
  await f.plugin.onload();
  const paper = { type: 'paper', path: source, title: 'ORBIT' };
  const before = f.contents.get(source);
  const plan = await f.plugin.buildAiTurn(paper, '完善笔记，只讲公式 4', []);
  assert.equal(plan.editPlan.file.path, source);
  assert.equal(f.contents.get(source), before);
  await f.app.vault.create('deep-research/专题甲.md', '---\nkind: topic\ntitle: 专题甲\n---\n## 研究问题\n公开证据描述。\n## 一、路径与反馈\n### 1.1 目标存活\n公开章节比较。\n### 我的批注\n不发送子节。\n## 二、私人随记\n不发送编号随记。\n## 私人随记\n只保留在本机的独有文本。\n');
  const topic = (await f.plugin.listAiReferences()).find(item => item.type === 'topic' && item.path.endsWith('专题甲.md'));
  assert.ok(topic);
  const evidence = await f.plugin.buildAiTurn({ type: 'general', title: 'AI 对话' }, '说明这个专题的证据', [topic]);
  const study = await f.plugin.buildAiTurn(topic, '解释目标存活与反馈', []);
  assert.match(study.prompt, /公开章节比较/);
  assert.doesNotMatch(study.prompt, /不发送子节|不发送编号随记|只保留在本机/);
  assert.match(evidence.prompt, /公开证据描述/);
  assert.doesNotMatch(evidence.prompt, /只保留在本机的独有文本/);
});

test('AI chat discovers custom skills and scopes Codex full access to the confirmed conversation', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.app.vault.adapter.getBasePath = () => '/test/Pinakes';
  const { READING_SKILLS, parseSkillMarkdown } = require('../src/ai/skills.js');
  const skill = parseSkillMarkdown('---\nname: 复现实验\ndescription: 检查实验能否复现\ncontexts: [paper]\n---\n核对随机种子与数据切分。', '_pinakes/skills/reproduce.md');
  f.plugin.getAiSkills = async () => [...READING_SKILLS, skill];
  let version = 'test-codex';
  f.plugin.aiConnectionVersion = async () => version;
  const calls = [];
  f.plugin.createAiClient = ({ fullAccess } = {}) => ({
    close() {}, listModels: async () => ({ models: [] }),
    ask: async (prompt, _update, options) => {
      calls.push({ fullAccess, prompt });
      if (options.question === '完善一下笔记吧' && !fullAccess) {
        assert.equal(fullAccess, false);
        const sections = JSON.parse(prompt.split('\n').at(-1)).sections;
        assert.deepEqual(sections.map(section => section.title), ['整体综述', '论文细节']);
        options.onTool('propose_note_edits', { edits: [{ target: sections[1].id, content: '机制说明 [2]。', sources: [2] }] });
      }
      if (options.question === '这项实验容易复现吗？') {
        assert.match(prompt, /"id":"reproduce"/);
        assert.doesNotMatch(prompt, /核对随机种子与数据切分/);
        assert.equal(options.onTool('load_skill', { skill: 'reproduce' }).protocol, skill.protocol);
        assert.throws(() => options.onTool('load_skill', { skill: 'update' }), /不适用/);
      }
      return { text: '结论' };
    },
  });
  const context = { type: 'paper', path: source, title: '论文 A' };
  f.plugin.setAiContext(context);
  const chat = await f.plugin.revealAiChat();
  const send = text => { chat.input.value = text; chat.input.events.input(); return click(chat, '发送'); };
  await send('这项实验容易复现吗？');
  assert.equal(calls.at(-1).fullAccess, false);
  assert.match(textOf(chat.log), /复现实验/);
  async function enable() {
    await click(chat, '开启完全访问');
    const modal = openedModals.at(-1);
    assert.equal(chat.permissionButton.getAttribute('aria-pressed'), 'false');
    await click(modal, '开启完全访问');
    assert.equal(chat.permissionButton.getAttribute('aria-pressed'), 'true');
  }
  await enable();
  await send('继续检查');
  assert.equal(calls.at(-1).fullAccess, true);
  assert.match(calls.at(-1).prompt, /这项实验容易复现吗/);
  const client = chat.session.client;
  await send('完善一下笔记吧');
  assert.match(calls.at(-1).prompt, /这项实验容易复现吗/);
  assert.match(calls.at(-1).prompt, /对照原笔记组织修改/);
  assert.match(calls.at(-1).prompt, /改变理解的关键解释.*后来修正/);
  assert.match(calls.at(-1).prompt, /保留原有有效内容的完整目标正文/);
  assert.doesNotMatch(calls.at(-1).prompt, /最小改动/);
  assert.equal(calls.at(-1).fullAccess, true);
  assert.equal(chat.session.client, client);
  assert.match(calls.at(-1).prompt, /直接编辑对应文件/);
  assert.doesNotMatch(calls.at(-1).prompt, /propose_note_edits/);
  await click(chat, '完全访问已开启 · 点击关闭');
  const original = f.contents.get(source);
  const epoch = chat.session.epoch;
  chat.session.turns.push({ context, epoch, done: true, question: '字段如何聚合？', reply: '事件内聚合示例 [99]', sources: [] });
  await send('完善一下笔记吧');
  assert.equal(calls.at(-1).fullAccess, false);
  assert.match(calls.at(-1).prompt, /事件内聚合示例/);
  assert.match(calls.at(-1).prompt, /对照原笔记组织修改/);
  assert.match(calls.at(-1).prompt, /改变理解的关键解释.*后来修正/);
  assert.match(calls.at(-1).prompt, /保留原有有效内容的完整目标正文/);
  assert.doesNotMatch(calls.at(-1).prompt, /最小改动/);
  assert.doesNotMatch(calls.at(-1).prompt, /事件内聚合示例 \[99\]/);
  assert.match(calls.at(-1).prompt, /propose_note_edits/);
  assert.equal(chat.session.turns.at(-1).isNoteEdit, true);
  assert.match(chat.session.turns.at(-1).edit.next, /机制说明/);
  assert.equal(chat.permissionButton.getAttribute('aria-pressed'), 'false');
  assert.equal(f.contents.get(source), original);
  await send('继续讨论');
  assert.equal(calls.at(-1).fullAccess, false);
  await enable();
  version = 'changed';
  const count = calls.length;
  await send('换连接之后的消息');
  assert.equal(calls.length, count);
  assert.equal(chat.permissionButton.getAttribute('aria-pressed'), 'false');
  await enable();
  await click(chat, '新对话');
  assert.equal(chat.permissionButton.getAttribute('aria-pressed'), 'false');
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('AI chat reopens the right sidebar, switches models for follow-ups and keeps direction evidence read-only', async () => {
  const f = await ready();
  await f.plugin.onload();
  const service = createService(f);
  const elsewhere = await service.createPaperClassification({ domain: 'Other area', direction: 'Separate' });
  await service.importPaper({ ...payload, file: null, dirName: elsewhere.dirName, title: 'Unrelated external paper' });
  const original = '---\ntitle: Test\n---\n人工介绍\n\n## 方向综述\n\n原有综述\n\n### 我的批注\n\n综述中的私人批注\n\n## 论文\n\n原始表格\n';
  f.contents.set(directionIndex, original);
  const prompts = [];
  const modelsUsed = [];
  let version = 1;
  f.plugin.aiConnectionVersion = async () => version;
  let clients = 0, closes = 0;
  f.plugin.createAiClient = () => {
    let usedForChat = false;
    return { close: () => { if (usedForChat) closes++; }, interrupt: async () => {},
      listModels: async () => ({ defaultModel: 'first', models: [{ id: 'second', label: 'Second model', efforts: ['low', 'high'], defaultEffort: 'low' }] }),
      ask: async (prompt, update, options) => {
        if (!usedForChat) { clients++; usedForChat = true; }
        prompts.push(prompt);
        modelsUsed.push([options.model, options.effort]);
        update('本轮');
        update('本轮回答');
        return { text: '**本轮回答** ![外部图片](https://example.com/pixel.png)' };
      } };
  };
  const view = await f.plugin.activateLibrary('papers', { scope: directionIndex });
  await click(view, '问 AI');
  const chat = await f.plugin.revealAiChat();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(chat.leaf.side, 'right');
  assert.match(textOf(chat.contentEl), /AI 对话.*Test/s);
  assert.match(textOf(chat.contentEl), /Second model/);
  const input = chat.contentEl.querySelectorAll('textarea')[0];
  const send = async text => { input.value = text; input.events.input(); await click(chat, '发送'); };
  await send('近年的评测差异');
  const picker = chat.modelSelect;
  picker.value = 'second';
  picker.events.change();
  const effort = chat.effortSelect;
  effort.value = 'high';
  effort.events.change();
  assert.equal(await f.plugin.revealAiChat(), chat);
  await send('再说一下这些评测条件');
  assert.equal(clients, 1);
  assert.deepEqual(modelsUsed, [['', undefined], ['second', 'high']]);
  for (const prompt of prompts) {
    assert.match(prompt, /原有综述/);
    assert.doesNotMatch(prompt, /Unrelated external paper|个人记录a|综述中的私人批注/);
  }
  const answer = chat.contentEl.querySelectorAll('div').find(element => element.innerHTML);
  assert.match(answer.innerHTML, /<strong>本轮回答<\/strong>/);
  assert.doesNotMatch(answer.innerHTML, /<img/);
  assert.equal(f.contents.get(directionIndex), original);
  version++;
  await send('切换供应商后的提问');
  assert.equal(clients, 2);
  assert.equal(closes, 1);
  assert.match(textOf(chat.contentEl), /已更新模型配置/);
  assert.doesNotMatch(prompts.at(-1), /近年的评测差异|再说一下这些评测条件/);
  assert.deepEqual(modelsUsed.at(-1), [undefined, undefined]);
  f.plugin.setAiContext({ type: 'general', title: '普通对话' });
  const general = await f.plugin.openAiChat();
  assert.equal(general, chat);
  assert.equal(closes, 1);
  const plain = general.contentEl.querySelectorAll('textarea')[0];
  plain.value = '普通聊天';
  plain.events.input();
  await click(general, '发送');
  assert.equal(prompts.at(-1), '普通聊天');
  general.onClose();
  f.plugin.chatSessions.close();
  assert.equal(closes, 3);
});

test('AI follows papers without losing background replies, drafts, or the pinned context', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  let releaseReply;
  f.plugin.createAiClient = () => ({
    listModels: async () => ({ models: [] }),
    close() {},
    ask: () => new Promise(resolve => { releaseReply = () => resolve({ text: '回答来自论文 A' }); }),
  });
  const a = { type: 'paper', path: source, title: '论文 A' };
  const b = { type: 'paper', path: target, title: '论文 B' };
  f.plugin.setAiContext(a);
  const chat = await f.plugin.revealAiChat();
  chat.input.value = 'A 的问题';
  chat.input.events.input();
  const pending = click(chat, '发送');
  while (!releaseReply) await new Promise(resolve => setImmediate(resolve));
  chat.input.value = 'A 的下一条草稿';
  chat.input.events.input();
  f.plugin.setAiContext(b);
  assert.match(textOf(chat.contentEl), /论文 B/);
  assert.equal(chat.input.value, '');
  chat.input.value = 'B 的草稿';
  chat.input.events.input();
  releaseReply();
  await pending;
  assert.doesNotMatch(textOf(chat.contentEl), /A 的问题|回答来自论文 A/);
  await click(chat, '固定当前对象');
  f.plugin.setAiContext(a);
  assert.match(textOf(chat.contentEl), /论文 B/);
  await click(chat, '恢复自动跟随');
  assert.equal(chat.input.value, 'A 的下一条草稿');
  assert.match(textOf(chat.contentEl), /A 的问题/);
  assert.equal(chat.session.turns[0].reply, '回答来自论文 A');
  f.plugin.setAiContext({ ...a, type: 'pdf', pdf: a.path.replace(/\.md$/, '.pdf'), page: 4 });
  assert.equal(chat.input.value, 'A 的下一条草稿');
  assert.match(textOf(chat.contentEl), /第 4 页/);
  f.plugin.setAiContext(b);
  assert.equal(chat.input.value, 'B 的草稿');
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('Research continues on its own note while the sidebar follows another paper', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  const ideaPath = 'ideas/记忆压缩.md';
  const original = '---\nkind: idea\ntitle: 记忆压缩\n---\n\n## 研究目标\n\n## 待办\n';
  await f.app.vault.create(ideaPath, original);
  const note = { path: ideaPath, kind: 'idea', title: '记忆压缩' };
  const candidates = Array.from({ length: 4 }, (_, index) => {
    const path = 'papers/work-' + index + '.md';
    const title = 'Fixture ' + index;
    return { path, title, summary: '公开题录', passages: [{ path, title, section: '方法', kind: 'paper', body: '固定容量下组织序列记忆的公开实验条件。' }] };
  });
  f.plugin.researchDraftSources = async () => ({ count: 4, options: [
    { path: 'memory', label: '记忆', matches: 2 }, { path: 'compression', label: '压缩', matches: 2 },
  ], candidates });
  let release;
  const calls = [];
  f.plugin.createAiClient = () => ({
    listModels: async () => ({ models: [] }), close() {},
    ask: async prompt => {
      const data = JSON.parse(prompt.split('\n').at(-1));
      calls.push(data);
      if (data.phase === 'scope') {
        if (!data.decisions.length) return new Promise(resolve => { release = () => resolve({ text: JSON.stringify({
          status: 'ask', question: '是否允许重训？', options: [{ label: '只调整推理' }],
        }) }); });
        if (data.decisions.length === 1) return { text: JSON.stringify({
          status: 'ask', question: '优先哪个指标？', options: [{ label: '测量精度' }],
        }) };
        return { text: JSON.stringify({ status: 'ready', focus: '固定预算比较测量精度', steps: ['核对基线', '设计最小对照'] }) };
      }
      const ids = data.evidence.map(source => source.id);
      return { text: JSON.stringify({ status: 'preview', edits: data.targets.map(target => ({
        target: target.id, content: '核对固定容量下的序列记忆。' + ids.map(id => `[${id}]`).join(''), sources: ids,
      })) }) };
    },
  });
  await f.plugin.openResearchDraft(note, '固定推理预算下如何保留长尾兴趣？');
  const chat = await f.plugin.revealAiChat({ type: 'idea', path: ideaPath, title: note.title });
  const study = chat.session;
  assert.equal(study.research, undefined);
  assert.equal(chat.input.value, '请制定研究方案：“记忆压缩”\n研究目标：固定推理预算下如何保留长尾兴趣？');
  await chat.previewTurn();
  assert.match(textOf(openedModals.at(-1).contentEl), /记忆压缩/);
  openedModals.at(-1).close();
  assert.equal(calls.length, 0);
  const pending = click(chat, '发送');
  while (!release) await new Promise(resolve => setImmediate(resolve));
  f.plugin.setAiContext({ type: 'paper', path: source, title: '论文 B' });
  assert.notEqual(chat.session, study);
  assert.match(chat.researchStatusText.textContent, /1 个研究任务进行中/);
  release();
  await pending;
  assert.equal(study.research.phase, 'choice');
  assert.match(chat.researchStatusText.textContent, /1 个待处理/);
  f.plugin.setAiContext({ type: 'idea', path: ideaPath, title: note.title });
  assert.equal(chat.session, study);
  assert.match(chat.input.getAttribute('placeholder'), /直接回答/);
  await click(chat, '只调整推理');
  assert.equal(chat.input.value, '');
  chat.input.value += '测量精度';
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(study.research.phase, 'confirm');
  assert.deepEqual(calls.map(x => x.phase), ['scope', 'scope', 'scope']);
  assert.ok(calls.every(x => !x.evidence));
  assert.equal(chat.researchCard.querySelectorAll('input').length, 0);
  assert.equal(chat.researchCard.querySelectorAll('select').length, 0);
  assert.match(textOf(chat.researchCard), /已匹配 4 篇论文/);
  await click(chat, '开始调研');
  assert.equal(study.research.phase, 'result');
  assert.deepEqual(calls.slice(-2).map(x => x.phase), ['draft', 'verify']);
  assert.equal(calls.at(-1).evidence.length, 4);
  assert.equal(f.contents.get(ideaPath), original);
  chat.input.value = '普通问题';
  chat.input.events.input();
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {},
    ask: async () => ({ text: '普通回答' }) });
  await click(chat, '发送');
  assert.equal(chat.session, study);
  assert.equal(study.turns.at(-1).reply, '普通回答');
  assert.equal(study.research.phase, 'result');
  await click(chat, '查看初稿');
  assert.equal(f.app.workspace.activeLeaf.view.getViewType(), 'pinakes-ai-edit');
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('Natural research requests load a scoped workflow and wait for confirmation before retrieval', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  const context = { type: 'idea', path: 'ideas/retrieval.md', title: '测量精度' };
  await f.app.vault.create(context.path, '---\nkind: idea\ntitle: 测量精度\n---\n## 研究目标\n');
  let searches = 0;
  f.plugin.researchDraftSources = async () => {
    searches++;
    return { options: [], count: 1, candidates: [{ path: 'papers/test.md', title: 'Test', summary: '测量精度' }] };
  };
  f.plugin.createAiClient = () => ({
    listModels: async () => ({ models: [] }), close() {},
    ask: async (prompt, _, options) => {
      if (!options?.onTool) return { text: JSON.stringify({ status: 'ask', question: '能重训吗？', options: [] }) };
      if (options.question.includes('不启动调研')) {
        assert.doesNotMatch(prompt, /"id":"proposal"/);
        assert.throws(() => options.onTool('load_skill', { skill: 'proposal' }), /不适用/);
        assert.match(options.onTool('load_skill', { skill: 'experiment' }).protocol, /替代解释/);
        assert.equal(options.onTool('load_skill', { skill: 'experiment' }).protocol, undefined);
        return { text: '按最新约束设计一个等预算对照。' };
      }
      assert.match(prompt, /"id":"proposal"/);
      assert.throws(() => options.onTool('load_skill', { skill: 'research' }), /不适用/);
      assert.throws(() => options.onTool('propose_note_edits', {}), /未授权/);
      const skill = options.question.includes('追问') ? 'grill' : 'proposal';
      const result = options.onTool('load_skill', { skill });
      assert.match(result.protocol, skill === 'grill' ? /最简单的替代解释/ : /等待用户/);
      return { text: '先核对基线' };
    },
  });
  f.plugin.setAiContext(context);
  const chat = await f.plugin.revealAiChat();
  const send = text => { chat.input.value = text; chat.input.events.input(); return click(chat, '发送'); };
  await send('逐轮追问我的假设');
  assert.match(textOf(chat.log), /研究追问/);
  assert.doesNotMatch(textOf(chat.log), /检索本地论文并制定计划/);
  await send('停，给我一个最小实验，不启动调研。');
  assert.equal(chat.session.turns.at(-1).skill.id, 'experiment');
  assert.doesNotMatch(textOf(chat.log), /检索本地论文并制定计划/);
  const request = '想在固定预算下提升测量精度，帮我制定实验方案';
  await send(request);
  assert.equal(searches, 0);
  assert.equal(chat.session.research, undefined);
  await click(chat, '检索本地论文并制定计划');
  assert.ok(searches > 0);
  assert.equal(chat.session.research.question, request);
  assert.equal(chat.session.research.phase, 'choice');
});

test('AI history keeps multiple chats per paper and archives and restores independently', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {} });
  f.plugin.setAiContext({ type: 'paper', path: source, title: '论文 A' });
  const chat = await f.plugin.revealAiChat();
  chat.input.value = '第一条草稿';
  chat.input.events.input();
  const first = chat.session;
  await click(chat, '新对话');
  assert.notEqual(chat.session.id, first.id);
  assert.equal(chat.input.value, '');
  chat.input.value = '第二条草稿';
  chat.input.events.input();
  const second = chat.session;
  await click(chat, '对话记录');
  const history = openedModals.at(-1);
  await history.opened;
  await clickMenu(history, '管理对话 第一条草稿', '归档');
  assert.ok(first.archivedAt);
  assert.equal(chat.session, second);
  assert.match(textOf(history.contentEl), /已归档 · 1/);
  assert.equal(history.contentEl.querySelectorAll('details')[0].open, false);
  await click(history, '打开对话 第一条草稿');
  assert.equal(chat.session, first);
  assert.equal(chat.input.readOnly, true);
  assert.equal(chat.input.value, '第一条草稿');
  await click(chat, '对话记录');
  const restore = openedModals.at(-1);
  await restore.opened;
  await clickMenu(restore, '管理对话 第一条草稿', '恢复');
  assert.equal(first.archivedAt, undefined);
  assert.equal(chat.input.readOnly, false);
  assert.equal(second.draft, '第二条草稿');
  await clickMenu(restore, '管理对话 第一条草稿', '重命名');
  const rename = openedModals.at(-1);
  await rename.opened;
  rename.contentEl.querySelectorAll('input')[0].value = '新的名称';
  await click(rename, '保存');
  await clickMenu(restore, '管理对话 新的名称', '删除');
  const remove = openedModals.at(-1);
  await remove.opened;
  await click(remove, '删除');
  assert.deepEqual(f.plugin.chatSessions.list().map(item => item.id), [second.id]);
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('closing a paper card restores its parent and opening a note updates the chat context', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {} });
  const view = await f.plugin.activateLibrary('papers', { scope: directionIndex });
  const chat = await f.plugin.revealAiChat();
  assert.equal(chat.context.path, directionIndex);
  await click(chat, '比较评测');
  assert.match(chat.input.value, /候选集和指标口径/);
  await click(chat, '查看本轮资料');
  const scopedPreview = openedModals.at(-1);
  const expand = scopedPreview.contentEl.querySelectorAll('input').find(input => input.getAttribute('aria-label') === '允许扩展本轮检索');
  assert.ok(expand && !expand.checked);
  scopedPreview.close();
  chat.input.value = '';
  chat.input.events.input();
  let paper = view.openCard(source);
  await paper.opened;
  assert.equal(chat.context.path, source);
  await paper.close();
  assert.equal(chat.context.path, directionIndex);
  paper = view.openCard(source);
  await paper.opened;
  await click(paper, '问 AI');
  assert.equal(chat.context.path, source);
  assert.equal(f.app.openedState.eState.subpath, '#整体综述');
  const leaf = f.app.workspace.getLeaf('tab');
  await leaf.openFile(f.app.vault.getAbstractFileByPath(target));
  f.plugin.trackAiLeaf(leaf);
  assert.equal(chat.context.path, target);
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('comparison uses exactly the selected papers and a failed send restores its full composer state', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  const requests = [];
  f.plugin.createAiClient = () => ({ listModels: async () => ({ defaultModel: 'first',
    models: [{ id: 'other', label: '另一个模型', efforts: ['low', 'high'] }] }), close() {},
    ask: async (prompt, _onText, options) => {
      requests.push([prompt, options]);
      if (requests.length === 1) throw new Error('服务返回 429');
      if (options.onTool && requests.length > 2) {
        const outline = options.onTool('get_paper_outline', { paper: 1 });
        const evidence = options.onTool('read_paper_section', { paper: 1, section: outline[0].section });
        return { text: `结果为 42% [${evidence.id}](#pnx-source-${evidence.id})。` };
      }
      return { text: '完成' };
    } });
  const view = await f.plugin.activateLibrary('papers', { scope: directionIndex });
  assert.equal(view.batchBar.visible, false);
  const checkboxes = view.list.querySelectorAll('input').filter(input => input.events.change);
  checkboxes[0].checked = true; checkboxes[0].events.change();
  assert.equal(view.batchBar.visible, true);
  assert.equal(view.compareButton.disabled, true);
  checkboxes[1].checked = true; checkboxes[1].events.change();
  assert.equal(view.compareButton.disabled, false);
  await click(view, 'AI 对比');
  const chat = await f.plugin.revealAiChat();
  assert.equal(chat.context.type, 'comparison');
  assert.deepEqual(new Set(chat.context.paths), new Set([source, target]));
  await new Promise(resolve => setImmediate(resolve));
  chat.modelSelect.value = 'other'; chat.modelSelect.events.change();
  chat.effortSelect.value = 'high'; chat.effortSelect.events.change();
  chat.session.attachments.push({ type: 'selection', text: '临时授权摘录', title: '摘录', key: 'selection' });
  await click(chat, '对比实验设置');
  await click(chat, '发送');
  assert.equal(chat.input.value, '对比实验设置');
  assert.equal(chat.session.attachments[0].text, '临时授权摘录');
  await click(chat, '发送');
  assert.match(requests[1][0], /临时授权摘录/);
  assert.deepEqual(requests.map(item => [item[1].model, item[1].effort]), [['other', 'high'], ['other', 'high']]);
  assert.ok(requests.every(item => typeof item[1].onTool === 'function'));
  assert.deepEqual(new Set(chat.session.turns.at(-1).sources.filter(item => item.kind === 'paper').map(item => item.path)), new Set([source, target]));
  await click(chat, '恢复自动跟随');
  await clickMenu(chat, '更多对话操作', '新建临时对话');
  const temporary = chat.session;
  chat.input.value = '保留在临时对话中';
  chat.input.events.input();
  view.filters.q = '论文 A';
  await view.renderResults();
  assert.equal(chat.context.filtered, true);
  assert.equal(chat.session, temporary);
  assert.equal(chat.input.value, '保留在临时对话中');
  await click(view, 'AI 对比');
  assert.equal(chat.context.type, 'comparison');
  assert.equal(chat.session.temporary, true);
  await click(chat, '对比核心方法');
  await click(chat, '查看本轮资料');
  const reading = openedModals.at(-1);
  assert.equal(reading.contentEl.querySelectorAll('input').length, 0);
  assert.match(textOf(reading.contentEl), /2 篇已选论文的公开章节/);
  await click(reading, '发送');
  const supplemented = chat.session.turns.at(-1);
  assert.ok(supplemented.evidence.size > 0);
  assert.deepEqual([...supplemented.evidence.keys()], [supplemented.sources.at(-1).id]);
  assert.equal(supplemented.sources.at(-1).supplemental, true);
  assert.deepEqual([...supplemented.audit[0].numbers], ['42%']);
  const references = chat.log.querySelector('.pnx-chat-references');
  references.open = true;
  references.events.toggle();
  assert.match(textOf(chat.contentEl), /引用摘录中未匹配的数字/);
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('Finished conversations keep only cited previews within a shared memory budget', () => {
  const { createChatSessions } = require('../src/ai/sessions.js');
  const store = createChatSessions({}, { previewLimit: 12 });
  const session = store.start({ type: 'general', title: 'AI 对话' });
  const first = { evidence: new Map([[1, { body: 'first123' }], [2, { body: 'uncited' }]]),
    sources: [{ id: 1, section: '结果' }, { id: 2, section: '背景' }] };
  session.turns.push(first);
  store.retainCitationPreviews(session, first, new Set([1]));
  assert.deepEqual([...first.evidence.keys()], [1]);
  const other = store.start({ type: 'paper', path: source, title: '论文 A' });
  const second = { evidence: new Map([[3, { body: 'second12' }]]) };
  other.turns.push(second);
  store.retainCitationPreviews(other, second, new Set([3]));
  assert.equal(first.evidence, undefined);
  assert.equal(first.evidenceExpired, true);
  assert.equal(first.sources.length, 2);
  assert.equal(second.evidence.get(3).body, 'second12');
  store.remove(other);
  assert.equal(second.evidence, undefined);
  store.close();
});

test('AI chat storage survives reopening, keeps archive status and omits transient reference data', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-chat-history-'));
  try {
    const { createChatSessions } = require('../src/ai/sessions.js');
    const vault = { adapter: { getFullPath: relative => path.join(root, relative) } };
    const context = { type: 'paper', title: '论文 A', path: source, selection: '选中字词仅本次使用' };
    let store = createChatSessions(vault);
    const first = store.get(context);
    first.draft = '此草稿需要重启恢复';
    first.scroll = 404;
    first.version = 'provider-1';
    first.turns.push({ context, question: '这个方法好吗？', reply: '部分回答', sources: [{ id: 1, path: source, section: '结果' }],
      evidence: new Map([[1, { body: '引用原文只留内存' }]]),
      done: false, phase: '进行中', attachments: [{ type: 'pdf', text: '临时原文仍在内存' }] });
    store.changed(first);
    const second = store.start(context);
    second.draft = '另一段草稿';
    store.changed(second);
    store.archive(first);
    store.close();
    const dir = vault.adapter.getFullPath('.obsidian/plugins/pinakes-explorer/ai-chats');
    const saved = await fs.readFile(path.join(dir, first.id + '.json'), 'utf8');
    assert.doesNotMatch(saved, /选中字词仅本次使用|临时原文仍在内存|引用原文只留内存|attachments/);
    store = createChatSessions(vault);
    assert.equal(store.get(context).draft, '另一段草稿');
    const summary = store.list().find(item => item.archivedAt);
    assert.equal(summary.turns.length, 0);
    const archived = store.open(summary);
    assert.equal(archived.draft, '此草稿需要重启恢复');
    assert.equal(archived.scroll, 404);
    assert.equal(archived.version, 'provider-1');
    assert.equal(archived.turns[0].reply, '部分回答');
    assert.equal(archived.turns[0].phase, '上次生成未完成');
    store.archive(archived, false);
    store.activate(archived);
    store.rename(source, 'papers/renamed.md');
    store.close();
    store = createChatSessions(vault);
    const moved = store.get({ ...context, path: 'papers/renamed.md' });
    assert.equal(moved.id, first.id);
    assert.equal(moved.turns[0].sources[0].path, 'papers/renamed.md');
    store.setPersistence(false);
    const paused = store.get(moved.context);
    assert.notEqual(paused, moved);
    assert.equal(paused.temporary, true);
    paused.draft = '只在本次打开期间保留';
    store.changed(paused);
    store.setPersistence(true);
    store.changed(paused);
    store.close();
    store = createChatSessions(vault);
    assert.equal(store.get({ ...context, path: 'papers/renamed.md' }).draft, '此草稿需要重启恢复');
    store.clear();
    assert.deepEqual(await fs.readdir(dir), []);
    assert.deepEqual(store.list(), []);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('AI retrieval finds rare public body terms in 501 papers and excludes private text and small talk', async () => {
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const nodes = new Map(), records = [];
  for (let index = 0; index < 501; index++) {
    const path = `papers/test/${index}.md`;
    const node = { path, parent: directionIndex, kind: 'paper', title: '论文 ' + index, basename: String(index), year: 2026 };
    nodes.set(path, node);
    records.push({ path, content: '## 整体综述\n\n综合评测。\n\n## 论文细节\n\n### 实验结果\n\n' +
      (index === 500 ? '唯一的星屿消融观察。' : '对照方法。') +
      '\n\n> [!note] 阅读随记\n> 私人 Callout 不能发送。\n\n> [!note] 公开数据\n> 公开 Callout。\n\n### 读后感\n\n私人读后感。\n\n### 阅读笔记\n\n私人判断不能发送。\n\n### 公开结论\n\n可公开的结论。\n\n__阅读随记__\n-------------\n\n下划线私人。\n' });
  }
  nodes.set(directionIndex, { path: directionIndex, kind: 'direction', title: '测试方向', basename: '【索引】test' });
  const state = { index: { nodes, edges: [] }, records };
  const service = { snapshot: async () => state, paperDomains: () => [], directions: () => [{ path: directionIndex, name: 'test' }] };
  const deps = { service, vault: {}, parseFrontmatter: () => ({}) };
  const context = { type: 'library', title: '论文库', paths: [...nodes.keys()] };
  const result = await buildChatTurn(deps, context, '哪些论文分析了星屿消融的效果？');
  assert.equal(result.sources[0].path, 'papers/test/500.md');
  assert.match(result.prompt, /唯一的星屿消融观察/);
  assert.doesNotMatch(result.prompt, /私人判断|下划线私人|私人 Callout|私人读后感/);
  assert.match(result.prompt, /公开 Callout/);
  const next = await buildChatTurn(deps, context, '第二个实验呢？', [], {
    question: '哪些论文分析了星屿消融的效果？', reply: '论文 500 分析了这一效果 [1]。', sources: result.sources,
  });
  assert.equal(next.sources[0].path, result.sources[0].path);
  assert.deepEqual(new Set(next.sources.map(item => item.path)), new Set([result.sources[0].path]));
  assert.match(next.prompt, /引用编号和资料排序不能用于推断实验顺序/);
  assert.deepEqual(await buildChatTurn(deps, context, '好的，谢谢'), { prompt: '好的，谢谢', sources: [] });
  const paper = await buildChatTurn(deps, { type: 'paper', path: 'papers/test/500.md', title: '论文 500', selection: '私人判断不能发送。' }, '解释选中文字');
  assert.doesNotMatch(paper.prompt, /私人判断/);
  const compare = await buildChatTurn(deps, { type: 'paper', path: 'papers/test/10.md', title: '论文 10' }, '比较方法',
    [{ type: 'direction', path: directionIndex, paths: ['papers/test/333.md'], title: '筛选后的方向' }]);
  assert.deepEqual(new Set(compare.sources.map(item => item.path)), new Set(['papers/test/10.md', 'papers/test/333.md']));
  const attached = Array.from({ length: 8 }, (_, index) => ({ type: 'paper', path: `papers/test/${index}.md` }));
  const many = await buildChatTurn(deps, { type: 'paper', path: 'papers/test/500.md', title: '论文 500' }, '对比方法', attached);
  for (const path of ['papers/test/500.md', ...attached.map(item => item.path)])
    assert.ok(many.preview.some(item => item.path === path && item.body), path);
});

test('Short paper Q&A retains the final ablation without private notes', async () => {
  const f = await ready();
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  f.contents.set(source, '---\nkind: paper\ntitle: ablation\n---\n## 整体综述\n摘要\n## 论文细节\n' +
    ['定义', '步骤', '假设', '边界', '关键对照'].map(name => '### ' + name + '\n' + name).join('\n') +
    '\n## 阅读随记\nPRIVATE-CANARY');
  const turn = await buildChatTurn({ service: createService(f), vault: f.app.vault, parseFrontmatter: model.parseFrontmatter },
    { type: 'paper', path: source, title: 'ablation' }, '只看笔记，概括主要贡献');
  assert.ok(turn.preview.some(item => item.section === '关键对照'));
  assert.doesNotMatch(turn.prompt, /PRIVATE-CANARY/);
});

test('Pinakes gives selected papers the same evidence in both orders and limits optional supplemental reads', async () => {
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const nodes = new Map(), records = [];
  function add(path, title, setup, result) {
    nodes.set(path, { path, title, kind: 'paper', parent: directionIndex, basename: title, year: 2025 });
    records.push({ path, content: `## 整体综述\n\n${title}是合成测试论文。\n\n## 论文细节\n\n### 实验设置\n\n${setup}\n\n### 实验结果\n\n${result}\n\n### 软件环境\n\n版本验证标记。\n\n### 工程细节\n\n公开运行环境。\n\n### 公开附录\n\n复现实验标记。\n\n### 读后感\n\nPRIVATE-HIDDEN` });
  }
  add(source, '星屿：语义编码', '青岚，时间切分，从全库 10 万个候选检索。', '长尾 Recall@20 为 18%。');
  add(target, '潮汐：候选重排', '青岚，随机切分，100 个候选，1 正例和 99 负例。', '整体 Recall@20 为 24%。');
  const excluded = 'papers/other.md';
  add(excluded, '其他论文', '未授权设置', '未授权结果');
  for (let index = 0; index < 10; index++) {
    add(`papers/long/${index}.md`, `长文 ${index}`, '设置'.repeat(900), '结果'.repeat(900));
  }
  const service = { snapshot: async () => ({ index: { nodes, edges: [] }, records }), paperDomains: () => [], directions: () => [] };
  const deps = { service, vault: {}, parseFrontmatter: () => ({}) };
  const question = '这两篇可以直接比较吗？核对候选集、数据切分、评测指标和结果。';
  const compare = (main, other) => buildChatTurn(deps, { type: 'paper', path: main, title: nodes.get(main).title, section: '实验结果' }, question,
    [{ type: 'paper', path: other, title: nodes.get(other).title }]);
  const forward = await compare(source, target);
  const reverse = await compare(target, source);
  const sections = turn => turn.preview.map(({ path, section, body }) => JSON.stringify([path, section, body])).sort();
  assert.deepEqual(sections(forward), sections(reverse));
  for (const marker of [/10 万个候选/, /100 个候选/, /时间切分/, /随机切分/, /18%/, /24%/]) assert.match(forward.prompt, marker);
  assert.doesNotMatch(forward.prompt, /未授权设置|PRIVATE-HIDDEN/);
  const reader = forward.automatic.start();
  assert.equal(forward.supplemental, null);
  assert.deepEqual(forward.automatic.scope.initialPapers.map(item => item.title), ['星屿：语义编码', '潮汐：候选重排']);
  const outline = reader.call('get_paper_outline', { paper: 2 });
  assert.doesNotMatch(JSON.stringify(outline), /读后感|PRIVATE-HIDDEN|未授权/);
  assert.throws(() => reader.call('get_paper_outline', { paper: 3 }), /不在本轮授权范围/);
  assert.throws(() => reader.call('read_paper_section', { paper: target, section: 1 }), /补读参数无效/);
  const received = [];
  const args = { paper: 2, section: outline.find(item => item.title === '公开附录').section };
  const more = reader.call('read_paper_section', args, item => received.push(item));
  assert.equal(more.id, forward.sources.length + 1);
  assert.equal(more.path, undefined);
  assert.match(more.body, /复现实验标记/);
  assert.equal(received[0].path, target);
  assert.equal(reader.call('read_paper_section', args, item => received.push(item)).id, more.id);
  assert.equal(received.length, 1);
  const allPaths = [...nodes.keys()].filter(path => path !== excluded);
  const large = await buildChatTurn(deps, { type: 'comparison', paths: allPaths, title: '论文对比' }, question);
  assert.ok(large.preview.reduce((sum, item) => sum + item.body.length, 0) <= 9200);
  for (const path of allPaths) assert.ok(large.preview.filter(item => item.path === path && item.body.length).length >= 2, path);
});

test('research tools honor filtered directions, declared relations and explicit PDF page grants', async () => {
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const { createEvidenceAccess } = require('../src/ai/evidence-reader.js');
  const outside = 'papers/other-direction/unrelated.md';
  const otherDirection = 'papers/other-direction/【索引】other.md';
  const nodes = new Map([[directionIndex, { path: directionIndex, title: '星图方向', kind: 'direction', basename: '星图方向' }],
    [otherDirection, { path: otherDirection, title: '方向之外', kind: 'direction', basename: '方向之外' }]]);
  const records = [{ path: directionIndex, content: '## 方向综述\n\n### 技术演进\n\n公开演进。\n\n### 评测条件\n\n同条件比较。\n\n' +
    '### 开放问题\n\n是否存在跨域迁移？\n\n### 阅读随记\n\nPRIVATE-DIRECTION' }];
  for (const [path, title, year, parent] of [[source, '已授权甲', 2024, directionIndex], [target, '已授权乙', 2025, directionIndex],
    [outside, '未授权丙', 2026, otherDirection]]) {
    nodes.set(path, { kind: 'paper', path, title, basename: title, year, parent });
    records.push({ path, content: `## 整体综述\n\n${title}。\n\n## 论文细节\n\n### 检索章节\n\n潮谷候选签来自${title}。\n\n### 阅读笔记\n\nPRIVATE-NOTE` });
  }
  const edges = [{ src: target, dst: source, type: 'uses' }, { src: source, dst: outside, type: 'extends' }, { src: target, dst: source, type: 'body' }];
  const service = { snapshot: async () => ({ index: { nodes, edges }, records }), paperDomains: () => [],
    directions: () => [{ path: directionIndex, name: 'first' }, { path: otherDirection, name: 'other' }] };
  const deps = { service, vault: {}, parseFrontmatter: () => ({}) };
  const context = { type: 'direction', title: '星图方向', path: directionIndex };

  await assert.rejects(buildChatTurn(deps, { ...context, filtered: true }, '梳理演进'), /回到原来的筛选范围/);
  const filtered = await buildChatTurn(deps, { ...context, filtered: true, paths: [source, target] }, '梳理演进');
  const reader = filtered.supplemental.start();
  assert.equal(filtered.supplemental.scope.paperCount, 2);
  const search = reader.call('search_papers', { query: '潮谷候选签', fromYear: 2025 });
  assert.equal(search.totalMatches, 1);
  assert.equal(search.matches[0].title, '已授权乙');
  assert.doesNotMatch(JSON.stringify(search), /未授权丙|\.md/);
  assert.deepEqual(reader.call('get_direction_overview', { direction: 1 }).years, { 2024: 1, 2025: 1 });
  assert.throws(() => reader.call('get_direction_overview', { direction: 1, section: 1 }), /不在本轮授权范围/);
  assert.throws(() => reader.call('get_direction_overview', { direction: 2 }), /不在本轮授权范围/);
  const declared = [];
  const related = reader.call('get_related_papers', { paper: 1 }, evidence => declared.push(evidence));
  assert.deepEqual(related.relations.map(item => [item.title, item.type, item.direction]), [['已授权乙', 'uses', 'in']]);
  assert.equal(declared[0].path, target);
  assert.equal(related.relations[0].citation, declared[0].id);
  assert.throws(() => reader.call('get_paper_outline', { paper: 3 }), /不在本轮授权范围/);
  assert.throws(() => reader.call('read_pdf_page', { pdfPage: 1 }), /页面未获得本轮授权/);

  const overview = await buildChatTurn(deps, context, '这个方向有哪些开放问题？区分论文已报告的局限。');
  assert.match(overview.prompt, /"intent":"research"/);
  assert.match(overview.prompt, /最小验证对照/);
  const full = overview.supplemental.start();
  const directory = full.call('get_direction_overview', { direction: 1 });
  assert.deepEqual(directory.sections.map(item => item.title), ['技术演进', '评测条件', '开放问题']);
  const chapter = full.call('get_direction_overview', { direction: 1, section: 3 }, item => declared.push(item));
  assert.match(chapter.body, /跨域迁移/);
  assert.equal(chapter.path, undefined);
  assert.equal(declared.at(-1).path, directionIndex);

  const selection = await buildChatTurn(deps, { type: 'general' }, '看看所选文字',
    [{ type: 'selection', path: 'secret.pdf', page: 3, text: '选中的一句话' }]);
  assert.equal(selection.supplemental, null);
  const pdf = createEvidenceAccess({ papers: [], initialPaths: [], directions: [], edges: [], firstId: 4,
    pdfPages: [{ kind: 'pdf', path: 'authorized.pdf', page: 3, title: '合成论文', body: '授权页面文字' }] }).start();
  assert.throws(() => pdf.call('read_pdf_page', { pdfPage: 2 }), /页面未获得本轮授权/);
  assert.throws(() => pdf.call('read_pdf_page', { pdfPage: 1, page: 4, path: 'other.pdf' }), /补读参数无效/);
  const page = pdf.call('read_pdf_page', { pdfPage: 1 }, item => declared.push(item));
  assert.deepEqual([page.id, page.page, page.path, page.body], [4, 3, undefined, '授权页面文字']);
  assert.equal(declared.at(-1).path, 'authorized.pdf');

  const access = createEvidenceAccess({ papers: [{ path: source, title: '甲', blocks: Array.from({ length: 7 }, (_, index) =>
    ({ section: `公开章 ${index}`, body: '正文资料' })) }], initialPaths: [source], directions: [], pdfPages: [], edges: [], firstId: 1 });
  const limited = access.start();
  for (let section = 1; section <= 6; section++) assert.equal(limited.call('read_paper_section', { paper: 1, section }, () => {}).id, section);
  assert.throws(() => limited.call('read_paper_section', { paper: 1, section: 7 }, () => {}), /最多补读六处/);
  assert.equal(access.start().call('read_paper_section', { paper: 1, section: 7 }, () => {}).id, 1);
});

test('the current paper finds a cold-start chapter for natural-language synonyms and can read it without expanded permission', async () => {
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const fake = 'papers/coldstart.md', outside = 'papers/outside.md';
  const state = { index: { nodes: new Map([[fake, { kind: 'paper', path: fake, basename: 'coldstart', title: '虚构论文' }],
    [outside, { kind: 'paper', path: outside, basename: 'outside', title: '未加入的论文' }]]), edges: [] }, records: [
    { path: fake, content: '## 整体综述\n\n摘要解释四位编号。\n\n## 论文细节\n\n' +
      ['背景', '编码结构', '训练方法', '序列生成', '超参数', '评测', '候选预处理'].map(label => `### ${label}\n\n论述编号、历史序列、量化码与字典。`).join('\n\n') +
      '\n\n### 冷启动为什么需要候选构造\n\n匹配两位共享前缀，用 RHO-NOVELTY 控制入列比例。\n\n## 阅读随记\n\nPRIVATE-COLDSTART' },
    { path: outside, content: '## 整体综述\n\n未加入的公开记录。' },
  ] };
  const service = { snapshot: async () => state, paperDomains: () => [], directions: () => [] };
  const p = await buildChatTurn({ service, vault: {}, parseFrontmatter: () => ({}) }, { type: 'paper', path: fake, title: '虚构论文', section: '整体综述' },
    '四位 ID 是怎样编码的？没交互的新品能进入推荐列表吗？');
  assert.match(p.prompt, /RHO-NOVELTY/);
  assert.doesNotMatch(p.prompt, /PRIVATE-COLDSTART|未加入的公开记录/);
  assert.equal(p.supplemental, null);
  const reader = p.automatic.start();
  const outline = reader.call('get_paper_outline', { paper: 1 });
  assert.equal(outline.length, 9);
  assert.equal(reader.call('read_paper_section', { paper: 1, section: 9 }, () => {}).body, '匹配两位共享前缀，用 RHO-NOVELTY 控制入列比例。');
  assert.throws(() => reader.call('get_paper_outline', { paper: 2 }), /不在本轮授权范围/);
  const pdfSelection = await buildChatTurn({ service, vault: {}, parseFrontmatter: () => ({}) },
    { type: 'pdf', pdf: 'current.pdf', page: 2, selectionPage: 3, selection: '选中的一行', title: '当前 PDF' }, '解释选中文字');
  assert.equal(pdfSelection.sources[0].page, 3);
  assert.equal(pdfSelection.automatic, null);
});

test('PDF evidence finds a late table in a separate column, preserves whole rows and can reread another region', () => {
  const { selectPdfExcerpt } = require('../src/ai/pdf-reading.js');
  const { createEvidenceAccess } = require('../src/ai/evidence-reader.js');
  const filler = Array.from({ length: 80 }, () => 'Page introduction repeats unrelated observations about the first experiment.');
  const column = right => 'This sentence is in the other column and must stay out.'.padEnd(76) + right;
  const rows = Array.from({ length: 5 }, (_, index) => `(${index}) Variant ${index}     0.205${index}     0.179${index}      0.261${index}    0.233${index}`);
  const text = ['Table 1: Summary.', 'Model                  R@10     N@10', 'Public                 0.1234   0.2345', '',
    ...filler, column('      Table 2: Detailed evaluation.'), column('                 Trail              Cove'),
    column('Variant          R@10      N@10          R@10      N@10'), ...rows.map(column),
    column('The discussion here is separate from the table.'), '          Other method formula: x = y                             (6)', 'TAIL-OF-PAGE-ONLY'].join('\n');
  const initial = selectPdfExcerpt(text, '表 2 的 (0) 到 (4) 有何结果？', 850);
  assert.equal(initial.locator.label, 'Table 2');
  assert.ok(initial.locator.startLine > 80);
  assert.equal(initial.truncated, true);
  assert.doesNotMatch(initial.body, /This sentence|Page introduction|0\.1234/);
  for (const row of rows) assert.ok(initial.body.includes(row));
  const condensed = selectPdfExcerpt(text, '只核对表 2 的 (4)', 205);
  assert.equal(condensed.incompleteTarget, true);
  assert.ok(condensed.body.includes(rows[4]));
  for (const line of condensed.body.split('\n').slice(3)) assert.ok(rows.includes(line.trim()), line);
  const access = createEvidenceAccess({ papers: [], initialPaths: [], directions: [], edges: [], firstId: 2,
    pdfPages: [{ path: 'fixture.pdf', kind: 'pdf', title: '合成页', page: 6, body: text }] });
  const reader = access.start();
  assert.match(reader.call('read_pdf_page', { pdfPage: 1, query: 'Table 1' }, () => {}).body, /0\.1234/);
  assert.match(reader.call('read_pdf_page', { pdfPage: 1, query: 'TAIL-OF-PAGE-ONLY' }, () => {}).body, /TAIL-OF-PAGE-ONLY/);
  assert.equal(reader.call('read_pdf_page', { pdfPage: 1, query: '公式 6' }, () => {}).locator.anchor, '(6)');
  assert.throws(() => reader.call('read_pdf_page', { pdfPage: 1, startLine: 999 }, () => {}), /超出已授权页面/);
  assert.throws(() => reader.call('read_pdf_page', { pdfPage: 2, query: 'Table 2' }, () => {}), /页面未获得本轮授权/);
});

test('citation evidence flags unsupported numbers in prose and respects tables, derived metrics and code', () => {
  const { auditCitations } = require('../src/ai/citation-evidence.js');
  const evidence = new Map([[1, { id: 1, body: 'Recall 为 18.0%，从 100 个候选中选择，延迟 3 ms。' }],
    [2, { id: 2, body: 'Recall 为 13%，全库 10 万候选。' }]]);
  assert.deepEqual(auditCitations('18% [1]。相对提升 38.5% [1][2]。延迟 3 毫秒 [1]。', evidence), []);
  const warn = auditCitations('潮汐结果 24% [1](#pnx-source-1)。\n\n| 指标 | 结果 |\n|---|---|\n| Recall | 13% [2] |', evidence);
  assert.deepEqual(warn.map(item => [item.ids, item.numbers]), [[[1], ['24%']]]);
  assert.deepEqual(auditCitations('A 为 13% [1]，B 为 18% [2]。', evidence).map(item => item.ids), [[1], [2]]);
  assert.deepEqual(auditCitations('库中报道了 24% [1][2]。', evidence).map(item => item.ids), [[1, 2]]);
  assert.deepEqual(auditCitations('`24% [1]`', evidence), []);
  const counts = new Map([[1, { id: 1, body: '候选数从200扩到800，未设时间限制。' }]]);
  assert.deepEqual(auditCitations('共 800 个候选[1]', counts), []);
  assert.equal(auditCitations('共 801 个候选[1]', counts).length, 1);
  assert.equal(auditCitations('延迟 800 ms[1]', counts).length, 1);
  const variants = new Map([[1, { id: 1, body: 'R@10 基线 1.16%，完整方案 2.30%；去掉共享模块后为 2.35%。' }]]);
  assert.deepEqual(auditCitations('R@10 去掉共享模块后为 2.35%[1]', variants), []);
  assert.equal(auditCitations('R@10 去掉共享模块后为 2.36%[1]', variants).length, 1);
  assert.equal(auditCitations('NDCG@10 为 2.35%[1]', variants).length, 1);
  const table = new Map([[3, { id: 3, body: '                       Trail                  Cove\n' +
    'Variant               R@10      N@10         R@10      N@10\n' +
    'BASE                  0.2058    0.1797       0.1610    0.1331\n' +
    'NEW-BASE              0.2122    0.1831       0.1672    0.1364' }]]);
  assert.deepEqual(auditCitations('Trail 上 NEW-BASE 的 Recall@10 为 21.22%。[3]', table), []);
  assert.deepEqual(auditCitations('Trail 上 NEW-BASE 的 Recall@10 从 0.2058 到 0.2122（+0.0064）。[3]', new Map([[3, { id: 3, body: 'Recall@10 为 0.2058 到 0.2122。' }]])), []);
  for (const reply of ['Trail 上 NEW-BASE 的 R@10 是 0.2058。[3]', 'Cove 上 NEW-BASE 的 R@10 是 0.2122。[3]',
    '| 变体 | R@10 | N@10 | 来源 |\n|---|---|---|---|\n| NEW-BASE | 0.9999 | 0.1831 | [3] |']) assert.equal(auditCitations(reply, table).length, 1, reply);
  for (const metric of ['Recall@20', 'NDCG@5', 'HR@10', 'MRR', 'AUC', 'Accuracy', 'F1'])
    assert.equal(auditCitations(`${metric} 为 0.9999。[1]`, evidence).length, 1, metric);
});

test('saving AI replies resolves verified note citations and requires a fresh append preview', async () => {
  const f = await ready();
  await f.plugin.onload();
  const original = f.contents.get(source);
  f.contents.set(target, f.contents.get(target) + '\n## 实验结果\n\n结果。\n');
  const modal = f.plugin.saveAiReply({ context: { type: 'paper', title: '论文 A', path: source },
    reply: '查找结论 [1](#pnx-source-1)，并排引用 [99][1]。', sources: [{ id: 1, path: target, section: '实验结果' },
      { id: 2, path: source, section: '论文细节' }] });
  await modal.opened;
  await click(modal, '预览修改');
  assert.equal(f.contents.get(source), original);
  assert.match(textOf(modal.contentEl), /无法验证的引用：\[99\]/);
  f.contents.set(source, original + '\n外部编辑。\n');
  await click(modal, '保存');
  assert.match(textOf(modal.contentEl), /笔记已修改/);
  assert.doesNotMatch(f.contents.get(source), /AI 对话摘录/);
  await click(modal, '预览修改');
  await click(modal, '保存');
  assert.match(f.contents.get(source), /外部编辑/);
  assert.ok(f.contents.get(source).includes(`[[${target}#实验结果]]`));
  assert.doesNotMatch(f.contents.get(source), /\[99\]|\[2\] \[\[/);
  assert.match(f.contents.get(source), /AI 对话摘录/);

  const fake = { addClass() {}, innerHTML: '' };
  const { renderChatMarkdown } = require('../src/ai/chat-markdown.js');
  renderChatMarkdown(fake, 'Inline $s=q^T d$. [1]\n\n$$\n\\begin{aligned}a&=b\\\\ b&=c\\end{aligned}\\tag{1}\n$$', {});
  assert.match(fake.innerHTML, /data-display="false">s=q\^T d/);
  assert.match(fake.innerHTML, /data-display="true">.*\\tag\{1\}/);
  assert.match(fake.innerHTML, /<span class="pnx-chat-reference-number">\[1\]<\/span>/);
  renderChatMarkdown(fake, '| 变体 | R@10 |\n|---|---|\n| A | 0.1122 |', {});
  assert.match(fake.innerHTML, /<td class="pnx-chat-number-cell">0\.1122<\/td>/);
});

test('AI attachments, previews, and historic citations show evidence in place without opening files', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), ask: () => assert.fail('Inspecting evidence must not send the question'), close() {} });
  const pdfPath = target.replace(/\.md$/, '.pdf');
  await f.app.vault.createBinary(pdfPath, Buffer.from('local PDF fixture'));
  const quote = '这一组消融使用独立的验证设置';
  f.contents.set(target, f.contents.get(target) + `\n## 消融设置\n\n${quote}。\n`);
  await f.plugin.activateLibrary('papers', { scope: directionIndex });
  const leaf = f.app.workspace.activeLeaf;
  const chat = await f.plugin.revealAiChat();
  const focusedLeaf = f.app.workspace.activeLeaf;
  const session = chat.session;
  chat.input.value = '这项消融如何设置？';
  chat.input.events.input();
  session.attachments.push({ type: 'selection', path: target, title: '笔记选区', text: quote },
    { type: 'pdf', path: target, pdf: pdfPath, page: 3, title: '论文 B', label: 'PDF 第 3 页' });
  chat.updateContextControls();

  f.app.workspace.openLinkText = async () => assert.fail('Evidence inspection must not open a file');
  assert.deepEqual(chat.attachmentBar.querySelectorAll('button').map(button => button.getAttribute('aria-label')),
    ['移除 笔记选区', '移除 PDF 第 3 页']);

  const citation = { id: 1, path: target, title: '论文 B', section: '消融设置', body: quote };
  f.plugin.buildAiTurn = async () => ({ preview: [citation] });
  await click(chat, '查看本轮资料');
  const preview = openedModals.at(-1);
  await preview.opened;
  assert.match(textOf(preview.contentEl), /\[1\] 论文 B · 消融设置/);
  assert.match(textOf(preview.contentEl), new RegExp(quote));
  assert.deepEqual(preview.contentEl.querySelectorAll('button').map(button => button.textContent), ['发送']);
  await preview.close();
  await click(chat, '移除 PDF 第 3 页');
  assert.equal(session.attachments.length, 1);
  assert.equal(chat.input.value, '这项消融如何设置？');
  assert.equal(chat.session.turns.length, 0);
  session.turns.push({ done: true, context: chat.context, question: '消融如何设置？', reply: '见实验设置 [1](#pnx-source-1)。',
    sources: [citation], evidence: new Map([[1, citation]]) });
  chat.renderTurns();
  const references = chat.log.querySelector('.pnx-chat-references');
  assert.doesNotMatch(textOf(chat.log), new RegExp(quote));
  references.open = true;
  references.events.toggle();
  assert.match(textOf(chat.log), /\[1\] 消融设置/);
  const excerpt = references.querySelector('.pnx-chat-evidence');
  assert.doesNotMatch(textOf(chat.log), new RegExp(quote));
  excerpt.open = true;
  excerpt.events.toggle();
  assert.match(textOf(chat.log), new RegExp(quote));
  excerpt.open = false;
  excerpt.events.toggle();
  assert.doesNotMatch(textOf(chat.log), new RegExp(quote));
  const { renderChatMarkdown, citationIds } = require('../src/ai/chat-markdown.js');
  const rendered = { addClass() {}, innerHTML: '' };
  const reply = '旧引用 [1](#pnx-source-1)，新引用 [2]，本地链接 [笔记](papers/a.md)，外部链接 [主页](https://example.org)。';
  renderChatMarkdown(rendered, reply, {});
  assert.doesNotMatch(rendered.innerHTML, /href="(?:#pnx-source-1|papers\/a.md)"/);
  assert.match(rendered.innerHTML, /href="https:\/\/example.org"/);
  assert.deepEqual([...citationIds(reply)], [1, 2]);
  assert.equal(f.app.workspace.activeLeaf, focusedLeaf);
  assert.equal(f.plugin.aiContentLeaf, leaf);
  assert.equal(chat.session, session);
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('AI turns propose reviewed note edits and grant PDF search only for the confirmed turn', async () => {
  const f = await ready();
  await f.plugin.onload();
  const { plugin, app, contents } = f;
  const filename = source.split('/').pop().replace(/\.md$/, '.pdf');
  const pdf = source.replace(/\.md$/, '.pdf');
  await app.vault.createBinary(pdf, Buffer.from('local PDF fixture'));
  const original = `---\ntitle: 'a'\nyear: 2026\npdf: ${filename}\nreading: 未读\nuses: ['[[b]]']\ntags: [test]\n---\n> [!note] 原文 PDF：[[${filename}]]\n\n## 整体综述\n太简略的正文。\n\n## 论文细节\n旧细节。\n\n## 阅读随记\n这是我的个人随记。\n\n## 路径\n[[【索引】test]]\n`;
  contents.set(source, original);
  const chapter = 'Table 2. Recall was 28% under full-catalog evaluation.';
  const requests = [];
  plugin.aiConnectionVersion = async () => 1;
  plugin.readAiFullPdf = async grant => {
    assert.equal(grant.path, pdf);
    return { path: pdf, title: '论文 A', pageCount: 12, search: () => [7], read: page => page === 7 ? chapter : '' };
  };
  plugin.createAiClient = () => ({
    listModels: async () => ({ models: [] }), close() {},
    ask: async (prompt, _text, opts) => {
      requests.push(prompt);
      assert.doesNotMatch(prompt, /这是我的个人随记|uses:/);
      assert.equal(contents.get(source), original);
      if (requests.length === 2) {
        assert.throws(() => opts.onTool('search_authorized_pdf', { query: 'Recall' }), /未获准/);
        assert.throws(() => opts.onTool('propose_note_edits', { edits: [] }), /未授权/);
        return { text: '正常问答。' };
      }
      assert.deepEqual(opts.onTool('search_authorized_pdf', { query: 'Recall' }), { pages: [7] });
      const evidence = opts.onTool('read_authorized_pdf', { page: 7, query: 'Table 2' });
      assert.match(evidence.body, /full-catalog/);
      assert.throws(() => opts.onTool('propose_note_edits', { edits: [{ target: 3, content: '意外目标', sources: [evidence.id] }] }), /本轮提供/);
      assert.throws(() => opts.onTool('propose_note_edits', { edits: [{ target: 1, content: '## 路径\n改导航', sources: [evidence.id] }] }), /只提交/);
      opts.onTool('propose_note_edits', { edits: [{ target: 1, content: `报告使用全库评估，Recall 为 28% [${evidence.id}]。`, sources: [evidence.id] },
        { target: 2, content: '### 实验\n\n作者在全库条件下评估。', sources: [evidence.id] }] });
      return { text: '这里是模型原始回复。' };
    },
  });
  const chat = await plugin.revealAiChat({ type: 'paper', path: source, title: '论文 A' });
  chat.input.value = '总结一下这篇论文，更新一下当前的 note，太简略了。';
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(requests.length, 0, 'The PDF grant dialog opens before any model request');
  const grant = openedModals.at(-1);
  await grant.opened;
  await click(grant, '授权全文并发送');
  assert.equal(requests.length, 1);
  assert.match(requests[0], /search_authorized_pdf/);
  assert.equal(contents.get(source), original);
  await click(chat, '查看修改');
  const { view } = app.workspace.getLeavesOfType('pinakes-ai-edit')[0];
  const native = app.workspace.getLeaf('tab');
  await native.openFile(app.vault.getAbstractFileByPath(source));
  native.view.editor = { getValue: () => original + '\n尚未保存' };
  await click(view, '应用修改');
  assert.match(view.status.textContent, /编辑器有不同/);
  assert.equal(contents.get(source), original);
  native.view.editor = null;
  await click(view, '应用修改');
  const applied = contents.get(source);
  assert.match(applied, /Recall 为 28%/);
  assert.match(applied, /#page=7\|/);
  assert.ok(applied.startsWith(original.split('## 整体综述')[0]));
  assert.ok(applied.endsWith(original.slice(original.indexOf('## 阅读随记'))));
  assert.equal(await app.vault.adapter.read(view.edit.backup), original);
  contents.set(source, applied + '\n用户后来添加的内容。');
  await click(view, '撤销修改');
  assert.match(view.status.textContent, /无法安全撤销/);
  assert.match(contents.get(source), /用户后来添加/);
  contents.set(source, applied);
  await click(view, '撤销修改');
  assert.equal(contents.get(source), original);
  chat.input.value = '解释一下结果';
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(requests.length, 2);
  chat.onClose();
  plugin.chatSessions.close();
});

test('AI chat previews removing generated evidence while preserving inline citations and other Markdown', async () => {
  const f = await ready();
  await f.plugin.onload();
  const { plugin, app, contents } = f;
  const original = [
    '---', 'kind: paper', 'title: 测试论文', '---', '',
    '## 整体综述', '', '保留正文 [18]。', '', '依据 [18] 旧来源', '',
    '另一段 [19]。', '', '依据 [19] 另一个旧来源', '',
    '## 论文细节', '', '保留实验 [27]。', '', '```text', '依据 [2] 代码示例', '```', '', '依据 [27] 实验来源', '',
    '## 阅读随记', '', '依据 [42] 私人记录', '',
  ].join('\r\n');
  const expected = original.replace(/依据 \[(?:18|19|27)\] [^\r\n]+\r\n\r\n/g, '');
  contents.set(source, original);
  plugin.aiConnectionVersion = async () => 1;
  plugin.createAiClient = () => ({ close() {}, listModels: async () => ({ models: [] }), ask: () => assert.fail('Local cleanup should not call the model') });
  plugin.setAiContext({ type: 'paper', path: source, title: '测试论文' });
  const chat = await plugin.revealAiChat();
  chat.input.value = '帮我删除文档里的依据';
  chat.input.events.input();
  await click(chat, '发送');
  assert.equal(chat.session.turns.at(-1).edit.next, expected);
  assert.equal(contents.get(source), original);
  await click(chat, '查看修改');
  const { view } = app.workspace.getLeavesOfType('pinakes-ai-edit')[0];
  await click(view, '应用修改');
  assert.equal(contents.get(source), expected);
  await click(view, '撤销修改');
  assert.equal(contents.get(source), original);
  chat.onClose();
  plugin.chatSessions.close();
});

test('AI edit plans bound selected paragraphs, preserve personal subsections, and read the current PDF page by default', async () => {
  const { noteEditPlan, buildNoteChange, wantsNoteEdit } = require('../src/ai/note-edits.js');
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const f = await ready();
  const file = f.app.vault.getAbstractFileByPath(source);
  const context = { type: 'paper', path: source, title: '论文 A' };
  const { wantsFullPaper } = require('../src/ai/note-edits.js');
  assert.equal(wantsFullPaper('帮我总结一下这篇论文'), true);
  assert.equal(wantsFullPaper('仅依据可见笔记，总结这篇论文'), false);
  assert.equal(wantsNoteEdit(context, '把讨论整合到当前笔记的论文细节'), true);
  assert.equal(wantsNoteEdit(context, '不要整合到当前笔记，先讨论'), false);
  assert.equal(wantsNoteEdit(context, '解释之前整合进的笔记'), false);
  assert.equal(wantsFullPaper('只看摘要，总结这篇论文'), false);
  assert.equal(wantsFullPaper('总结这篇论文的第二节'), false);
  assert.equal(wantsNoteEdit({ type: 'topic' }, '结合专题已经写到的内容，每轮只问一个关键问题'), false);
  assert.equal(wantsNoteEdit(context, '解释一下笔记里之前补充的实验'), false);
  assert.equal(wantsNoteEdit(context, '把刚才的解释写到论文细节'), true);
  assert.equal(wantsNoteEdit(context, '把刚才的纠错整理进笔记'), true);
  assert.equal(wantsNoteEdit(context, '先别写回笔记'), false);
  assert.equal(wantsNoteEdit(context, '不要修改笔记，先解释结果'), false);
  assert.equal(wantsNoteEdit(context, '不要删除文档里的依据'), false);
  assert.equal(wantsNoteEdit({ ...context, selection: '原方法。' }, '这段写得不好，结合原文重新写一下'), true);
  const markdown = '## 整体综述\r\n简述。\r\n\r\n## 论文细节\r\n原方法。\r\n\r\n### 我的章节\r\n其他内容。\r\n\r\n### 个人理解\r\n保留私人的判断。\r\n\r\n## 路径\r\n[[方向]]\r\n';
  const evidence = new Map([[1, { title: '论文 A', body: '核对后的方法', path: source, section: '整体综述' }]]);
  const edit = noteEditPlan({ ...context, selection: '原方法。' }, '请改写这段', file, markdown);
  const updated = buildNoteChange(edit, { edits: [{ target: 1, content: '新方法 [1]。', sources: [1] }] }, evidence).next;
  assert.match(updated, /新方法/);
  assert.ok(updated.endsWith(markdown.slice(markdown.indexOf('### 我的章节'))));
  assert.doesNotMatch(updated, /(?<!\r)\n/);
  const whole = noteEditPlan(context, '重写论文细节', file, markdown);
  assert.ok(buildNoteChange(whole, { edits: [{ target: 1, content: '改写细节。', sources: [1] }] }, evidence).next.includes('保留私人的判断。'));
  const cited = '## 整体综述\n现有实验 [27]。\n\n依据 [27] 旧来源\n';
  const citedPlan = noteEditPlan(context, '删除整体综述的依据', file, cited);
  const simplify = content => buildNoteChange(citedPlan, { edits: [{ target: 1, content, sources: [] }] }, evidence);
  assert.equal(simplify('现有实验 [27]。').next, '## 整体综述\n\n现有实验 [27]。\n\n');
  assert.throws(() => simplify('新增结论 [27]。'), /未登记的本轮编号 \[27\]/);
  assert.throws(() => simplify('现有实验 [27]。另一个结论 [88]。'), /未登记的本轮编号 \[88\]/);
  assert.throws(() => noteEditPlan({ ...context, selection: '原方法。' }, '改写这段', file, markdown + '原方法。'), /唯一/);

  const read = [];
  const page = { ...context, type: 'pdf', pdf: 'current.pdf', page: 2 };
  const result = await buildChatTurn({ service: createService(f), vault: f.app.vault, parseFrontmatter: model.parseFrontmatter,
    readPdfPage: async (_, path, number) => { read.push([path, number]); return '来自当前 PDF 页面上的原始证据。'; } }, page, '解释当前页');
  assert.deepEqual(read, [['current.pdf', 2]]);
  assert.ok(result.preview.some(item => item.page === 2 && item.body.includes('原始证据')));
  assert.throws(() => result.automatic.start().call('read_authorized_pdf', { page: 3 }, () => {}), /未获准/);
});

test('Repeated excerpts use only identical live passages and retain current citation IDs', async () => {
  const { threadEvidence } = require('../src/ai/thread-evidence.js');
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const records = [{ path: source, content: '## 整体综述\n已确认的结论。\n## 论文细节\n详细实验条件。' }];
  const index = { nodes: new Map([[source, { path: source, title: 'A', kind: 'paper', basename: 'A' }]]), edges: [] };
  const service = { snapshot: async () => ({ records, index }), paperDomains: () => [], directions: () => [] };
  const context = { type: 'paper', path: source, title: 'A' };
  const build = overrides => buildChatTurn({ service, parseFrontmatter: () => ({}) }, { ...context, ...overrides }, '继续讨论实验');
  const request = await build();
  const prepare = threadEvidence(request, '技能目录正文', '可补读');
  const first = prepare();
  assert.equal(first.text, null);
  assert.doesNotMatch(JSON.stringify(first.state), /详细实验条件|已确认的结论/);
  const reverse = request.preview.slice().reverse().map((entry, i) => ({ ...entry, id: i + 1 }));
  const next = threadEvidence({ ...request, preview: reverse }, '技能目录正文', '可补读');
  const second = next(first.state);
  assert.match(second.text, /"id":1,.*"priorId":2/);
  assert.doesNotMatch(second.text, /详细实验条件|已确认的结论|技能目录正文/);
  assert.match(next.standalone(), /详细实验条件/);
  assert.doesNotMatch(next.standalone(), /priorId/);
  let state = second.state;
  for (let i = 0; i < 3; i++) state = next(state).state;
  assert.equal(next(state).text, null);
  assert.equal(threadEvidence(await build({ selection: '已确认的结论。' }), '', ''), undefined);
  records[0].content += '更正之前的说法。';
  assert.equal(threadEvidence(await build(), '', '')(first.state).text, null);
});

test('Wiki bibliography lookup uses only declared paper edges and respects filters', async () => {
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const nodes = new Map([source, target, 'other', 'private'].map(path => [path,
    { path, title: path === target ? '已记录论文' : path, basename: path, kind: path === 'private' ? 'idea' : 'paper' }]));
  const edges = [{ src: target, dst: source, type: 'uses' }, { src: source, dst: 'other', type: 'body' },
    { src: source, dst: 'private', type: 'extends' }];
  const records = [{ path: source, content: '## 整体综述\n来源正文。' }];
  const service = { snapshot: async () => ({ index: { nodes, edges }, records }), paperDomains: () => [], directions: () => [] };
  const ask = (overrides, text = 'Wiki 中有哪些复用关系？') => buildChatTurn({ service, parseFrontmatter: () => ({}) },
    { type: 'paper', path: source, title: 'A', ...overrides }, text);
  const result = await ask();
  assert.equal(result.relationsOnly, true);
  assert.match(result.prompt, /已记录论文 uses 当前论文/);
  assert.doesNotMatch(result.prompt, /来源正文|other|private/);
  assert.doesNotMatch((await ask({ filtered: true, paths: [source] })).prompt, /已记录论文/);
  assert.match((await ask({}, '分析 Wiki 中哪些复用关系影响实验？')).prompt, /来源正文/);
});

test('Codex app-server streams replies, interrupts turns, and keeps a read-only session', async () => {
  const { EventEmitter } = require('node:events');
  const { PassThrough } = require('node:stream');
  const readline = require('node:readline');
  const { createCodexChat, codexConfigVersion } = require('../src/codex-chat.js');
  const { mkdtemp, writeFile, rm } = require('node:fs/promises');
  const { join } = require('node:path');
  const directory = await mkdtemp(join(require('node:os').tmpdir(), 'pinakes-ai-profile-'));
  const originalVersion = await codexConfigVersion(directory);
  await writeFile(join(directory, 'config.toml'), 'model_provider = "cc-switch-test"\n');
  assert.notEqual(await codexConfigVersion(directory), originalVersion);
  const configuredVersion = await codexConfigVersion(directory);
  await writeFile(join(directory, 'auth.json'), 'fixture');
  assert.equal(await codexConfigVersion(directory), configuredVersion);
  const calls = [];
  const mocked = (executable, args, options) => {
    assert.ok(executable.endsWith('codex') || executable.endsWith('codex.exe'));
    assert.equal(args[0], 'app-server');
    assert.equal(options.shell, false);
    assert.equal(options.env.CODEX_HOME, directory);
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(), exitCode: null,
      kill() { this.exitCode = 0; this.stdin.end(); this.stdout.end(); this.stderr.end(); this.emit('close'); },
    });
    const write = message => child.stdout.write(JSON.stringify(message) + '\n');
    const notify = (method, params) => write({ method, params: { threadId: 't', ...params } });
    let hangAfterInterrupt = false;
    readline.createInterface({ input: child.stdin }).on('line', line => {
      const { id, method, params, result } = JSON.parse(line);
      if (id === 'supplement') {
        calls.push({ method: 'tool-result', result });
        notify('turn/completed', { turn: { id: 'reply', status: 'completed', items: [{ id: 'text', type: 'agentMessage', text: '已核对' }] } });
        return;
      }
      calls.push({ method, params });
      if (method === 'initialized') return;
      if (method === 'thread/start') {
        write({ id, result: { thread: { id: 't' }, model: 'test-model', modelProvider: 'cc-switch-test', reasoningEffort: 'medium' } });
      } else if (method === 'model/list') {
        assert.equal(params.modelProvider, 'cc-switch-test');
        write({ id, result: params.cursor ? { data: [{ model: 'fast', displayName: 'Fast', inputModalities: ['text'],
          supportedReasoningEfforts: [{ reasoningEffort: 'low' }], defaultReasoningEffort: 'low' }] } :
          { data: [{ model: 'image-only', inputModalities: ['image'] }], nextCursor: 'next' } });
      } else if (method === 'turn/start') {
        hangAfterInterrupt = params.input[0].text === 'hang';
        const stop = params.input[0].text === 'stop' || hangAfterInterrupt;
        const turn = { id: stop ? 'interruptible' : 'reply', status: 'inProgress' };
        write({ id, result: { turn } });
        notify('turn/started', { turn });
        if (params.input[0].text.startsWith('meter')) {
          const n = Number(params.input[0].text.slice(-1));
          notify('thread/tokenUsage/updated', { turnId: turn.id, tokenUsage: { total: {
            inputTokens: 20 * n, cachedInputTokens: 8 * n, outputTokens: 3 * n,
          } } });
        }
        if (params.input[0].text === 'commentary-phases') {
          const commentary = { id: 'progress', type: 'agentMessage', phase: 'commentary', text: '' };
          const answer = { id: 'answer', type: 'agentMessage', phase: 'final_answer', text: '' };
          notify('item/started', { turnId: turn.id, item: commentary });
          notify('item/agentMessage/delta', { turnId: turn.id, itemId: commentary.id, delta: '我会补读并核对' });
          commentary.text = '我会补读并核对。';
          notify('item/completed', { turnId: turn.id, item: commentary });
          notify('item/started', { turnId: turn.id, item: answer });
          notify('item/agentMessage/delta', { turnId: turn.id, itemId: answer.id, delta: '最终回答' });
          answer.text = '最终回答。';
          notify('item/completed', { turnId: turn.id, item: answer });
          notify('turn/completed', { turn: { ...turn, status: 'completed', items: [commentary, answer] } });
          return;
        }
        if (['tool', 'tool-unapproved', 'tool-wrong-turn'].includes(params.input[0].text)) {
          write({ id: 'supplement', method: 'item/tool/call', params: { threadId: 't', turnId: params.input[0].text === 'tool-wrong-turn' ? 'other' : turn.id,
            tool: 'read_paper_section', arguments: { paper: 1, section: 2 } } });
          return;
        }
        notify('item/agentMessage/delta', { turnId: turn.id, itemId: 'text', delta: '你' });
        if (!stop) {
          notify('item/agentMessage/delta', { turnId: turn.id, itemId: 'text', delta: '好' });
          notify('turn/completed', { turn: { ...turn, status: 'completed' } });
        }
      } else if (method === 'turn/interrupt') {
        write({ id, result: {} });
        if (!hangAfterInterrupt) notify('turn/completed', { turn: { id: params.turnId, status: 'interrupted' } });
      } else write({ id, result: {} });
    });
    return child;
  };
  const chat = createCodexChat({ model: 'test-model', directory, stopTimeoutMs: 35 }, mocked);
  const chunks = [];
  try {
    assert.deepEqual(await chat.listModels(), { defaultModel: 'test-model', defaultEffort: 'medium',
      models: [{ id: 'fast', label: 'Fast', efforts: ['low'], defaultEffort: 'low' }] });
    assert.equal((await chat.ask('hello', text => chunks.push(text))).text, '你好');
    assert.equal((await chat.ask('follow-up', undefined, { model: 'fast', effort: 'low' })).text, '你好');
    assert.deepEqual(calls.filter(call => call.method === 'turn/start').map(call => [call.params.threadId, call.params.model, call.params.effort]),
      [['t', 'test-model', 'medium'], ['t', 'fast', 'low']]);
    assert.deepEqual(chunks, ['你', '你好']);
    const prepareEvidence = previous => ({ text: previous ? 'meter2' : null, state: { seen: true } });
    for (const prompt of ['meter1', 'redundant body']) {
      const result = await chat.ask(prompt, undefined, { prepareEvidence });
      assert.deepEqual(result.usage, { input: 20, cached: 8, output: 3 });
    }
    assert.equal(calls.findLast(call => call.method === 'turn/start').params.input[0].text, 'meter2');
    const streamedAnswer = [];
    assert.equal((await chat.ask('commentary-phases', text => streamedAnswer.push(text))).text, '最终回答。');
    assert.deepEqual(streamedAnswer, ['最终回答', '最终回答。']);
    const stopped = await chat.ask('stop', () => { chat.interrupt(); });
    assert.deepEqual(stopped, { text: '你', interrupted: true });
    const thread = calls.find(call => call.method === 'thread/start');
    assert.equal(thread.params.model, 'test-model');
    assert.equal(thread.params.approvalPolicy, 'never');
    assert.equal(thread.params.sandbox, 'read-only');
    assert.equal(thread.params.ephemeral, true);
    assert.equal(calls[0].params.capabilities.experimentalApi, true);
    assert.deepEqual(thread.params.dynamicTools.map(tool => tool.name), ['search_papers', 'get_paper_outline', 'read_paper_section',
      'get_direction_overview', 'get_related_papers', 'read_pdf_page', 'get_pdf_outline', 'search_authorized_pdf', 'read_authorized_pdf',
      'view_pdf_page', 'propose_note_edits', 'load_skill']);
    const onTool = (tool, args) => { assert.equal(tool, 'read_paper_section'); assert.deepEqual(args, { paper: 1, section: 2 }); return { id: 7, body: '公开摘录' }; };
    assert.equal((await chat.ask('tool', undefined, { onTool })).text, '已核对');
    assert.equal((await chat.ask('tool-unapproved')).text, '已核对');
    assert.equal((await chat.ask('tool-wrong-turn', undefined, { onTool })).text, '已核对');
    const toolResults = calls.filter(call => call.method === 'tool-result').map(call => call.result);
    assert.deepEqual(toolResults.map(result => result.success), [true, false, false]);
    assert.match(toolResults[0].contentItems[0].text, /公开摘录/);
    assert.equal(calls.filter(call => call.method === 'thread/start').length, 1);
    assert.deepEqual(await chat.ask('hang', () => { chat.interrupt(); }), { text: '你', interrupted: true });
    assert.equal((await chat.ask('after reconnect')).text, '你好');
    assert.equal(calls.filter(call => call.method === 'thread/start').length, 2);
    const full = createCodexChat({ model: 'test-model', directory, fullAccessCwd: directory }, (file, args, options) => {
      assert.ok(args.includes('features.shell_tool=true'));
      return mocked(file, args, options);
    });
    try {
      assert.equal((await full.ask('full access')).text, '你好');
      const elevated = calls.findLast(call => call.method === 'thread/start').params;
      assert.equal(elevated.cwd, directory);
      assert.equal(elevated.approvalPolicy, 'never');
      assert.equal(elevated.sandbox, 'danger-full-access');
    } finally { full.close(); }
  } finally { chat.close(); await rm(directory, { recursive: true }); }
});

test('Batch PDF import previews without writing and skips duplicates while saving the remaining papers', async () => {
  const f = await ready();
  await f.plugin.onload();
  const makeFile = (name, id) => ({
    name, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45, id]).buffer,
  });
  const first = makeFile('2025 First batch paper.pdf', 49);
  const duplicate = makeFile('2025 Alternate name.pdf', 49);
  const unconfirmed = makeFile('Another batch experiment.pdf', 50);
  const invalid = makeFile('broken.txt', 51);
  const before = new Map(f.contents);
  const home = await f.plugin.activateHome();
  await click(home, '新建论文');
  const modal = openedModals.at(-1);
  await modal.opened;
  await click(modal, 'Test');
  const input = modal.contentEl.querySelectorAll('input').find(field => field.attributes.accept);
  input.files = [first, duplicate, unconfirmed, invalid];
  await input.events.change();
  assert.equal(openedModals.at(-1), modal);
  assert.deepEqual(f.contents, before);
  const save = modal.contentEl.querySelectorAll('button').find(button => button.textContent === '添加 3 篇论文');
  assert.equal(save.disabled, true, 'A missing year must be confirmed before writing');
  const year = modal.contentEl.querySelectorAll('input').find(field => field.getAttribute('aria-label') === unconfirmed.name + ' 的年份');
  year.value = '2026';
  year.events.input();
  await click(modal, '添加 3 篇论文');
  assert.match(textOf(modal.contentEl), /已添加 2 篇.*跳过 1 篇可能重复的论文/s);
  assert.match(textOf(modal.contentEl), /无法读取有效的 PDF/);
  const addedNotes = [...f.contents.keys()].filter(path => !before.has(path) && path.endsWith('.md'));
  assert.deepEqual(addedNotes.map(path => model.parseFrontmatter(f.contents.get(path)).year), ['2025', '2026']);
  const service = createService(f);
  assert.deepEqual(await service.pendingOperations(), []);
  assert.match(f.contents.get(directionIndex), /Another batch experiment/);
});

test('Entering a new classification survives picking multiple PDFs in the same form', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  await click(home, '新建论文');
  const modal = openedModals.at(-1);
  const fields = modal.contentEl.querySelectorAll('input');
  fields.find(field => field.getAttribute('aria-label') === '新大类别名称').value = 'Vision';
  fields.find(field => field.getAttribute('aria-label') === '新研究方向名称').value = 'Imaging';
  const input = fields.find(field => field.attributes.accept);
  input.files = ['2024 First Method.pdf', '2025 Second Method.pdf'].map((name, i) =>
    ({ name, arrayBuffer: async () => new Uint8Array([37, 80, 68, 70, 45, 50 + i]).buffer }));
  await input.events.change();
  assert.equal(openedModals.at(-1), modal);
  assert.equal(f.contents.size, 0);
  await click(modal, '添加 2 篇论文');
  const state = await createService(f).snapshot();
  const direction = state.index.nodes.get('papers/Vision-Imaging/【索引】Vision-Imaging.md');
  assert.equal(direction.children.length, 2);
  assert.equal(direction.parent, 'papers/【索引】Vision.md');
});

test('Import previews relocated DOI duplicates and requires explicit acknowledgment', async () => {
  const origin = await ready();
  const receiving = await ready();
  const doi = '10.1234/review-copy';
  const from = createService(origin);
  const to = createService(receiving);
  await from.importPaper({ ...payload, file: null, doi });
  const existing = await to.importPaper({ ...payload, file: null, doi, title: 'Same work at another path', slug: 'local-copy' });
  const { buffer } = await from.exportBundle({ outputPath: null, includeAiGuide: false });
  const preview = await to.previewBundleImport(buffer);
  assert.ok(preview.duplicates.some(entry => entry.path === importedPath &&
    entry.matches.some(match => match.path === existing.notePath && match.reasons.includes('DOI 相同'))));
  await assert.rejects(to.importBundle(buffer), /可能重复/);
  assert.ok(!receiving.contents.has(importedPath));
  await to.importBundle(buffer, { expectedPreview: preview.planKey, allowIdentityDuplicates: true });
  assert.ok(receiving.contents.has(importedPath));
});

test('Export streams a large local PDF and its ZIP can be read with the original digest', async () => {
  const { openZipReader, sha256 } = require('../src/library-bundle.js');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pinakes-stream-fixture-'));
  const f = await ready();
  f.app.vault.adapter.getBasePath = () => root;
  const file = source.replace(/\.md$/, '.pdf');
  await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
  const content = Buffer.alloc(6 * 1024 * 1024, 42);
  await fs.writeFile(path.join(root, file), content);
  const target = path.join(root, 'stream.pinakes.zip');
  const progress = [];
  await createService(f).exportBundle({ mode: 'full', outputPath: target, includeAiGuide: false,
    onProgress: item => progress.push(item) });
  const reader = await openZipReader(target);
  try {
    const archive = await reader.readBuffer(reader.get(file));
    assert.equal(sha256(archive), sha256(content));
    assert.ok(progress.some(item => item.current === file && item.bytesDone >= 4 * 1024 * 1024));
  } finally { await reader.close(); }
});

test('A standalone empty vault can open migration and restore a bundle from the file picker', async () => {
  const { buffer } = await createService(await ready()).exportBundle({ mode: 'notes', includeAiGuide: false, outputPath: null });
  const empty = fixture(true);
  const modal = empty.plugin.openLibraryAttachment({ importMode: true });
  await modal.opened;
  const input = modal.contentEl.querySelectorAll('input').find(node => node.getAttribute('type') === 'file');
  assert.ok(input);
  input.files = [{ arrayBuffer: async () => Uint8Array.from(buffer).buffer }];
  await input.events.change();
  await click(modal, modal.contentEl.querySelectorAll('button').find(button => /^导入 \d+ 项$/.test(button.textContent)).textContent);
  assert.ok(empty.contents.has(source));
  assert.ok(empty.contents.has(directionIndex));
  assert.match(textOf(modal.contentEl), /已导入 \d+ 项/);
});

test('Bundle export and import detect changes since the user reviewed the file scope', async () => {
  const src = await ready();
  const service = createService(src);
  const preview = await service.previewBundleExport({ mode: 'notes' });
  await src.app.vault.create('ordinary note.md', 'Existing Markdown can be previewed.');
  await assert.rejects(service.exportBundle({ mode: 'notes', expectedPaths: preview.paths, outputPath: null }), /文件范围已变化/);
  const { buffer } = await service.exportBundle({ mode: 'notes', outputPath: null });
  const dest = fixture(true);
  const targetService = createService(dest);
  const plan = await targetService.previewBundleImport(buffer);
  await dest.app.vault.create('ordinary note.md', 'New local edit');
  await assert.rejects(targetService.importBundle(buffer, { conflictPolicy: 'backup-and-replace', expectedPreview: plan.planKey }), /本地文件已变化/);
  assert.equal(dest.contents.get('ordinary note.md'), 'New local edit');
  assert.equal(dest.contents.size, 1);
});

test('ZIP entry with an incorrect declared size fails before anything is written', async () => {
  const { createZipWriter } = require('../src/library-bundle.js');
  const writer = await createZipWriter(null);
  await writer.addFile(source, Buffer.from('Synthetic article. '.repeat(100)));
  const { buffer } = await writer.finish();
  const centralDirectory = buffer.readUInt32LE(buffer.length - 22 + 16);
  assert.equal(buffer.readUInt16LE(centralDirectory + 10), 8);
  const actualSize = buffer.readUInt32LE(centralDirectory + 24);
  buffer.writeUInt32LE(actualSize - 1, centralDirectory + 24);
  const empty = fixture(true);
  await assert.rejects(createService(empty).importBundle(buffer), /导入未完成/);
  assert.ok(!empty.contents.has(source));
});

test('Topic and idea modes render card-first workspaces and support nested child pages', async () => {
  const f = fixture(true);
  await f.app.vault.create('【索引】研究总览.md', '# 研究总览\n\n## 大类别\n- [[【索引】深度调研专题总览]]\n- [[【索引】Ideas]]\n');
  await f.app.vault.create('deep-research/【索引】深度调研专题总览.md', '---\nkind: topic_library\ntitle: "【索引】深度调研专题总览"\n---\n');
  await f.app.vault.create('ideas/【索引】Ideas.md', '---\nkind: idea_library\ntitle: "【索引】Ideas"\n---\n');
  await f.app.vault.create('ideas/【idea】根想法.md', '---\nkind: idea\ntitle: "【idea】根想法"\nstage: 待做\n---\n\n这是根想法正文。\n');
  await f.app.vault.create('ideas/pkg-a/【索引】方案包A.md', '---\nkind: idea_package\ntitle: "【索引】方案包A"\nparent: "[[【idea】根想法]]"\n---\n\n方案包A 说明。\n');
  await f.app.vault.create('ideas/pkg-a/【idea】子想法1.md', '---\nkind: idea\ntitle: "【idea】子想法1"\nparent: "[[【索引】方案包A]]"\nstage: 在做\n---\n');
  await f.app.vault.create('ideas/【idea】独立想法.md', '---\nkind: idea\ntitle: "【idea】独立想法"\nstage: 待做\n---\n');
  await f.plugin.onload();

  const ideaView = await f.plugin.activateLibrary('idea');
  assert.equal(ideaView.navigation.visible, true);
  assert.equal(ideaView.navOpen, false);
  ideaView.researchDirectory.events.pointerenter({ pointerType: 'mouse' });
  assert.equal(ideaView.navOpen, true);
  assert.equal(ideaView.navigationToggle.visible, false);
  await ideaView.researchDirectory.click();
  assert.equal(ideaView.navPreview, false);
  await ideaView.researchDirectory.click();
  assert.equal(ideaView.navOpen, false);
  const treeTexts = el => el.querySelectorAll('button').map(b => b.children.map(c => c.textContent).join(' ') || b.textContent);
  const ideaTreeLabels = treeTexts(ideaView.tree);
  for (const label of ['根想法', '方案包A', '子想法1', '独立想法']) {
    assert.ok(ideaTreeLabels.some(t => t.includes(label)), `Missing tree item: ${label}`);
  }
  // Root overview shows only top-level active roots (not flat sub-experiments)
  assert.equal(ideaView.visibleEntries.length, 2);
  assert.ok(ideaView.visibleEntries.some(e => e.path === 'ideas/【idea】根想法.md'));
  assert.ok(!ideaView.visibleEntries.some(e => e.path === 'ideas/pkg-a/【idea】子想法1.md'));

  // Clicking root idea opens its inline Document Page with child package link
  await click({ contentEl: ideaView.list }, '进行中 1 项');
  assert.equal(ideaView.list.querySelector('.pnx-rw-disclosure-advancing').open, true);
  assert.match(textOf(ideaView.list.querySelector('.pnx-rw-active-list')), /在做.*子想法1/);
  assert.equal(ideaView.list.querySelector('.pnx-rw-todo-form').visible, false);
  await click({ contentEl: ideaView.list }, '＋ 待办');
  assert.equal(ideaView.list.querySelector('.pnx-rw-todo-form').visible, true);
  assert.match(ideaView.list.querySelector('.pnx-rw-disclosure-note').querySelector('.pnx-rw-body').rendered, /这是根想法正文/);
  const tree = ideaView.list.querySelector('.pnx-rw-document-tree');
  const branch = tree.querySelector('.pnx-rw-children');
  assert.ok(treeTexts(branch).some(label => label.trim() === '子想法1'));
  const fold = tree.querySelector('.pnx-rw-fold');
  await fold.click();
  assert.equal(branch.visible, false);
  await fold.click();
  assert.equal(branch.visible, true);
  assert.ok(!ideaView.list.querySelectorAll('button').some(b => b.textContent === '打开原文'));
  assert.ok(ideaView.list.querySelectorAll('button').some(b => b.textContent.includes('方案包A') || b.children.some(c => c.textContent.includes('方案包A'))));
  await click({ contentEl: ideaView.list }, '方案包A');
  assert.equal(ideaView.filters.scope, 'ideas/pkg-a/【索引】方案包A.md');
  assert.ok(ideaView.list.querySelectorAll('button').some(b => b.textContent.includes('子想法1') || b.children.some(c => c.textContent.includes('子想法1'))));
  await click({ contentEl: ideaView.list }, '返回研究想法');
  assert.ok(!ideaView.getState().filters.researchOverview);
  await ideaView.openResearchOverview();
  await click({ contentEl: ideaView.tree }, '打开索引');
  assert.equal(f.app.openedFile.path, 'ideas/【索引】Ideas.md');
  assert.ok(!ideaView.visibleEntries.some(e => e.title === '子想法1'));
  await click({ contentEl: ideaView.list }, '根想法');
  await click({ contentEl: ideaView.list }, '方案包A');
  await click({ contentEl: ideaView.list }, '子想法1');
  assert.equal(ideaView.filters.scope, 'ideas/pkg-a/【idea】子想法1.md');

  const service = createService(f);
  const nestedPkg = await service.createResearchNote('idea', '二级包', { parentPath: 'ideas/pkg-a/【索引】方案包A.md', asPackage: true });
  assert.equal(nestedPkg, 'ideas/pkg-a/二级包/【索引】二级包.md');
  assert.ok(f.contents.get(nestedPkg).includes('parent: "[[【索引】方案包A]]"'));

  const nestedIdea = await service.createResearchNote('idea', '三级实验', { parentPath: nestedPkg });
  assert.equal(nestedIdea, 'ideas/pkg-a/二级包/【idea】三级实验.md');
  assert.ok(f.contents.get(nestedIdea).includes('parent: "[[【索引】二级包]]"'));

  const topicPkg = await service.createResearchNote('topic', '编码分组', { asPackage: true });
  assert.equal(topicPkg, 'deep-research/编码分组/【索引】编码分组.md');
  const nestedTopic = await service.createResearchNote('topic', '子专题', { parentPath: topicPkg });
  assert.equal(nestedTopic, 'deep-research/编码分组/子专题/【Deep Research】子专题.md');
  assert.ok(f.contents.get(nestedTopic).includes('parent: "[[【索引】编码分组]]"'));

  const topicView = await f.plugin.activateLibrary('topic', { scope: topicPkg });
  assert.equal(topicView.navigation.visible, true);
  const topicTreeLabels = treeTexts(topicView.tree);
  assert.ok(topicTreeLabels.some(t => t.includes('编码分组')));
  assert.ok(topicTreeLabels.some(t => t.includes('子专题')));
  assert.ok(topicView.list.querySelectorAll('button').some(b => b.textContent.includes('子专题') || b.children.some(c => c.textContent.includes('子专题'))));
  await click({ contentEl: topicView.list }, '返回研究想法');
  assert.equal(topicView.mode, 'idea');
  await topicView.showMode('topic', { researchOverview: true });
  assert.equal(topicView.scopeHeading.textContent, '全部专题');
  assert.equal(topicView.navOpen, false);
  assert.ok(!topicView.visibleEntries.some(e => e.path === nestedTopic));
  await click({ contentEl: topicView.list }, '编码分组');
  await click({ contentEl: topicView.list }, '子专题');
  assert.equal(topicView.filters.scope, nestedTopic);
});


test('Research cards preserve search, scroll and legacy stages while recording new progress', async () => {
  const f = fixture(true);
  const project = 'ideas/【idea】记忆压缩.md';
  const packagePath = 'ideas/retrieval/【索引】检索方案包.md';
  const old = 'ideas/archive/【idea】压缩旧稿.md';
  const child = 'ideas/retrieval/【idea】对照方案.md';
  const topic = 'deep-research/【Deep Research】记忆机制.md';
  const paper = 'papers/test/【2026】a/【2026】a.md';
  const original = [
    '---', 'kind: idea', 'stage: 在做', 'summary: 降低长序列开销', '---', '',
    '背景介绍不应作为最新进展。', '', '## 下一步', '', '验证长尾效果', '',
    '## 当前进展', '', '完成第一轮测试', '', '## 补充材料', '', '[[其他笔记]]',
  ].join('\r\n');
  await f.app.vault.create(project, original);
  const pkg = await f.app.vault.create(packagePath, '---\nkind: idea_package\nstage: 方案设计\n---\n');
  pkg.stat = { mtime: Date.UTC(2026, 4, 20), ctime: 0, size: 41 };
  await f.app.vault.create(child, '---\nkind: idea\nparent: "[[【索引】检索方案包]]"\nstage: 方案设计\n---\n');
  await f.app.vault.create(old, '---\nkind: idea\nstage: 在做\n---\n');
  await f.app.vault.create(paper, '---\nkind: paper\ntitle: 示例论文\n---\n');
  await f.app.vault.create(topic, `---\nkind: topic\n---\n\n## 核心问题\n如何建模长历史？\n\n## 主要结论\n压缩需要考虑信息损失。\n\n## 参考论文\n- [[${paper.slice(0, -3)}]]\n`);
  await f.plugin.onload();
  const view = await f.plugin.activateLibrary('idea');
  assert.deepEqual(Array.from(view.research.activeRoots, item => item.path).sort(), [project, packagePath].sort());
  assert.equal(view.visibleEntries[0].path, packagePath);
  assert.equal(view.result.textContent, '2 个项目');
  view.selects.status.value = '方案设计';
  await click({ contentEl: view.controls }, '应用');
  assert.ok(view.visibleEntries.some(entry => entry.path === child));
  const parentLabel = view.research.byPath.get(packagePath).title;
  assert.ok(view.list.querySelectorAll('div').some(el => el.textContent === parentLabel));
  view.selects.status.value = '无匹配';
  await click({ contentEl: view.controls }, '应用');
  await click({ contentEl: view.list }, '清除筛选');
  assert.equal(view.filters.status, '');
  assert.equal(view.result.textContent, '2 个项目');
  const phase = view.list.querySelectorAll('select').find(el => el.value === '在做');
  assert.ok(phase.querySelectorAll('option').some(el => el.textContent === '实验中'));
  assert.ok(phase.querySelectorAll('option').every(el => el.textContent !== '已成稿'));
  phase.value = '实验中';
  await phase.events.change();
  assert.equal(f.contents.get(project), original.replace('stage: 在做', 'stage: 实验中'));
  view.selects.status.value = '实验中';
  await click({ contentEl: view.controls }, '应用');
  assert.deepEqual(Array.from(view.visibleEntries, item => item.path), [project]);
  view.search.value = '压缩';
  await view.search.events.input();
  view.list.scrollTop = 173;
  assert.ok(view.list.querySelectorAll('span').some(el => el.textContent === '1 项待办'));
  const card = view.list.querySelector('.pnx-rw-card');
  await card.events.click({ target: card });
  assert.equal(view.filters.scope, project);
  const todo = view.list.querySelector('.pnx-rw-todo-form');
  todo.querySelector('input').value = '补测三组随机种子';
  await todo.events.submit({ preventDefault() {} });
  assert.match(f.contents.get(project), /## 下一步\r\n\r\n- \[ \] 验证长尾效果\r\n- \[ \] 补测三组随机种子/);
  const box = view.list.querySelectorAll('input').find(el => el.getAttribute('aria-label') === '验证长尾效果');
  box.checked = true;
  await box.events.change();
  assert.match(f.contents.get(project), /- \[x\] 验证长尾效果/);
  const remainingNote = () => view.list.querySelector('.pnx-rw-disclosure-note').querySelector('.pnx-rw-body').rendered;
  assert.match(remainingNote(), /背景介绍[\s\S]*其他笔记/);
  assert.doesNotMatch(remainingNote(), /补测三组随机种子/);
  assert.equal(view.list.querySelectorAll('input').filter(el => el.getAttribute('aria-label') === '补测三组随机种子').length, 1);
  assert.ok(!view.list.querySelectorAll('button').some(button => ['概览', '完整笔记'].includes(button.textContent)));
  assert.ok(f.contents.get(project).endsWith('[[其他笔记]]'));
  await click({ contentEl: view.list }, '今天有什么进展？');
  const progress = view.list.querySelectorAll('textarea')[0];
  const saveProgress = view.list.querySelectorAll('button').find(button => button.textContent === '保存进展');
  assert.equal(saveProgress.disabled, true);
  progress.value = '完成第二轮实验\n结果已汇总';
  progress.events.input();
  assert.equal(saveProgress.disabled, false);
  await click({ contentEl: view.list }, '保存进展');
  assert.match(f.contents.get(project), /## 进展记录\r\n\r\n### \d{4}-\d{2}-\d{2}T[^\r]+Z\r\n\r\n> 完成第二轮实验\r\n> 结果已汇总/);
  assert.equal(view.research.byPath.get(project).progress.length, 1);
  assert.doesNotMatch(remainingNote(), /完成第二轮实验/);
  assert.match(view.list.querySelector('.pnx-rw-progress-entry').querySelector('.pnx-rw-body').rendered, /完成第二轮实验/);
  await click({ contentEl: view.list }, '返回研究想法');
  assert.equal(view.filters.status, '实验中');
  assert.equal(view.filters.q, '压缩');
  assert.equal(view.list.scrollTop, 173);
  await view.showMode('idea', { q: '压缩' });
  assert.equal(view.result.textContent, '1 条结果 · 1 条已归档');
  assert.equal(view.list.querySelectorAll('details')[0].open, true);
  await view.showMode('idea');
  assert.equal(view.visibleEntries[0].path, project);
  const packageCard = view.list.querySelectorAll('article')[1];
  await clickMenu({ contentEl: packageCard }, '想法操作', '归档');
  assert.deepEqual(Array.from(view.research.activeRoots, item => item.path), [project]);
  assert.equal(view.research.byPath.get(child).isArchived, true);
  assert.equal(view.research.directChildren(packagePath)[0].path, child);
  assert.equal(model.parseFrontmatter(f.contents.get(child)).archived, undefined);
  await view.showMode('idea', { status: '方案设计' });
  assert.equal(view.visibleEntries.length, 0);
  await view.showMode('idea', { q: '对照方案' });
  assert.equal(view.result.textContent, '0 条结果 · 1 条已归档');

  await view.showMode('topic');
  const topicStatus = view.list.querySelectorAll('select')[0];
  assert.equal(topicStatus.value, '');
  assert.equal(topicStatus.querySelectorAll('option')[0].textContent, '未设置');
  assert.ok(!view.list.querySelectorAll('button').some(button => button.textContent === '1 篇论文'));
  await click({ contentEl: view.list }, '记忆机制');
  const body = view.list.querySelector('.pnx-rw-body').rendered;
  assert.match(body, /主要结论/);
  assert.ok(body.includes(paper.slice(0, -3)));
  assert.ok(!view.list.querySelectorAll('summary').some(summary => /关联论文|关联资料/.test(summary.textContent)));
  assert.ok(view.state.index.edges.some(edge => edge.src === topic && edge.dst === paper));
  assert.doesNotMatch(f.contents.get(topic), /research_status/);
  view.backStack = [];
  view.leaf.history = { backHistory: [], back: () => assert.fail('empty history') };
  await view.goBack();
  assert.equal(view.filters.scope, undefined);
  assert.equal(view.mode, 'topic');
});

test('Queue scope survives filter removal, native history and cross-module navigation', async () => {
  const f = await ready();
  f.contents.set(source, f.contents.get(source).replace('未读', '已读'));
  f.contents.set(target, f.contents.get(target).replace('未读', '在读').replace('year: 2026', 'year: 2020'));
  for (let i = 0; i < 9; i++) {
    await f.app.vault.create(`papers/test/【2026】sample-${i}.md`, `---\nkind: paper\ntitle: sample ${i}\nyear: 2026\ntags: [test]\n---\n`);
  }
  await f.plugin.onload();
  const view = await f.plugin.activateLibrary('queue', { reading: 'active' });
  assert.equal(view.result.textContent, '10 篇');
  assert.equal(view.visibleEntries[0].path, target);
  assert.equal(view.list.querySelectorAll('article').length, 7);
  assert.equal(view.filters.reading, '');
  assert.ok(!view.selects.reading.querySelectorAll('option').some(item => item.textContent === '已读'));
  view.selects.reading.value = '未读';
  view.selects.tag.value = 'test';
  await click({ contentEl: view.controls }, '应用');
  await click({ contentEl: view.chips }, '移除筛选 未读');
  assert.equal(view.visibleEntries.length, 10);
  view.selects.reading.value = '在读';
  await click({ contentEl: view.controls }, '应用');
  await click({ contentEl: view.chips }, '清除全部');
  assert.equal(view.visibleEntries.length, 10);
  const card = view.openCard(target);
  await card.opened;
  assert.ok(!card.context.queue.includes(source));
  await click(card, '阅读下一篇');
  assert.equal(card.file.path, view.visibleEntries[1].path);
  await card.close();
  view.search.value = 'sample';
  await view.search.events.input();
  view.list.scrollTop = 150;
  const history = [];
  const leaf = view.leaf;
  view.titleEl = view.contentEl.createDiv();
  leaf.getViewState = () => ({ type: view.getViewType(), state: view.getState() });
  leaf.setViewState = async ({ state }) => {
    const previous = view.getState();
    const result = {};
    await view.setState(state, result);
    if (result.history) history.push(previous);
  };
  leaf.history = { back: () => view.setState(history.pop(), {}) };
  await view.showMode('topic');
  assert.equal(view.getDisplayText(), '专题研究');
  assert.equal(view.titleEl.textContent, '专题研究');
  await view.goBack();
  assert.equal(view.titleEl.textContent, '阅读队列');
  assert.equal(view.getDisplayText(), '阅读队列');
  assert.equal(view.search.value, 'sample');
  assert.equal(view.list.scrollTop, 150);
  await view.showMode('idea');
  const libraryTab = view.tabs.querySelectorAll('button')[0];
  await libraryTab.events.click();
  assert.equal(view.mode, 'queue');
  await libraryTab.events.click();
  assert.equal(view.search.value, 'sample');
  assert.equal(view.list.scrollTop, 150);
  await view.showMode('papers');
  assert.equal(view.visibleEntries.length, 11);
});

test('Explicit idea prompts include title and goal, preserve drafts and exclude private notes', async () => {
  const f = await ready();
  const path = 'ideas/【idea】固定预算.md';
  const title = '固定预算下的测量精度';
  const context = { type: 'idea', title, path };
  const original = `---\nkind: idea\ntitle: ${title}\n---\n## 私人随记\n内部数据\n`;
  await f.app.vault.create(path, original);
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {} });
  const chat = await f.plugin.revealAiChat(context);
  await click(chat, '如何验证这个想法？');
  assert.match(chat.input.value, /固定预算下的测量精度/);
  assert.doesNotMatch(chat.input.value, /内部数据/);
  assert.equal(chat.session.attachments.length, 0);
  const { buildChatTurn } = require('../src/ai/context-builder.js');
  const preview = await buildChatTurn({}, context, chat.input.value);
  assert.equal(preview.prompt, chat.input.value);
  assert.equal(preview.sources.length, 0);
  assert.match(chat.scopeMeta.textContent, /仅关联会话/);
  await chat.previewTurn();
  assert.match(textOf(openedModals.at(-1).contentEl), /固定预算下的测量精度/);
  openedModals.at(-1).close();
  chat.insertDraft('编辑过的草稿');
  await f.plugin.openResearchDraft({ ...context, kind: 'idea' }, '额外要求');
  assert.equal(chat.input.value, '编辑过的草稿');
  chat.setContext({ type: 'paper', path: source, title: '论文' });
  chat.setContext(context);
  assert.equal(chat.input.value, '编辑过的草稿');
  chat.insertDraft('');
  f.contents.set(path, original + '\n## 研究目标\n固定延迟比较召回率\n### 私人记录\n内部数据\n');
  await click(chat, '如何验证这个想法？');
  assert.match(chat.input.value, /固定延迟比较召回率/);
  assert.doesNotMatch(chat.input.value, /内部数据/);
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('Research drafts fall back to the topic title and require a question', async () => {
  const f = await ready();
  await f.plugin.onload();
  f.plugin.aiConnectionVersion = async () => 1;
  f.plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {} });
  const chat = await f.plugin.revealAiChat({ type: 'topic', path: 'deep-research/test.md', title: '测量精度' });
  chat.prepareResearchSkill('research', ' ');
  assert.equal(chat.input.value, '请深度调研：测量精度');
  assert.equal(chat.send.disabled, false);
  chat.insertDraft('请深度调研： ');
  assert.equal(chat.send.disabled, true);
  chat.insertDraft('');
  chat.prepareResearchSkill('research', ' 如何评价覆盖率？ ');
  assert.equal(chat.input.value, '请深度调研：如何评价覆盖率？');
  chat.onClose();
  f.plugin.chatSessions.close();
});

test('Idea detail renders managed rows once and retains handwritten log sections', () => {
  const { researchSections, projectProgress, ideaNoteContent } = require('../src/research-content.js');
  const content = ['---', 'kind: idea', '---', '## 研究目标', '## 下一步', '- [ ] 复核',
    '## 进展记录', '备注', '### 2026-02-01', '结果二', '### 手写', '[[引用]]', '### 2026-01-01',
    '结果一', '## 其他', '正文'].join('\r\n');
  const render = text => {
    const sections = researchSections(text, ['goal', 'next', 'current', 'progress']);
    return ideaNoteContent(text, sections, projectProgress(text, sections.progress));
  };
  assert.equal(render(content), ['---', 'kind: idea', '---', '## 进展记录', '备注', '### 手写',
    '[[引用]]', '## 其他', '正文'].join('\r\n'));
  const ambiguous = '## 下一步\nA\n## 下一步\nB';
  assert.equal(render(ambiguous), ambiguous);
  assert.equal(render('## 当前进展\n记录\n## 下一步\n- [ ] 复核'), '');
});

test('Research summaries and next-step changes preserve the surrounding Markdown', () => {
  const { nextStepFormat, replaceNextStep, toggleNextTask, researchSections } = require('../src/research-content.js');
  const { extractExcerpt } = require('../src/views/research-workspace.js');
  assert.equal(extractExcerpt('# 文档标题\n\n```text\n忽略代码\n```\n\n## 背景\n\n保留的摘要。'), '保留的摘要。');
  const text = '---\r\nkind: idea\r\n---\r\n\r\n## 下一步\r\n\r\n- [ ] 固定负样本\r\n- [X] 复现基线\r\n\r\n## 其他\r\n\r\n原文';
  const next = researchSections(text, ['next']).next;
  assert.equal(nextStepFormat(next).type, 'tasks');
  const replacement = toggleNextTask(next, 0, true);
  assert.equal(replaceNextStep(text, next.text, replacement), text.replace('- [ ] 固定', '- [x] 固定'));
  assert.equal(nextStepFormat({ text: '验证参数。\n\n整理实验。' }).type, 'paragraphs');
  assert.equal(nextStepFormat({ text: '### 验证参数\n详见 [[原笔记]]' }).type, 'markdown');
  assert.ok(replaceNextStep(text, next.text, '验证参数。\n\n整理实验。').includes('验证参数。\r\n\r\n整理实验。'));
});

test('Research progress appends notes without modifying the existing text', () => {
  const { appendProjectProgress, projectProgress, replaceNextStep } = require('../src/research-content.js');
  const original = '## 下一步\n\n检查对照\n\n## 其他\n\n保留正文';
  assert.throws(() => replaceNextStep(original, '已经过期', '新计划'), /已更改/);
  assert.ok(replaceNextStep(original, '检查对照', '新计划').endsWith('## 其他\n\n保留正文'));
  let note = appendProjectProgress(original, '# Markdown 标题\n正文', new Date('2026-12-10T10:00:00Z'));
  note = appendProjectProgress(note, '新结果', new Date('2026-12-11T09:00:00Z'));
  assert.deepEqual(projectProgress(note).map(entry => entry.text), ['> 新结果', '> # Markdown 标题\n> 正文']);
  assert.ok(note.startsWith(original));
});

(async () => {
  for (const { name, run } of tests) { await run(); console.log('  ✓ ' + name); }
  console.log(`All ${tests.length} reliability workflows passed using a fixed in-memory vault.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
