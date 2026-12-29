"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { translateSelection } = require("../src/ai/pdf-study.js");
const { machineTranslation } = require("../src/ai/pdf-translation.js");

test("local PDF translation uses only loopback, no model, no retransmission on reread", async t => {
  let calls = 0;
  const server = http.createServer(async (req, res) => {
    calls++;
    let data = "";
    for await (const chunk of req) data += chunk;
    assert.equal(req.url, "/translate");
    assert.deepEqual(JSON.parse(data), { q: "Evidence", source: "en", target: "zh", format: "text" });
    res.end(JSON.stringify({ translatedText: "证据" }));
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const settings = { pdfTranslation: "local", pdfTranslationPort: String(server.address().port) };
  const plugin = { settings, createAiClient() { assert.fail("model must not run"); } };
  assert.equal(await translateSelection(plugin, " Evidence "), "证据");
  assert.equal(await translateSelection(plugin, "Evidence"), "证据");
  assert.equal(calls, 1);
  await assert.rejects(translateSelection(plugin, "Evidence", { signal: AbortSignal.abort() }), { name: "AbortError" });
  settings.pdfTranslationPort = "5000@example.org";
  await assert.rejects(translateSelection(plugin, "Evidence"), /端口/);
  settings.pdfTranslation = "deepl";
  await assert.rejects(translateSelection(plugin, "Evidence"), /密钥/);
});

test("DeepL selects the correct endpoint, language and never passes keys in the body", async () => {
  for (const [key, host] of [["demo:fx", "api-free"], ["demo", "api"]]) {
    const settings = { pdfTranslation: "deepl", pdfDeepLKey: key };
    const translated = await machineTranslation(settings, "论文", undefined, async (url, init) => {
      assert.equal(url, "https://" + host + ".deepl.com/v2/translate");
      assert.equal(init.headers.Authorization, "DeepL-Auth-Key " + key);
      assert.deepEqual(JSON.parse(init.body), { text: ["论文"], target_lang: "EN-US" });
      return { ok: true, json: async () => ({ translations: [{ text: "paper" }] }) };
    });
    assert.equal(translated, "paper");
    await assert.rejects(machineTranslation(settings, "hello", undefined, async () => ({ status: 456 })), /额度/);
  }
});

test("model translations cache only successful results within this instance and model", async () => {
  let calls = 0;
  const plugin = { settings: {}, createAiClient: () => ({
    ask: async () => ({ text: ++calls === 1 ? "" : "结果" }), close() {},
  }) };
  await assert.rejects(translateSelection(plugin, "Results"), /没有返回/);
  await translateSelection(plugin, "Results");
  await translateSelection(plugin, "Results");
  assert.equal(calls, 2);
  plugin.settings.aiModel = "another";
  await translateSelection(plugin, "Results");
  await translateSelection({ ...plugin }, "Results");
  assert.equal(calls, 4);
});
