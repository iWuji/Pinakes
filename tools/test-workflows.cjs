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
  f.app.fileManager = { renameFile: async (folder, newPath) => {
    const files = [...folder.children];
    const root = folder.path;
    await f.app.vault.createFolder(newPath);
    for (const file of files) {
      const newFilePath = newPath + file.path.slice(root.length);
      const text = f.contents.get(file.path);
      if (file.extension === 'pdf') await f.app.vault.createBinary(newFilePath, text);
      else await f.app.vault.create(newFilePath, text);
    }
    await f.app.vault.trash(folder);
  } };
  view.reindexAndRender = async () => view.reindex();
  await view.moveNote(source, node);
  const movedPath = 'papers/empty/【2026】a/【2026】a.md';
  assert.ok(f.contents.has(movedPath)); assert.equal(f.contents.has(source), false);
  assert.ok(f.contents.has(movedPath.replace(/\.md$/, '.pdf'))); assert.equal(f.contents.has(sourcePdf), false);
  assert.ok(f.contents.get(movedPath).includes('[[【索引】empty]]'));
  assert.ok(f.contents.get(node.path).includes('【2026】a'));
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
  await click(queue, queue.visibleEntries[0].title); const reader = f.plugin.browseModal; await reader.opened;
  assert.ok(reader.file.path.includes('imported')); await click(reader, '已读'); await reader.close();
  assert.equal(queue.list.children[0].tag, 'div', 'Read papers leave the active reading queue');
  await click(home, '专题研究'); const topic = f.app.workspace.activeLeaf.view;
  await click(topic, '新建专题'); const modal = openedModals.at(-1);
  modal.contentEl.querySelectorAll('input')[0].value = '研究问题';
  await click(modal, '创建');
  assert.equal(modal.nativeClosed, true); assert.ok(f.app.openedFile.path.includes('【Deep Research】'));
  assert.equal(topic.visibleEntries[0].title, '研究问题');
  await click(home, '研究想法'); const idea = f.app.workspace.activeLeaf.view;
  await click(idea, '记录想法'); const ideaModal = openedModals.at(-1);
  ideaModal.contentEl.querySelectorAll('input')[0].value = '新的方案';
  await click(ideaModal, '创建');
  assert.ok(f.app.openedFile.path.includes('【idea】')); assert.equal(model.parseFrontmatter(f.contents.get(f.app.openedFile.path)).stage, '待做');
  assert.equal(idea.visibleEntries[0].title, '新的方案');
  assert.equal(f.leaves.filter(l => l.type === 'pinakes-explorer-view').length, 0);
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

test('Home opens both research forms directly and opens each created note', async () => {
  const f = fixture(true);
  await f.plugin.onload();
  const home = await f.plugin.activateHome();
  for (const [label, kind] of [['新建专题', 'topic'], ['新建想法', 'idea']]) {
    await click(home, label);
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
  await click(library, library.visibleEntries[0].title);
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
    await click({ contentEl: view.list }, '批注');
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
  assert.equal(view.filterControl.visible, false);
  assert.equal(view.selects.sort.visible, false);
  await click({ contentEl: view.list }, '语义编码：码本设计');
  await click({ contentEl: view.list }, '打开原文');
  assert.equal(f.app.openedFile.path, topicPath);
  await f.plugin.activateLibrary('idea', { q: 'SamplePlan' });
  const matchedIdea = view.visibleEntries.find(e => e.title === '离线验证【第一轮】');
  assert.ok(matchedIdea);
  assert.equal(matchedIdea.direction, 'SamplePlan');
  await click({ contentEl: view.list }, '离线验证【第一轮】');
  await click({ contentEl: view.list }, '打开原文');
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
  await click(library, 'My research');
  await click(library, '编辑');
  const editDomain = openedModals.at(-1);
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
  await click(library, '编辑');
  const editDirection = openedModals.at(-1);
  await editDirection.opened;
  const directionName = editDirection.contentEl.querySelectorAll('input')[0];
  assert.equal(directionName.value, '02-Methods');
  directionName.value = '03-实验设计';
  await click(editDirection, '保存');
  assert.equal(f.contents.get(direction.path), beforeDirection.replace('"02-Methods"', "'03-实验设计'"));
  assert.equal(library.filters.scope, direction.path);
  assert.equal(library.scopeHeading.textContent, "My Lab's R&D / 03-实验设计");
  await click(library, '编辑');
  const editIndex = openedModals.at(-1);
  await editIndex.opened;
  await click(editIndex, '打开笔记');
  assert.equal(editIndex.nativeClosed, true);
  home.onClose();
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
  const next = await service.importPaper({ ...generated, dirName: second.dirName });
  assert.match(first.notePath, new RegExp(name + '\\.md$'));
  assert.match(next.notePath, new RegExp(name + '-2\\.md$'));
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
  assert.match(prompt, /deep-research\/.*不提及或链接自己或团队的工作.*只放在 ideas\//);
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
  assert.match(getClipboardText(), /deep-research\/.*不提及或链接自己或团队的工作.*只放在 ideas\//);
  assert.match(getClipboardText(), /目标知识库.*"\/Users\/test\/Detached Research Vault"/);
  ai.close();
  const modal = f.plugin.openLibraryCheck(); await modal.opened;
  const select = modal.contentEl.querySelectorAll('select').find(el => el.attributes['aria-label'] === '图谱根索引');
  select.value = '【索引】自定义.md';
  await click(modal, '打开论文库');
  assert.equal(f.plugin.settings.rootNote, select.value);
  assert.equal(f.contents.get(source), original);
  const view = f.app.workspace.activeLeaf.view;
  await click(view, view.visibleEntries.find(entry => entry.path === source).title);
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

test('Topic and idea modes render document-first tree workspaces and support nested child pages', async () => {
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
  await click({ contentEl: ideaView.list }, '根想法');
  assert.ok(ideaView.list.querySelectorAll('button').some(b => b.textContent.includes('打开原文') || b.children.some(c => c.textContent.includes('打开原文'))));
  assert.ok(ideaView.list.querySelectorAll('button').some(b => b.textContent.includes('方案包A') || b.children.some(c => c.textContent.includes('方案包A'))));
  await click({ contentEl: ideaView.list }, '方案包A');
  assert.equal(ideaView.filters.scope, 'ideas/pkg-a/【索引】方案包A.md');
  assert.ok(ideaView.list.querySelectorAll('button').some(b => b.textContent.includes('子想法1') || b.children.some(c => c.textContent.includes('子想法1'))));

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
});

(async () => {
  for (const { name, run } of tests) { await run(); console.log('  ✓ ' + name); }
  console.log(`All ${tests.length} reliability workflows passed using a fixed in-memory vault.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
