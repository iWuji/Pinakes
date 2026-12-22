const assert = require('node:assert/strict');
const { createPaperDiscovery } = require('../src/paper-discovery.js');

const direction = { path: 'models', groupPath: 'rec' };
const elsewhere = { path: 'generation', groupPath: 'other' };
const a = { path: 'a', kind: 'paper', title: 'A', reading: '未读', importance: 1 };
const b = { path: 'b', kind: 'paper', title: 'B', reading: '已读' };
const c = { path: 'c', kind: 'paper', title: 'C', reading: '已读', importance: 1 };

function input(papers, edges = []) {
  return {
    papers, createdAt: () => undefined,
    index: { nodes: new Map(papers.map(paper => [paper.path, paper])), edges },
    catalog: {
      byPath: new Map([[direction.path, direction], [elsewhere.path, elsewhere]]),
      byDomain: new Map([['rec', {}], ['other', {}]]),
      byPaper: new Map([['a', direction], ['b', direction], ['c', elsewhere], ['d', elsewhere]]),
    },
  };
}

async function testHistory() {
  let saved;
  const plugin = { settings: {}, saveData: async data => { saved = structuredClone(data); } };
  const discovery = createPaperDiscovery(plugin, () => 0);
  const papers = input([a, b, c]);
  assert.equal(discovery.select(papers).paper.path, 'a');
  assert.equal(discovery.select(papers, { step: 1, skipped: true }).paper.path, 'b');
  assert.equal(discovery.select(papers, { step: 1 }).paper.path, 'c');
  assert.equal(discovery.select(papers, { step: -1 }).paper.path, 'b');
  await discovery.flush();
  assert.deepEqual(saved.paperDiscovery.skipped, ['a']);
  assert.equal(saved.readingHistory, undefined, 'Previewing papers never creates an actual visit');
  const reopened = createPaperDiscovery({ ...plugin, settings: saved }, () => 0);
  assert.equal(reopened.select(papers).paper.path, 'b');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'c', 'Forward replays the existing trail');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'a', 'A new round can show previous items again');
  assert.equal(reopened.select(papers, { scope: 'rec' }).paper.path, 'a');
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'b');
  assert.equal(reopened.select(papers, { scope: 'generation' }).canNext, false);
  assert.equal(reopened.select(papers, { step: 1 }).paper.path, 'c');
  assert.equal(reopened.select(papers, { scope: 'rec' }).paper.path, 'b');
  await reopened.rekey('b', 'renamed');
  const moved = input([a, { ...b, path: 'renamed' }, c]);
  moved.catalog.byPaper.set('renamed', direction);
  assert.equal(reopened.select(moved).paper.path, 'renamed');
  assert.equal(reopened.select(input([a, c])).paper.path, 'a');
}

function testSignals() {
  const papers = [a, { ...b, reading: '未读' }, { ...c, reading: '未读' }];
  const plugin = () => ({ settings: { readingHistory: [{ path: 'a' }] }, saveData: async () => {} });
  const discover = (type) => createPaperDiscovery(plugin(), () => 0.48)
    .select(input(papers, [{ src: 'c', dst: 'a', type }]));
  assert.equal(discover('link').paper.path, 'b', 'Recent direction gets weight but a Markdown link does not count as a relationship');
  const connected = discover('extends');
  assert.equal(connected.paper.path, 'c', 'An explicit paper relation increases the chance of discovery');
  assert.equal(connected.related.title, 'A');
}

testHistory().then(() => {
  testSignals();
  console.log('Paper discovery verified: rounds, scoped history, restart, and reading signals.');
}).catch(error => { console.error(error); process.exitCode = 1; });
