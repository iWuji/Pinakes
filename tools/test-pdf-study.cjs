"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { translateSelection, prepareStudyEdit } = require("../src/ai/pdf-study.js");
const { writeAiNoteEdit } = require("../src/views/ai-edit-view.js");

const context = { path: "papers/a/p.md", pdf: "papers/a/p.pdf", title: "Test" };
const entries = [{ page: 4, quote: "B", translation: "乙" }, { page: 1, quote: "A", comment: "值得复现？" }];
const original = "---\npdf: p.pdf\n---\n## 论文细节\n私有内容\n## 阅读随记\n旧随记\n\n## 路径\n保留";
function fixture(reply) {
  const files = [{ path: context.path, extension: "md" }, { path: context.pdf, extension: "pdf" }];
  const adapter = {
    async exists() { return true; }, async mkdir() {},
    async write(path, text) { this.backup = text; }, async read() { return this.backup; },
  };
  const vault = {
    adapter, text: original, getAbstractFileByPath: path => files.find(file => file.path === path),
    async read() { return this.text; }, async process(file, fn) { this.text = fn(this.text); },
  };
  return {
    app: { vault, workspace: { getLeavesOfType: () => [] } }, async refreshBrowseViews() {},
    identifyAiFile: () => ({ kind: "paper" }), closes: 0,
    createAiClient(options) {
      assert.equal(options.fullAccess, false);
      assert.equal(options.tools, false);
      return {
        ask: async (prompt, report, opts) => {
          this.prompt = prompt;
          assert.equal(opts.onTool, undefined);
          if (!reply) throw new Error("意外请求 AI");
          return { text: await reply(report, opts) };
        },
        close: () => this.closes++,
      };
    },
  };
}

test("翻译只传选文，流式更新且释放临时连接", async () => {
  const plugin = fixture((report, opts) => { assert.equal(opts.model, "m"); report("译"); return "译文"; });
  let chunk;
  assert.equal(await translateSelection(plugin, "Selected", { model: "m", onText: t => chunk = t }), "译文");
  assert.equal(chunk, "译");
  assert.match(plugin.prompt, /Selected/);
  assert.doesNotMatch(plugin.prompt, /私有内容|值得复现|p\.pdf/);
  assert.equal(plugin.closes, 1);
});

test("取消后忽略迟到结果", async () => {
  const abort = new AbortController();
  const plugin = fixture(() => { abort.abort(); throw new Error("已断开"); });
  await assert.rejects(translateSelection(plugin, "Selected", { signal: abort.signal }), { name: "AbortError" });
  assert.equal(plugin.closes, 1);
});

test("直接摘录离线预览，可应用、备份、冲突保护、撤销", async () => {
  const plugin = fixture();
  const vault = plugin.app.vault;
  const { edit } = await prepareStudyEdit(plugin, context, entries);
  assert.equal(vault.text, original);
  assert.equal(plugin.closes, 0);
  assert.equal(edit.state, "pending");
  assert.equal(edit.changes[0].operation, "append");
  assert.ok(edit.next.includes("旧随记\n\n- [[p.pdf#page=1|第 1 页]] A\n  - 我的批注 值得复现？\n- [[p.pdf#page=4|第 4 页]] B\n  - 译文 乙\n\n## 路径\n保留"));
  vault.text += "新改动";
  await assert.rejects(writeAiNoteEdit(plugin, edit), /笔记已修改/);
  vault.text = original;
  await writeAiNoteEdit(plugin, edit);
  assert.equal(vault.adapter.backup, original);
  assert.equal(vault.text, edit.next);
  await writeAiNoteEdit(plugin, edit, true);
  assert.equal(vault.text, original);
});

test("无随记时在路径前新建，阻止选文插入标题、远程图片或链接", async () => {
  const plugin = fixture();
  plugin.app.vault.text = original.replace("## 阅读随记\n", "").replaceAll("\n", "\r\n");
  const { edit } = await prepareStudyEdit(plugin, context, [{ page: 3, quote: "A\n## 路径\n![[xx]] ![](url)" }]);
  assert.match(edit.next, /## 阅读随记\r\n[\s\S]*## 路径\r\n保留$/);
  assert.doesNotMatch(edit.next, /!\[|(?<!\r)\n/);
});

test("AI 仅获得选文与批注，页码由本地映射，个人批注原样保留", async () => {
  const plugin = fixture(() => JSON.stringify([{ text: "实验条件存在差异。", ids: [2, 1] }]));
  const { edit } = await prepareStudyEdit(plugin, context, entries, { summarize: true });
  assert.match(plugin.prompt, /值得复现/);
  assert.doesNotMatch(plugin.prompt, /私有内容|乙|p\.pdf|旧随记/);
  assert.match(edit.next, /AI 凝练[\s\S]*实验条件存在差异。.*#page=4.*#page=1.*\n  - 我的批注 .*值得复现？/);
  assert.equal(plugin.app.vault.text, original);
});

test("拒绝无效来源、遗漏、重复引用或 PDF 错配", async () => {
  for (const ids of [[1], [2, 3], [1, 2, 2]]) {
    const plugin = fixture(() => JSON.stringify([{ text: "测试", ids }]));
    await assert.rejects(prepareStudyEdit(plugin, context, entries, { summarize: true }), /来源/);
  }
  const plugin = fixture();
  plugin.app.vault.text = original.replace("p.pdf", "other.pdf");
  await assert.rejects(prepareStudyEdit(plugin, context, entries, { summarize: true }), /关联/);
  assert.equal(plugin.closes, 0);
});

const { prepareIngest, runIngest, collect, parseDraft } = require("../src/ai/ingest.js");
const { copyEditRecords, restorePendingEdit } = require("../src/ai/edit-checkpoint.js");
const studyDraft = "## 整体综述\n" + "任务设置和比较范围。".repeat(8) + "[1]\n## 论文细节\n### 方法\n" +
  "基线和消融不完全可比。".repeat(24) + "[2][3]";
const studyOptions = () => ({ signal: new AbortController().signal, progress() {}, async checkProvider() {} });
const paper = { ...context, type: "paper" };

test("整篇解析拒绝扫描件、超限输入、无效页和外部嵌入", () => {
  assert.throws(() => collect(["", ""]), /可读文本不足/);
  assert.throws(() => collect(Array(161).fill("paper")), /160/);
  const readable = new Set([1, 2, 3]);
  assert.throws(() => parseDraft(studyDraft.replace("[3]", "[4]"), readable), /页码/);
  assert.throws(() => parseDraft(studyDraft + "![[other.pdf]]", readable), /嵌入/);
});

test("整篇解析恢复预览后再次核对 PDF 版本，文件更新时拒绝写入", async () => {
  const plugin = fixture(async () => studyDraft);
  const { vault } = plugin.app;
  const pdf = vault.getAbstractFileByPath(context.pdf);
  pdf.name = "p.pdf";
  pdf.stat = { mtime: 1, size: 10 };
  plugin.readAiFullPdf = async () => ({ pageCount: 3, read: () => "Methods ".repeat(60) });
  const prepared = await prepareIngest(plugin, paper, []);
  const { edit } = await runIngest(plugin, prepared, "重点看消融", { protocol: "" }, studyOptions());
  const [record] = copyEditRecords([{ isNoteEdit: true, context: paper, edit, done: true }], [{}]);
  const restored = await restorePendingEdit(vault, record.editCheckpoint);
  assert.equal(restored.next, edit.next);
  pdf.stat.mtime++;
  await assert.rejects(writeAiNoteEdit(plugin, restored), /原文已变化/);
  await assert.rejects(writeAiNoteEdit(plugin, edit), /原文已变化/);
  assert.equal(vault.text, original);
});

test("整篇解析中途改动笔记时不再合稿", async () => {
  const plugin = fixture(async () => { plugin.app.vault.text += "手动补充"; return "证据"; });
  plugin.readAiFullPdf = async () => ({ pageCount: 1, read: () => "Methods ".repeat(60) });
  const prepared = await prepareIngest(plugin, paper, []);
  await assert.rejects(runIngest(plugin, prepared, "方法", { protocol: "" }, studyOptions()), /笔记已变化/);
  assert.equal(plugin.closes, 1);
});

test("双栏论文合稿保留末页附录的消融表和原始页号", async () => {
  const plugin = fixture(async () => studyDraft);
  plugin.app.vault.getAbstractFileByPath(context.pdf).name = "p.pdf";
  plugin.readAiFullPdf = async () => ({ pageCount: 16, read: n =>
    (n === 16 ? "Table 8: Ablation of masking procedures" : "Figure results") +
    "\nleft column              right column".repeat(165) });
  const prepared = await prepareIngest(plugin, paper, []);
  await runIngest(plugin, prepared, "消融", { protocol: "" }, studyOptions());
  assert.match(plugin.prompt, /【PDF 第 16 页】\nTable 8: Ablation/);
  assert.match(plugin.prompt, /【PDF 第 1 页】/);
  assert.equal(plugin.closes, 3);
});
