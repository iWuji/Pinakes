"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const {
  READING_SKILLS,
  INGEST_PROFILES,
  LOAD_SKILL_TOOL,
  loadCustomSkills,
  createCustomSkill,
  searchSkills,
  mergeSkills,
  skillsForContext,
  formatSkillCatalog,
} = require("../src/ai/skills.js");
const { buildPdfOutline, renderPdfPageImage } = require("../src/ai/pdf-reading.js");
const { createEvidenceAccess } = require("../src/ai/evidence-reader.js");
const { createOpenAiChat } = require("../src/ai/openai-chat.js");
const { CHAT_TOOLS } = require("../src/ai/instructions.js");
const host = require("./test-host.cjs");

function createMinimalPdfBuffer() {
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n",
    "4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n",
    "5 0 obj\n<< /Length 44 >>\nstream\nBT /F1 18 Tf 36 120 Td (Pinakes PDF) Tj ET\nendstream\nendobj\n",
  ];
  let body = "%PDF-1.4\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, "ascii"));
    body += obj;
  }
  const xrefPos = Buffer.byteLength(body, "ascii");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) {
    body += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
  }
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(body, "ascii");
}

async function testSkillsEngine() {
  assert.deepEqual(READING_SKILLS.map(s => s.id), ["skim", "summary", "deep", "review", "compare", "recap", "update", "grill", "ingest", "annotate", "prior"]);
  const { AUTOMATIC_METHODS } = require("../src/ai/research-skills.js");
  const { declinesResearch } = require("../src/ai/research-methods.js");
  assert.equal(declinesResearch("先不要启动深度调研，做最小实验"), true);
  assert.equal(declinesResearch("帮我开展深度调研"), false);
  assert.equal(declinesResearch("Do not start a new research task"), true);
  assert.deepEqual(skillsForContext(AUTOMATIC_METHODS, "paper").map(s => s.id), ["audit", "experiment"]);
  assert.ok(skillsForContext(AUTOMATIC_METHODS, "topic").some(s => s.id === "synthesis"));
  for (const skill of [...READING_SKILLS, ...AUTOMATIC_METHODS]) {
    assert.ok(skill.protocol.length <= 8000 && skill.shortDesc.length <= 160);
    assert.ok(!formatSkillCatalog(READING_SKILLS).includes(skill.protocol));
    assert.match(skill.protocol, /历史讨论是核查线索/);
    assert.ok(skill.name && skill.shortDesc && skill.contexts.length);
    if (READING_SKILLS.includes(skill)) assert.ok(skill.defaultPrompt);
  }
  assert.ok(CHAT_TOOLS.some(t => t.name === LOAD_SKILL_TOOL.name), "CHAT_TOOLS must include load_skill");

  // Context filtering
  assert.deepEqual(skillsForContext(READING_SKILLS, "paper").map(s => s.id), ["skim", "summary", "deep", "review", "compare", "recap", "update", "ingest", "annotate", "prior"]);
  assert.deepEqual(skillsForContext(READING_SKILLS, "comparison").map(s => s.id), ["compare", "prior"]);

  assert.equal(searchSkills(READING_SKILLS, "paper", "精读")[0]?.id, "deep");

  const block = formatSkillCatalog([READING_SKILLS[0]]);
  assert.match(block, /快速了解/);
  assert.match(block, /load_skill/);
  assert.ok(!block.includes(READING_SKILLS[0].protocol));

  // Custom vault skills loading + merge/override
  const vault = {
    adapter: {
      list: async dir => dir === "_pinakes/skills" ? { files: ["_pinakes/skills/rec-online.md", "_pinakes/skills/skim.md"] } : { files: [] },
      read: async filePath => filePath.endsWith("rec-online.md")
        ? "---\nname: 线上评估\ndescription: 评估数据分析线上收益与延迟\ncontexts: [paper, pdf]\nfullPdf: false\nprompt: 评估线上落地可行性\n---\n列出 QPS、延迟、冷启动和 A/B 风险。"
        : "---\nid: skim\nname: 极简速览\ncontexts: [paper]\n---\n只输出三句话。",
    },
  };
  const custom = await loadCustomSkills(vault);
  assert.equal(custom.length, 2);
  const merged = mergeSkills(custom);
  assert.equal(merged.find(s => s.id === "skim").name, "极简速览", "custom skill should override built-in by id");
  assert.equal(merged.find(s => s.id === "rec-online").custom, true);

  assert.equal(searchSkills(merged, "paper", "线上")[0].id, "rec-online");
  assert.equal(searchSkills(merged, "general", "review")[0].id, "review");
  const f = host.fixture();
  const fields = { id: "reproduce", name: "复现检查", protocol: "核对基线与评测口径。",
    description: "", prompt: "从数据切分开始\n再看随机种子。", contexts: ["paper", "pdf"], requiresFullPdf: true };
  const source = await createCustomSkill(f.app.vault, fields, merged);
  const [reopened] = await loadCustomSkills(f.app.vault);
  assert.equal(reopened.sourcePath, source.path);
  assert.equal(reopened.defaultPrompt, fields.prompt);
  assert.equal(reopened.requiresFullPdf, true);
  assert.deepEqual(reopened.contexts, ["paper", "pdf"]);
  await assert.rejects(createCustomSkill(f.app.vault, fields, [reopened]), /技能 ID 已被使用/);

  // Ingest profiles
  assert.deepEqual(INGEST_PROFILES.map(p => p.id), ["auto", "method", "benchmark", "survey"]);
  assert.equal(INGEST_PROFILES[0].patch, "");
  assert.ok(INGEST_PROFILES.slice(1).every(p => p.patch.length > 20));
}

function testSkillSessionPersistence() {
  const { createChatSessions } = require("../src/ai/sessions.js");
  const { createChatStorage } = require("../src/ai/chat-storage.js");
  const { randomUUID } = require("node:crypto");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pnx-skill-session-"));
  try {
    const vault = { adapter: { getFullPath: () => dir } };
    const context = { type: "general", title: "AI 对话" };
    const storage = createChatStorage(vault);
    const [skill] = READING_SKILLS;
    const paper = { type: "paper", title: "Paper", path: "paper.md" };
    const legacy = { version: 1, createdAt: 1, lastUsed: 1, activeSkill: skill };
    storage.write({ ...legacy, id: randomUUID(), context, draft: "继续解释", turns: [
      { skill, context, question: "上一次问题", reply: "上一次回复", sources: [] },
    ] });
    storage.write({ ...legacy, id: randomUUID(), context: paper, draft: "", turns: [] });
    const restored = createChatSessions(vault);
    const loaded = restored.get(context);
    assert.equal(loaded.activeSkill, undefined);
    assert.equal(loaded.draft, "继续解释");
    assert.equal(loaded.turns[0].skill.protocol, skill.protocol);
    const migrated = restored.get(paper);
    assert.equal(migrated.activeSkill, undefined);
    assert.equal(migrated.draft, skill.defaultPrompt);
    restored.changed(migrated);
    restored.close();
    assert.equal(storage.open(migrated.id).activeSkill, undefined);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function testHistoryContext() {
  const { historyContext } = require("../src/ai/history-context.js");
  const turns = [
    { epoch: 1, done: true, question: "old tokenization", reply: "private epoch boundary" },
    { epoch: 2, done: true, question: "tokenization cold start", reply: "Useful early result on tokenization [8]." },
    ...Array.from({ length: 32 }, (_, i) => ({ epoch: 2, done: true, question: "new turn " + i, reply: "Recent result" })),
  ];
  const prompt = historyContext(turns, 2, true);
  assert.match(prompt, /Useful early result/);
  assert.match(prompt, /new turn 31/);
  assert.doesNotMatch(prompt, /\[8\]|private epoch boundary/);
  assert.equal(historyContext(turns, 2, false), "");
  turns[1].sources = [{ id: 8, path: "a.md", kind: "paper", section: "早期纠错", body: "禁止重放原摘录" },
    { id: 7, path: "a.md", kind: "paper", section: "无关章节" }];
  const edit = historyContext(turns, 2, true, {path: "a.md"});
  assert.match(edit, /早期纠错/);
  assert.doesNotMatch(edit, /禁止重放原摘录|无关章节|private epoch boundary|a\.md/);
  assert.doesNotMatch(historyContext(turns, 2, true, {path: "b.md"}), /早期纠错/);
}

function testPdfOutline() {
  const pages = [
    [
      "My Paper Title",
      "Abstract",
      "We propose a novel method. As shown in Table 1, our model improves accuracy.",
      "1. Introduction",
      "In Figure 1 we illustrate the overview.",
    ].join("\n"),
    [
      "2 Methodology",
      "Figure 1: System architecture of the proposed encoder.",
      "3.1 Attention Mechanism",
    ].join("\n"),
    [
      "4 Experiments",
      "   Table 1: Main comparison results on standard benchmarks.",
      "Conclusion",
    ].join("\n"),
  ];
  const outline = buildPdfOutline(pages);
  assert.equal(outline.pageCount, 3);
  assert.ok(outline.sections.some(s => s.title === "Abstract" && s.page === 1));
  assert.ok(outline.sections.some(s => s.title === "1 Introduction" && s.page === 1));
  assert.ok(outline.sections.some(s => s.title === "2 Methodology" && s.page === 2));
  assert.ok(outline.sections.some(s => s.title === "3.1 Attention Mechanism" && s.page === 2));
  assert.ok(outline.sections.some(s => s.title === "4 Experiments" && s.page === 3));
  assert.ok(outline.sections.some(s => s.title === "Conclusion" && s.page === 3));
  assert.deepEqual(outline.figures.map(f => ({ label: f.label, page: f.page })), [{ label: "Figure 1", page: 2 }]);
  assert.deepEqual(outline.tables.map(t => ({ label: t.label, page: t.page })), [{ label: "Table 1", page: 3 }]);
}

async function testPdfPageImage() {
  // Fast path: DOM canvas capture + cache
  let canvasCalls = 0;
  const fakePdf = { path: "papers/d/p/p.pdf", extension: "pdf", stat: { mtime: 10, size: 123 } };
  const fakeVault = { getAbstractFileByPath: p => p === fakePdf.path ? fakePdf : null, adapter: {} };
  const fakeDataUrl = "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/";
  const first = await renderPdfPageImage(fakeVault, fakePdf.path, 1, {
    captureDomCanvas: () => { canvasCalls++; return fakeDataUrl; },
  });
  assert.equal(first.source, "canvas");
  assert.equal(first.dataUrl, fakeDataUrl);
  const second = await renderPdfPageImage(fakeVault, fakePdf.path, 1, {
    captureDomCanvas: () => { canvasCalls++; return fakeDataUrl; },
  });
  assert.equal(second.dataUrl, fakeDataUrl);
  assert.equal(canvasCalls, 1, "renderPdfPageImage must cache rendered page image");

  // Fallback path: real pdftoppm CLI on a valid generated 1-page PDF
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pnx-pdf-img-"));
  const pdfFile = path.join(tmpDir, "sample.pdf");
  fs.writeFileSync(pdfFile, createMinimalPdfBuffer());
  try {
    const diskPdf = { path: "sample.pdf", extension: "pdf", stat: { mtime: 20, size: fs.statSync(pdfFile).size } };
    const diskVault = {
      getAbstractFileByPath: p => p === "sample.pdf" ? diskPdf : null,
      adapter: { getFullPath: () => pdfFile },
    };
    const rendered = await renderPdfPageImage(diskVault, "sample.pdf", 1, {});
    assert.equal(rendered.source, "pdftoppm");
    assert.match(rendered.dataUrl, /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]{100,}$/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

async function testEvidenceReaderPdfTools() {
  const outline = { pageCount: 5, sections: [{ title: "1 Intro", page: 1 }], figures: [], tables: [] };
  const pdfDoc = { path: "a.pdf", title: "Alpha", pageCount: 5, outline, read: () => "text", search: () => [1] };
  const access = createEvidenceAccess({ papers: [], initialPaths: [], directions: [], pdfPages: [], firstId: 1 });
  const reader = access.start(pdfDoc, {
    renderPdfImage: async (_p, page) => ({ dataUrl: `data:image/jpeg;base64,AAA${page}`, mimeType: "image/jpeg", page }),
  });
  const gotOutline = reader.call("get_pdf_outline", {}, () => { throw new Error("outline must not consume citation quota"); });
  assert.deepEqual(gotOutline, outline);

  const published = [];
  for (const page of [1, 2, 3]) {
    const res = await reader.call("view_pdf_page", { page }, src => published.push(src));
    assert.equal(res.page, page);
    assert.ok(res._image?.dataUrl);
  }
  assert.equal(published.length, 3);
  await assert.rejects(() => Promise.resolve().then(() => reader.call("view_pdf_page", { page: 4 }, () => {})), /最多查看三页/);
}

async function testOpenAiMultimodalAndLoadSkill() {
  const receivedBodies = [];
  let mode = "tool-image";
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", chunk => { raw += chunk; });
    req.on("end", () => {
      const body = JSON.parse(raw);
      receivedBodies.push(body);
      if (mode === "downgrade" && body.messages.some(m => Array.isArray(m.content))) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "image_url is not supported for this model" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      if (mode === "tool-image" && receivedBodies.length === 1) {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "load_skill", arguments: '{"skill":"skim"}' } }] } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 1, id: "c2", function: { name: "view_pdf_page", arguments: '{"page":2}' } }] }, finish_reason: "tool_calls" }] })}\n\n`);
      } else {
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "OK-DONE" }, finish_reason: "stop" }] })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
    });
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  try {
    const client = createOpenAiChat({ baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "sk-test", model: "gpt-test" });

    // Case 1: load_skill + view_pdf_page _image stripping and follow-up user image_url message.
    const r1 = await client.ask("分析第 2 页", () => {}, {
      images: [{ dataUrl: "data:image/jpeg;base64,INIT", label: "第 1 页" }],
      onTool: async (name, args) => {
        if (name === "load_skill") return { id: args.skill, name: "5 分钟速览", protocol: "P" };
        if (name === "view_pdf_page") return { id: 9, page: 2, _image: { dataUrl: "data:image/jpeg;base64,PAGE2", label: "第 2 页" } };
        throw new Error("unexpected tool " + name);
      },
    });
    assert.equal(r1.text, "OK-DONE");
    assert.ok(Array.isArray(receivedBodies[0].messages.at(-1).content), "upfront images must use content array");
    const round2Msgs = receivedBodies[1].messages;
    const toolMsg = round2Msgs.find(m => m.role === "tool" && m.tool_call_id === "c2");
    assert.ok(toolMsg && !toolMsg.content.includes("_image") && JSON.parse(toolMsg.content).imageAttached === true);
    const imgFollowup = round2Msgs.at(-1);
    assert.equal(imgFollowup.role, "user");
    assert.ok(Array.isArray(imgFollowup.content) && imgFollowup.content.some(p => p.type === "image_url" && p.image_url.url === "data:image/jpeg;base64,PAGE2"));

    // Case 2: HTTP 400 unsupported vision automatically downgrades to text-only retry.
    mode = "downgrade";
    receivedBodies.length = 0;
    const r2 = await client.ask("看图", () => {}, {
      images: [{ dataUrl: "data:image/jpeg;base64,AAA", label: "第 1 页" }],
    });
    assert.equal(r2.text, "OK-DONE");
    assert.equal(receivedBodies.length, 2, "must retry once in text-only mode after HTTP 400 vision error");
    assert.equal(typeof receivedBodies[1].messages.at(-1).content, "string");
    client.close();
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

async function testOpenAiGuideProfiles() {
  const f = host.fixture();
  f.app.vault.adapter.getBasePath = () => "/Users/test/Vault";
  const openGuide = require("../src/modals/ai-guide-modal.js").openAiGuide;
  const { createLibraryService } = require("../src/library-service.js");
  const model = require("../src/main.js");
  const service = createLibraryService({ app: f.app, plugin: f.plugin, model });
  const deps = {
    Modal: require("node:vm") && host.Plugin ? class MockModal {
      constructor() { this.modalEl = new host.Element(); this.contentEl = new host.Element(); this.containerEl = new host.Element(); this.titleEl = new host.Element(); }
      setTitle(t) { this.titleEl.setText(t); }
      open() { this.opened = this.onOpen?.(); }
      close() { this.onClose?.(); }
    } : null,
    Notice: class {},
    setIcon: () => {},
    styleModal: () => {},
    copyText: async text => { f._copied = text; },
  };
  const modal = openGuide(f.plugin, deps, service);
  await modal.opened;
  await new Promise(resolve => setImmediate(resolve));
  const input = modal.contentEl.querySelectorAll("input")[0];
  input.value = "https://arxiv.org/abs/2601.00001";
  const select = modal.contentEl.querySelectorAll("select").find(el => el.getAttribute("aria-label") === "论文类型侧重");
  assert.ok(select, "openAiGuide must render paper-type focus select");

  select.value = "auto";
  await host.click(modal, "复制 AI 指令");
  assert.doesNotMatch(f._copied, /论文类型侧重/);

  select.value = "method";
  await host.click(modal, "复制 AI 指令");
  assert.match(f._copied, /论文类型侧重（方法\/模型类）/);
  modal.close();
}

(async () => {
  await testSkillsEngine();
  testSkillSessionPersistence();
  testHistoryContext();
  testPdfOutline();
  await testPdfPageImage();
  await testEvidenceReaderPdfTools();
  await testOpenAiMultimodalAndLoadSkill();
  await testOpenAiGuideProfiles();
  console.log("PASS: test-ai-skills-pdf (automatic skills, custom loader, PageIndex outline, pdftoppm image, multimodal fallback, ingest profiles)");
})().catch(error => {
  console.error(error);
  process.exit(1);
});
