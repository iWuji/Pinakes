const { fixture, click, openGraph, openedModals } = require('./test-host.cjs');

const escape = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function html(element) {
  const attributes = { ...element.attributes };
  const classes = [...element.classes].filter(Boolean);
  if (classes.length) attributes.class = classes.join(' ');
  const styles = Object.entries(element.style).filter(([key, value]) => key !== 'setProperty' && value);
  if (styles.length) attributes.style = styles.map(([key, value]) => `${key}:${value}`).join(';');
  if (element.visible === false) attributes.hidden = '';
  if (element.open) attributes.open = '';
  if (element.disabled) attributes.disabled = '';
  if (element.checked) attributes.checked = '';
  if (element.value) attributes.value = element.value;
  const start = '<' + element.tag + Object.entries(attributes).map(([key, value]) => ` ${key}="${escape(value)}"`).join('') + '>';
  if (['img', 'input'].includes(element.tag)) return start;
  return start + escape(element.rendered ?? element.textContent) + element.children.map(html).join('') + '</' + element.tag + '>';
}

async function render() {
  const { plugin, app, contents } = fixture();
  const path = 'papers/test/【2026】a/【2026】a.md';
  contents.set(path, contents.get(path)
    .replace("title: 'a'", "title: '【2026】Learning Semantic Tokens for Generative Recommendation with Long Interaction Sequences'\nvenue: 'SIGIR 2026'\nauthors: [A, B, C, D]")
    .replace('综述a', '将物品表示为离散语义标记，并基于历史交互序列逐步生成推荐结果。')
    .replace('## 方法', '## 论文细节\n\n### 训练过程'));
  const latest = 'papers/test/【2026】b/【2026】b.md';
  contents.set(latest, contents.get(latest)
    .replace("title: 'b'", "title: 'Efficient Retrieval with Learned Item Tokenization'")
    .replace("简介b", "离散物品编号能否同时保留内容语义和用户的协同行为？")
    .replace("综述b", "先从物品内容和交互数据学习共同表示，再将它们编码为可用于生成式检索的离散标记。")
    .replace("tags: [test]", "tags: [生成式推荐, Semantic ID, Tokenization]"));
  app.vault.getAbstractFileByPath(latest).stat = { ctime: 1 };
  await app.vault.create('【索引】研究总览.md', '---\ntitle: 研究总览\n---\n');
  await plugin.onload();
  for (const [domain, direction] of [
    ['llm4rec', '模型与架构'],
    ['DeepRec', '损失函数与负采样'],
    ['AgenticRec', '研发闭环与自迭代'],
    ['GenModel', '判别器与能量指导'],
  ]) {
    await plugin.createPaperClassification({ domain, direction }, { reveal: false });
  }
  plugin.settings.readingHistory = [{ path }];
  const home = await plugin.activateHome();
  const homeHtml = html(home.contentEl);
  const homeScope = home.discoveryScope.element;
  homeScope.open = true;
  homeScope.events.toggle();
  const homePaletteHtml = html(home.contentEl);
  homeScope.querySelectorAll('button').find(button => button.attributes['aria-expanded'] === 'false').events.pointerenter({ pointerType: 'mouse' });
  const homeBranchHtml = html(home.contentEl);
  homeScope.open = false;
  home.search.value = 'semantic';
  home.search.events.input();
  home.closeSuggestions();
  await home.refreshSuggestions();
  const searchHtml = html(home.contentEl);
  await click(home, '管理分类');
  const library = app.workspace.activeLeaf.view;
  const managementHtml = html(library.contentEl);
  library.setNavigation(false);
  const libraryHtml = html(library.contentEl);
  library.setSelectionMode(true);
  const selectionHtml = html(library.contentEl);
  plugin.openBrowse(path);
  await plugin.browseModal.opened;
  const card = plugin.browseModal;
  const cardHtml = `<div class="modal pnx-modal pnx-browse-modal"><div class="modal-content">${html(card.contentEl)}</div></div>`;
  await card.openInlineDirection();
  card.directionPicker.events.toggle();
  card.directionPicker.querySelectorAll('button').find(button => button.attributes['aria-expanded'] === 'false').events.pointerenter({ pointerType: 'mouse' });
  const cardPaletteHtml = `<div class="modal pnx-modal pnx-browse-modal"><div class="modal-content">${html(card.contentEl)}</div></div>`;
  await card.close();
  const graph = await openGraph(plugin);
  graph.selectNode(path);
  const graphHtml = html(graph.contentEl);
  const paperDirection = graph.index.nodes.get(graph.index.nodes.get(path).parent);
  graph.directoryStart = paperDirection.parent;
  graph.openDirectory();
  const branch = graph.treeEl.children[0].children.find(row => row.querySelector('.pnx-directory-next'));
  branch.events.pointerenter({ pointerType: 'mouse' });
  const graphDirectoryHtml = html(graph.contentEl);
  graph.closeDirectory();
  graph.setDirectoryFold(true);
  graph.setGraphCardFold(true);
  const graphFoldedHtml = html(graph.contentEl);
  graph.setDirectoryFold(false);
  graph.setGraphCardFold(false);
  graph.graphScope.element.open = true;
  graph.graphScope.element.events.toggle();
  graph.graphScope.element.querySelectorAll('button').find(button => button.attributes['aria-expanded'] === 'false')
    .events.pointerenter({ pointerType: 'mouse' });
  const graphPaletteHtml = html(graph.contentEl);
  plugin.aiConnectionVersion = async () => 1;
  plugin.createAiClient = () => ({ listModels: async () => ({ models: [] }), close() {} });
  const chat = await plugin.revealAiChat();
  chat.setContext({ type: "paper", title: "Semantic Tokens", path }, true);
  chat.input.value = "/";
  chat.updateSlashMenu();
  const composerHtml = html(chat.contentEl);
  chat.input.value = "";
  await click(chat, "聊天技能");
  const picker = openedModals.at(-1);
  picker.contentEl.querySelectorAll("details")[0].open = true;
  const skillsHtml = `<div class="modal pnx-modal pnx-skills-modal"><h2>聊天技能</h2>${html(picker.contentEl)}</div>`;
  process.stdout.write(JSON.stringify({
    home: homeHtml, homePalette: homePaletteHtml, homeBranch: homeBranchHtml, search: searchHtml, management: managementHtml,
    library: libraryHtml, selection: selectionHtml, card: cardHtml, cardPalette: cardPaletteHtml,
    graph: graphHtml, graphPalette: graphPaletteHtml, graphDirectory: graphDirectoryHtml, graphFolded: graphFoldedHtml, skills: skillsHtml, composer: composerHtml,
  }));
}

render().catch(error => { console.error(error); process.exitCode = 1; });
