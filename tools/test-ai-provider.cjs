"use strict";

const assert = require("node:assert/strict");
const { createOpenAiChat, normalizeBaseUrl } = require("../src/ai/openai-chat.js");
const { AI_PROVIDERS, createAiProvider, aiProviderVersion } = require("../src/ai/provider.js");

function sseResponse(chunks, status = 200) {
  const encoder = new TextEncoder();
  let index = 0;
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => name.toLowerCase() === "content-type" ? "text/event-stream" : "" },
    body: {
      getReader() {
        return {
          async read() {
            if (index >= chunks.length) return { value: undefined, done: true };
            return { value: encoder.encode(chunks[index++]), done: false };
          },
          releaseLock() {},
        };
      },
    },
    async text() { return chunks.join(""); },
  };
}

async function run() {
  let passed = 0;
  const test = async (name, fn) => {
    await fn();
    passed++;
    console.log("  ✓ " + name);
  };

  await test("URL normalization rejects invalid protocols and trims trailing slashes", async () => {
    assert.equal(normalizeBaseUrl("https://api.example.com/v1///"), "https://api.example.com/v1");
    assert.throws(() => normalizeBaseUrl("ftp://example.com"), /http/);
    assert.throws(() => normalizeBaseUrl(""), /Base URL/);
  });

  await test("SSE streaming concatenates fragmented chunks and triggers onText", async () => {
    const mockFetch = async (url, init) => {
      assert.equal(url, "https://api.test/v1/chat/completions");
      assert.equal(init.headers.Authorization, "Bearer sk-test");
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"你好"},"finish_reason":null}]}\n\n',
        'data: {"choices":[{"delta":{"content":"，Pinakes"},"finish_reason":null}]}\n',
        '\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\ndata: [DONE]\n',
      ]);
    };
    const seen = [];
    const client = createOpenAiChat({ baseUrl: "https://api.test/v1", apiKey: "sk-test", model: "gpt-test" }, mockFetch);
    const result = await client.ask("Hi", (text) => seen.push(text));
    assert.equal(result.text, "你好，Pinakes");
    assert.equal(result.interrupted, false);
    assert.deepEqual(seen, ["你好", "你好，Pinakes"]);
  });

  await test("Usage options fall back for older APIs and follow-ups carry standalone evidence", async () => {
    const calls = [];
    const client = createOpenAiChat({ baseUrl: "http://localhost:11434/v1", model: "test" }, async (_, init) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (body.stream_options) return sseResponse(["unsupported stream_options"], 400);
      return sseResponse(['data: {"choices":[{"delta":{"content":"ok"}}]}\n']);
    });
    await client.ask("initial");
    const result = await client.ask("full prompt", undefined, { prepareEvidence: { standalone: () => "current evidence" } });
    assert.equal(calls.length, 3);
    assert.equal(calls.at(-1).messages.at(-1).content, "current evidence");
    assert.equal(result.usage, undefined);
  });

  await test("Note edits send the discussion once, preserving corrections across client restarts", async () => {
    const { fixture, click } = require("./test-host.cjs");
    const f = fixture();
    const path = "papers/test/【2026】a/【2026】a.md";
    f.contents.set(path, "---\nkind: paper\ntitle: Example\n---\n## 整体综述\n摘要\n## 论文细节\n实验条件\n");
    await f.plugin.onload();
    const requests = [];
    let version = 1;
    f.plugin.aiConnectionVersion = async () => version;
    f.plugin.createAiClient = () => {
      const client = createOpenAiChat({ baseUrl: "http://localhost:11434/v1", model: "test" }, async (_, init) => {
        requests.push(JSON.parse(init.body).messages);
        return sseResponse(['data: {"choices":[{"delta":{"content":"Answer-' + requests.length + ' [1]"}}]}\n']);
      });
      client.listModels = async () => ({ models: [] });
      return client;
    };
    const chat = await f.plugin.revealAiChat({ type: "paper", path, title: "Example" });
    const send = async question => {
      const count = requests.length;
      chat.input.value = question;
      chat.input.events.input();
      await click(chat, "发送");
      assert.equal(requests.length, count + 1, chat.session.turns.at(-1)?.phase);
      return requests.at(-1);
    };
    try {
      await send("先解释原有假设");
      await send("更正为按请求统计");
      const edit = await send("结合刚才的讨论完善论文细节");
      assert.equal(edit.length, 6);
      assert.deepEqual(edit.map(m => m.role), ["system", "user", "assistant", "user", "assistant", "user"]);
      assert.match(edit.at(-1).content, /propose_note_edits/);
      assert.match(edit[2].content, /recheck/);
      assert.doesNotMatch(edit[2].content, /\[1\]|papers\/test/);
      const checkOnce = messages => {
        const json = JSON.stringify(messages);
        for (const word of ["先解释原有假设", "更正为按请求统计", "Answer-1", "Answer-2"])
          assert.equal(json.split(word).length - 1, 1, word);
      };
      checkOnce(edit);
      f.plugin.chatSessions.release(chat.session);
      checkOnce(await send("继续说明限制"));
      checkOnce(await send("再次解释"));
      version++;
      const afterChange = await send("继续说明限制");
      assert.equal(afterChange.length, 2);
      assert.doesNotMatch(JSON.stringify(afterChange), /Answer-|更正为按请求统计/);
    } finally {
      chat.onClose();
      f.plugin.chatSessions.close();
    }
  });

  await test("Multi-turn tool_calls execute authorized tool and feed result back", async () => {
    const calls = [];
    let round = 0;
    const mockFetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      calls.push(payload);
      if (++round === 1) {
        return sseResponse([
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"tc1","function":{"name":"search_papers","arguments":"{\\"query\\":\\"OR"}}]}}]}\n\n',
          'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"BIT\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
          'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":18,"prompt_tokens_details":{"cached_tokens":54}}}\n',
          'data: [DONE]\n\n',
        ]);
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"找到 1 篇论文。"},"finish_reason":"stop"}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":120,"completion_tokens":18,"prompt_tokens_details":{"cached_tokens":54}}}\n',
          'data: [DONE]\n\n',
      ]);
    };
    const toolInvocations = [];
    const client = createOpenAiChat({ baseUrl: "http://localhost:11434/v1", model: "local-llm" }, mockFetch);
    const res = await client.ask("找 ORBIT", () => {}, {
      onTool: (name, args) => {
        toolInvocations.push({ name, args });
        return { matches: [{ paper: 1, title: "ORBIT" }] };
      },
    });
    assert.deepEqual(res.usage, { input: 240, output: 36, cached: 108 });
    assert.equal(res.text, "找到 1 篇论文。");
    assert.deepEqual(toolInvocations, [{ name: "search_papers", args: { query: "ORBIT" } }]);
    const secondMessages = calls[1].messages;
    const toolMsg = secondMessages.find((m) => m.role === "tool");
    assert.ok(toolMsg && toolMsg.tool_call_id === "tc1" && toolMsg.content.includes("ORBIT"));
  });

  await test("listModels parses catalog and falls back cleanly on 404 when model is configured", async () => {
    const okFetch = async () => ({
      ok: true, status: 200,
      async json() { return { data: [{ id: "m-1" }, { id: "m-2" }] }; },
    });
    const c1 = createOpenAiChat({ baseUrl: "https://api.test/v1", apiKey: "k" }, okFetch);
    const catalog = await c1.listModels();
    assert.deepEqual(catalog.models.map((m) => m.id), ["m-1", "m-2"]);

    const notFoundFetch = async () => ({
      ok: false, status: 404,
      async text() { return "not found"; },
    });
    const c2 = createOpenAiChat({ baseUrl: "https://api.test/v1", apiKey: "k", model: "custom-model" }, notFoundFetch);
    const fallback = await c2.listModels();
    assert.deepEqual(fallback.models.map((m) => m.id), ["custom-model"]);
  });

  await test("HTTP 401 and 429 map to clear Chinese errors", async () => {
    const make = (status) => createOpenAiChat({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m" }, async () => ({
      ok: false, status, async text() { return JSON.stringify({ error: { message: "boom" } }); },
    }));
    await assert.rejects(() => make(401).ask("hi"), /鉴权失败/);
    await assert.rejects(() => make(429).ask("hi"), /上限/);
  });

  await test("interrupt aborts in-flight stream cleanly", async () => {
    const mockFetch = async (_url, { signal }) => ({
      ok: true, status: 200,
      headers: { get: () => "text/event-stream" },
      body: {
        getReader() {
          let sent = false;
          return {
            async read() {
              if (!sent) {
                sent = true;
                return { value: new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'), done: false };
              }
              if (signal.aborted) throw Object.assign(new Error("aborted"), { name: "AbortError" });
              await new Promise((_resolve, reject) => {
                signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
              });
            },
            releaseLock() {},
          };
        },
      },
    });
    const client = createOpenAiChat({ baseUrl: "https://api.test/v1", apiKey: "k", model: "m" }, mockFetch);
    const promise = client.ask("hi", () => { client.interrupt(); });
    const res = await promise;
    assert.equal(res.interrupted, true);
    assert.equal(res.text, "partial");
  });

  await test("provider abstraction switches cleanly and never leaks API keys in version", async () => {
    assert.deepEqual(AI_PROVIDERS.map((p) => p.id), ["codex", "openai"]);
    const secret = "sk-super-secret-value-12345";
    const version = await aiProviderVersion({
      aiProvider: "openai",
      aiApiBaseUrl: "https://api.test/v1",
      aiApiKey: secret,
      aiApiModel: "gpt-test",
    });
    assert.ok(!version.includes(secret), "API key must never appear in connection version");
    const v2 = await aiProviderVersion({
      aiProvider: "openai",
      aiApiBaseUrl: "https://api.test/v1",
      aiApiKey: "sk-different-key",
      aiApiModel: "gpt-test",
    });
    assert.notEqual(version, v2);
    const client = createAiProvider({ aiProvider: "openai", aiApiBaseUrl: "https://api.test/v1", aiApiKey: secret, aiApiModel: "m" }, { fetch: async () => ({ ok: true }) });
    assert.equal(typeof client.ask, "function");
    assert.equal(typeof client.listModels, "function");
    assert.equal(typeof client.interrupt, "function");
  });

  await test("Node HTTP loopback transport streams SSE without fetch/CORS and supports interrupt", async () => {
    const http = require("node:http");
    const server = http.createServer((req, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "loopback-model" }] }));
        return;
      }
      if (req.url === "/v1/chat/completions") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write('data: {"choices":[{"delta":{"content":"流式"}}]}\n\n');
        setTimeout(() => {
          if (!res.destroyed) {
            res.write('data: {"choices":[{"delta":{"content":"完成"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
            res.end();
          }
        }, 15);
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address();
      const client = createOpenAiChat({ baseUrl: `http://127.0.0.1:${port}/v1`, model: "loopback-model" });
      const catalog = await client.listModels();
      assert.deepEqual(catalog.models.map((m) => m.id), ["loopback-model"]);
      const deltas = [];
      const res = await client.ask("hello", (text) => deltas.push(text));
      assert.equal(res.text, "流式完成");
      assert.equal(res.interrupted, false);
      assert.deepEqual(deltas, ["流式", "流式完成"]);

      const aborted = await client.ask("abort-me", () => { client.interrupt(); });
      assert.equal(aborted.interrupted, true);
      assert.equal(aborted.text, "流式");
    } finally {
      server.close();
    }
  });

  console.log(`All ${passed} AI provider workflows passed.`);
}

run().catch((error) => { console.error(error); process.exitCode = 1; });
