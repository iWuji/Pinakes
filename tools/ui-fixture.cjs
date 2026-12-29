const { fixture, click, openGraph, openedModals } = require('./test-host.cjs');

const markdown = require('markdown-it')();

const escape = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function html(element, { renderMarkdown = false, selected } = {}) {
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
  if (element.tag === 'option' && selected === attributes.value) attributes.selected = '';
  const start = '<' + element.tag + Object.entries(attributes).map(([key, value]) => ` ${key}="${escape(value)}"`).join('') + '>';
  if (['img', 'input'].includes(element.tag)) return start;
  const text = renderMarkdown && element.rendered ? markdown.render(element.rendered) : escape(element.rendered ?? element.textContent);
  const children = element.children.map(child => html(child, { renderMarkdown, selected: element.tag === 'select' ? element.value : undefined }));
  return start + text + children.join('') + '</' + element.tag + '>';
}

async function render() {
  const { plugin, app, contents } = fixture();
  const path = 'papers/test/【2026】a/【2026】a.md';
  contents.set(path, contents.get(path)
    .replace("title: 'a'", "title: '【2026】Long-Term Climate Monitoring Using Satellite Images and Regional Weather Stations'\nvenue: 'SIGIR 2026'\nauthors: [A, B, C, D]")
    .replace('综述a', '用卫星图像和气象站数据分析长期气温变化。')
    .replace('## 方法', '## 论文细节\n\n### 训练过程'));
  const latest = 'papers/test/【2026】b/【2026】b.md';
  contents.set(latest, contents.get(latest)
    .replace("title: 'b'", "title: 'Measuring Rainfall from Satellite Images'")
    .replace("简介b", "如何从图像中估算降雨量？")
    .replace("综述b", "先从物品内容和交互数据学习共同表示，再将它们编码为可用于文档检索的离散标记。")
    .replace("tags: [test]", "tags: [气候变化, 观测, 统计]"));
  app.vault.getAbstractFileByPath(latest).stat = { ctime: 1 };
  await app.vault.create('【索引】研究总览.md', '---\ntitle: 研究总览\n---\n');
  await plugin.onload();
  for (const [domain, direction] of [
    ['Earth', '观测方法'],
    ['Ocean', '潮汐变化'],
    ['Biology', '植物生长'],
    ['Physics', '波动'],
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
  const skip = 'ideas/【idea】skip.md';
  contents.set(skip, '---\nkind: idea\ntitle: 动态知识蒸馏\nstage: 待探索\nsummary: 验证动态选择教师信号对小模型的影响。\n---\n');
  const project = "ideas/【idea】长序列记忆压缩.md";
  await app.vault.create(project, [
    "---", "kind: idea", "stage: 实验中", "---", "", "## 研究目标", "",
    "验证压缩历史行为能否降低长序列推荐的计算开销。", "", "## 下一步", "",
    "补充不同序列长度的计算开销对比。", "", "## 进展记录", "",
    "### 2026-12-10T09:00:00Z", "", "> 第二轮消融显示长序列场景的收益更明显。",
  ].join("\n"));
  await app.vault.create("ideas/【idea】压缩实验.md",
    '---\nkind: idea\nparent: "[[【idea】长序列记忆压缩]]"\n---\n');
  await app.vault.create("ideas/【idea】长序列消融.md",
    '---\nkind: idea\nparent: "[[【idea】压缩实验]]"\n---\n');
  await app.vault.create("ideas/多模态/【索引】多模态表示对齐.md",
    "---\nkind: idea_package\nstage: 方案设计\nsummary: 探索文本与视觉表示的语义对齐。\n---\n");
  const topic = "deep-research/回看/【Deep Research】长序列推荐的记忆机制.md";
  await app.vault.create(topic,
    "---\nkind: topic\nresearch_status: 调研中\ntags: [动态检索, 长序列]\n---\n\n## 核心问题\n如何在有限预算下保留长期兴趣？\n\n## 主要结论\n不同方法在保留历史行为和计算开销之间有不同取舍。\n\n[阅读长序列推荐的示例论文](paper.md)\n");
  const research = await plugin.activateLibrary("idea");
  const researchHtml = html(research.contentEl);
  research.setNavigation(true);
  const researchNavHtml = html(research.contentEl);
  await research.openResearchOverview();
  const researchOverviewHtml = html(research.contentEl);
  await research.openResearchDocument(project);
  const researchDetailHtml = html(research.contentEl, { renderMarkdown: true });
  await plugin.activateLibrary("topic");
  const topicHtml = html(research.contentEl);
  await research.openResearchDocument(topic);
  const topicDetailHtml = html(research.contentEl, { renderMarkdown: true });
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
  app.vault.adapter.getBasePath = () => '/test/Pinakes';
  const chat = await plugin.revealAiChat();
  chat.setContext({ type: "paper", title: "Semantic Tokens", path }, true);
  chat.input.value = "/";
  chat.updateSlashMenu();
  const composerHtml = html(chat.contentEl);
  chat.input.value = "/clear";
  await chat.submit();
  const clear = openedModals.at(-1);
  const clearChatHtml = `<div class="modal pnx-modal"><h2>清空当前对话？</h2>${html(clear.contentEl)}</div>`;
  await clear.close();
  chat.input.value = "";
  await chat.openSkillManager();
  const picker = openedModals.at(-1);
  picker.contentEl.querySelectorAll("details")[0].open = true;
  const skillsHtml = `<div class="modal pnx-modal pnx-skills-modal"><h2>聊天技能</h2>${html(picker.contentEl)}</div>`;
  process.stdout.write(JSON.stringify({
    home: homeHtml, homePalette: homePaletteHtml, homeBranch: homeBranchHtml, search: searchHtml, management: managementHtml,
    library: libraryHtml, selection: selectionHtml, card: cardHtml, cardPalette: cardPaletteHtml,
    research: researchHtml, researchNav: researchNavHtml, researchOverview: researchOverviewHtml, researchDetail: researchDetailHtml, topic: topicHtml, topicDetail: topicDetailHtml,
    graph: graphHtml, graphPalette: graphPaletteHtml, graphDirectory: graphDirectoryHtml, graphFolded: graphFoldedHtml,
    skills: skillsHtml, composer: composerHtml, clearChat: clearChatHtml,
    chapterNavigation: require("../src/views/research-workspace.js").bindChapterNavigation.toString(),
    watchStatusBar: chat.watchStatusBar.toString(),
    interviewChoices: require("../src/views/chat-reply-actions.js").bindInterviewChoices.toString(),
  }));
}

render().catch(error => { console.error(error); process.exitCode = 1; });
