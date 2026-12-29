"use strict";

const { CHAT_TOOLS, CHAT_INSTRUCTIONS } = require("./instructions.js");
const { historyMessages } = require("./history-context.js");

const MAX_TOOL_ROUNDS = 8;

function normalizeBaseUrl(raw) {
  const value = String(raw || "").trim().replace(/\/+$/, "");
  if (!value) throw new Error("请先在设置中填写 API Base URL（例如 https://api.openai.com/v1）。");
  let parsed;
  try { parsed = new URL(value); } catch (_) {
    throw new Error("API Base URL 格式无效，请填写完整的 http:// 或 https:// 地址。");
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error("API Base URL 仅支持 http:// 或 https:// 协议。");
  }
  return value;
}

function isLocalHost(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1";
  } catch (_) {
    return false;
  }
}

function httpErrorMessage(status, detail) {
  const suffix = detail ? `（${String(detail).slice(0, 120)}）` : "";
  if (status === 401 || status === 403) return new Error("API 鉴权失败，请检查 API Key 和权限设置。" + suffix);
  if (status === 404) return new Error("找不到对应的接口地址或模型，请检查 Base URL 和模型名称。" + suffix);
  if (status === 429) return new Error("API 额度或请求频率达到上限，请稍后重试。" + suffix);
  return new Error(`模型服务返回错误（HTTP ${status}），请检查配置后重试。${suffix}`);
}

function formatOpenAiTools() {
  return CHAT_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema,
    },
  }));
}

async function readErrorBody(response) {
  try {
    const text = await response.text();
    try {
      const json = JSON.parse(text);
      return json?.error?.message || json?.message || text;
    } catch (_) {
      return text;
    }
  } catch (_) {
    return "";
  }
}

async function consumeSseStream(response, { onDelta, onToolDelta, onActivity, onUsage, shouldStop }) {
  const contentType = response.headers?.get?.("content-type") || "";
  if (contentType && !/event-stream/i.test(contentType) && /json/i.test(contentType)) {
    const json = await response.json();
    if (json?.usage) onUsage?.(json.usage);
    const choice = json?.choices?.[0];
    const message = choice?.message || {};
    if (message.content) onDelta(String(message.content));
    if (Array.isArray(message.tool_calls)) {
      message.tool_calls.forEach((tc, index) => onToolDelta({
        index,
        id: tc.id,
        function: tc.function,
      }));
    }
    return choice?.finish_reason || (message.tool_calls?.length ? "tool_calls" : "stop");
  }

  const body = response.body;
  if (!body || typeof body.getReader !== "function") {
    throw new Error("当前运行环境不支持流式响应读取。");
  }
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finishReason = "";

  const processLine = (rawLine) => {
    const line = rawLine.trim();
    if (!line || line.startsWith(":") || !line.startsWith("data:")) return;
    const payload = line.slice(5).trim();
    if (payload === "[DONE]") {
      if (!finishReason) finishReason = "stop";
      return;
    }
    let event;
    try { event = JSON.parse(payload); } catch (_) { return; }
    if (event?.error?.message) throw new Error(event.error.message);
    if (event?.usage) onUsage?.(event.usage);
    const choice = event?.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || {};
    if (typeof delta.content === "string" && delta.content) onDelta(delta.content);
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) onToolDelta(tc);
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  try {
    while (true) {
      if (shouldStop?.()) break;
      const { value, done } = await reader.read();
      if (done) break;
      onActivity();
      buffer += decoder.decode(value, { stream: true });
      let newlineIndex;
      while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newlineIndex);
        buffer = buffer.slice(newlineIndex + 1);
        processLine(line);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim()) processLine(buffer);
  } finally {
    try { reader.releaseLock?.(); } catch (_) { /* noop */ }
  }
  return finishReason || "stop";
}

function abortError() {
  const err = new Error("aborted");
  err.name = "AbortError";
  return err;
}

/**
 * Node / Electron 原生 HTTP(S) 流式传输层：绕过 Obsidian 渲染进程对
 * `app://obsidian.md` 的 CORS 限制，同时保留逐块 SSE 流式读取与 AbortSignal 取消。
 * 浏览器 / 移动端环境返回 null，由调用方自动回退至 globalThis.fetch。
 */
function createNodeTransport() {
  let http, https;
  try {
    http = require("http");
    https = require("https");
  } catch (_) {
    return null;
  }
  if (typeof http?.request !== "function" || typeof https?.request !== "function") return null;

  return function nodeFetch(rawUrl, init = {}) {
    return new Promise((resolve, reject) => {
      let target;
      try { target = new URL(rawUrl); } catch (err) { reject(err); return; }
      const transport = target.protocol === "https:" ? https : http;
      const signal = init.signal;
      if (signal?.aborted) { reject(abortError()); return; }

      let settled = false;
      const failOnce = (err) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const req = transport.request(target, {
        method: init.method || "GET",
        headers: init.headers || {},
      }, (res) => {
        const status = res.statusCode || 0;
        const ok = status >= 200 && status < 300;
        const rawHeaders = res.headers || {};
        const headers = {
          get(name) {
            const val = rawHeaders[String(name || "").toLowerCase()];
            return Array.isArray(val) ? val.join(", ") : val || "";
          },
        };

        const cleanupAbort = () => signal?.removeEventListener?.("abort", onAbort);
        const queue = [];
        const waiters = [];
        let ended = false;
        let streamError = null;

        const drain = () => {
          while (waiters.length) {
            const waiter = waiters.shift();
            if (queue.length) waiter.resolve({ value: queue.shift(), done: false });
            else if (streamError) waiter.reject(streamError);
            else if (ended) waiter.resolve({ value: undefined, done: true });
            else { waiters.unshift(waiter); break; }
          }
        };

        res.on("data", (chunk) => {
          const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
          queue.push(bytes);
          drain();
        });
        res.on("end", () => {
          ended = true;
          cleanupAbort();
          drain();
        });
        res.on("error", (err) => {
          streamError = signal?.aborted ? abortError() : err;
          cleanupAbort();
          drain();
        });
        res.on("close", () => {
          if (!ended && !streamError) {
            if (signal?.aborted) streamError = abortError();
            else ended = true;
          }
          cleanupAbort();
          drain();
        });

        const readAll = async () => {
          const parts = [];
          let total = 0;
          const reader = response.body.getReader();
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            parts.push(value);
            total += value.byteLength;
          }
          const merged = new Uint8Array(total);
          let offset = 0;
          for (const part of parts) { merged.set(part, offset); offset += part.byteLength; }
          return new TextDecoder("utf-8").decode(merged);
        };

        const response = {
          ok,
          status,
          headers,
          body: {
            getReader() {
              return {
                read() {
                  if (queue.length) return Promise.resolve({ value: queue.shift(), done: false });
                  if (streamError) return Promise.reject(streamError);
                  if (ended) return Promise.resolve({ value: undefined, done: true });
                  return new Promise((resWait, rejWait) => waiters.push({ resolve: resWait, reject: rejWait }));
                },
                releaseLock() {},
              };
            },
          },
          text: readAll,
          async json() { return JSON.parse(await readAll()); },
        };

        if (!settled) {
          settled = true;
          resolve(response);
        }
      });

      const onAbort = () => {
        req.destroy(abortError());
        failOnce(abortError());
      };
      signal?.addEventListener?.("abort", onAbort, { once: true });

      req.on("error", (err) => {
        signal?.removeEventListener?.("abort", onAbort);
        failOnce(signal?.aborted ? abortError() : err);
      });

      if (init.body != null) req.write(init.body);
      req.end();
    });
  };
}

function createOpenAiChat({ standalone = false, baseUrl = "", apiKey = "", model = "", idleTimeoutMs = 120000 } = {}, fetchImpl = undefined) {
  const requestImpl = fetchImpl || createNodeTransport() || globalThis.fetch;
  const configuredModel = String(model || "").trim();
  const key = String(apiKey || "").trim();
  const history = [];
  let requestUsage = true;
  let active = null;
  let disposed = false;

  function validateConfig() {
    if (disposed) throw new Error("对话已关闭。");
    if (typeof requestImpl !== "function") throw new Error("当前环境缺少网络请求能力，无法连接模型服务。");
    const url = normalizeBaseUrl(baseUrl);
    if (!key && !isLocalHost(url)) {
      throw new Error("请先在设置中填写 API Key（本地 localhost 服务可留空）。");
    }
    return url;
  }

  function headers(withJson = false) {
    const out = {};
    if (withJson) out["Content-Type"] = "application/json";
    if (key) out.Authorization = `Bearer ${key}`;
    return out;
  }

  async function connect() {
    validateConfig();
    return { model: configuredModel, provider: "openai", effort: "" };
  }

  async function listModels() {
    const url = validateConfig();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    timer.unref?.();
    try {
      const response = await requestImpl(`${url}/models`, {
        method: "GET",
        headers: headers(false),
        signal: controller.signal,
      });
      if (!response.ok) {
        if ((response.status === 404 || response.status === 405) && configuredModel) {
          return {
            defaultModel: configuredModel,
            defaultEffort: "",
            models: [{ id: configuredModel, label: configuredModel, efforts: [] }],
          };
        }
        throw httpErrorMessage(response.status, await readErrorBody(response));
      }
      const data = await response.json();
      const items = Array.isArray(data?.data) ? data.data : Array.isArray(data?.models) ? data.models : [];
      const models = [];
      const seen = new Set();
      for (const entry of items) {
        const id = typeof entry === "string" ? entry : entry?.id || entry?.name;
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({ id, label: entry?.display_name || entry?.name || id, efforts: [] });
      }
      if (configuredModel && !seen.has(configuredModel)) {
        models.unshift({ id: configuredModel, label: configuredModel, efforts: [] });
      }
      return {
        defaultModel: configuredModel || models[0]?.id || "",
        defaultEffort: "",
        models,
      };
    } catch (error) {
      if (error.name === "AbortError") throw new Error("读取模型列表超时，请检查网络和 Base URL。");
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  function buildUserContent(text, imgs) {
    if (!Array.isArray(imgs) || !imgs.length) return text;
    return [
      { type: "text", text },
      ...imgs.map(img => ({ type: "image_url", image_url: { url: img.dataUrl, detail: "auto" } })),
    ];
  }

  function downgradeImages(messages) {
    let changed = false;
    for (const msg of messages) {
      if (msg.role === "user" && Array.isArray(msg.content)) {
        const text = msg.content.filter(part => part.type === "text").map(part => part.text).join("\n");
        msg.content = text + "\n（注：当前模型不支持图像输入，已自动切换为纯文本模式）";
        changed = true;
      }
    }
    return changed;
  }

  function ask(prompt, onText = () => {}, { question = prompt, model: reqModel, images = [], onStarted, onTool, prepareEvidence, messageHistory } = {}) {
    if (active) return Promise.reject(new Error("请等待当前回复结束。"));
    const url = (() => {
      try { return validateConfig(); } catch (err) { return err; }
    })();
    if (url instanceof Error) return Promise.reject(url);

    const selectedModel = String(reqModel || configuredModel || "").trim();
    if (!selectedModel) return Promise.reject(new Error("请先在设置或对话框中选择一个模型名称。"));

    const controller = new AbortController();
    const turn = {
      controller,
      stopping: false,
      idleTimer: null,
      text: "",
      watch() {
        clearTimeout(turn.idleTimer);
        turn.idleTimer = setTimeout(() => {
          turn.timedOut = true;
          controller.abort();
        }, idleTimeoutMs);
        turn.idleTimer.unref?.();
      },
    };
    active = turn;

    return (async () => {
      const messages = [{ role: "system", content: standalone ? "仅按本轮要求处理提供的文本，不使用工具。" : CHAT_INSTRUCTIONS }];
      // The view owns the current epoch. An empty array explicitly starts a new one.
      const previous = messageHistory ?? history;
      for (const item of previous) {
        messages.push({ role: "user", content: item.question });
        messages.push({ role: "assistant", content: item.answer });
      }
      const current = previous.length && prepareEvidence?.standalone ? prepareEvidence.standalone() : prompt;
      messages.push({ role: "user", content: buildUserContent(current, images) });

      const tools = !standalone && onTool ? formatOpenAiTools() : undefined;
      let started = false;
      let visionAllowed = true;
      let usage = { input: 0, output: 0, cached: 0 };

      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        if (turn.stopping) return { text: turn.text, interrupted: true };
        turn.watch();
        let response;
        for (let attempt = 0; attempt < 3; attempt++) {
          const body = {
            model: selectedModel,
            messages,
            stream: true,
            ...(requestUsage ? { stream_options: { include_usage: true } } : {}),
            ...(tools ? { tools, tool_choice: "auto" } : {}),
          };
          response = await requestImpl(`${url}/chat/completions`, {
            method: "POST",
            headers: headers(true),
            body: JSON.stringify(body),
            signal: controller.signal,
          });
          if (response.ok) break;
          const detail = await readErrorBody(response);
          if (requestUsage && [400, 422].includes(response.status) && /stream_options|include_usage/i.test(detail)) {
            requestUsage = false;
            continue;
          }
          if (response.status === 400 && visionAllowed &&
              /image_url|image|vision|multimodal|content.*string/i.test(detail) &&
              downgradeImages(messages)) {
            visionAllowed = false;
            continue;
          }
          throw httpErrorMessage(response.status, detail);
        }
        if (!started) {
          started = true;
          onStarted?.();
        }
        let roundText = "";
        const toolCalls = new Map();
        let counts;
        const finishReason = await consumeSseStream(response, {
          onUsage: value => { counts = value; },
          onActivity: () => turn.watch(),
          shouldStop: () => turn.stopping,
          onDelta: (chunk) => {
            roundText += chunk;
            turn.text += chunk;
            onText(turn.text);
          },
          onToolDelta: (tc) => {
            const index = Number.isInteger(tc.index) ? tc.index : 0;
            const current = toolCalls.get(index) || {
              id: tc.id || `call_${round}_${index}`,
              type: "function",
              function: { name: "", arguments: "" },
            };
            if (tc.id) current.id = tc.id;
            if (tc.function?.name) current.function.name += tc.function.name;
            if (tc.function?.arguments) current.function.arguments += tc.function.arguments;
            toolCalls.set(index, current);
          },
        });

        const calls = [...toolCalls.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, call]) => call)
          .filter((call) => call.function.name);

        // Each tool round is a distinct request. Hide incomplete totals.
        if (usage && [counts?.prompt_tokens, counts?.completion_tokens].every(n => Number.isSafeInteger(n) && n >= 0)) {
          usage.input += counts.prompt_tokens;
          usage.output += counts.completion_tokens;
          const cached = counts.prompt_tokens_details?.cached_tokens;
          if (usage.cached != null && Number.isSafeInteger(cached) && cached >= 0 && cached <= counts.prompt_tokens)
            usage.cached += cached;
          else delete usage.cached;
        } else usage = null;
        if (turn.stopping) return { text: turn.text, interrupted: true };
        if (!calls.length || !onTool || finishReason === "length") {
          break;
        }
        messages.push({
          role: "assistant",
          content: roundText || null,
          tool_calls: calls,
        });
        const pendingImages = [];
        for (const call of calls) {
          if (turn.stopping) return { text: turn.text, interrupted: true };
          let resultText;
          try {
            const parsedArgs = call.function.arguments ? JSON.parse(call.function.arguments) : {};
            if (!CHAT_TOOLS.some((item) => item.name === call.function.name)) {
              throw new Error("本轮未授权此工具。");
            }
            const output = await onTool(call.function.name, parsedArgs);
            if (output && typeof output === "object" && output._image) {
              const { _image, ...cleanOutput } = output;
              if (visionAllowed && _image?.dataUrl) {
                pendingImages.push(_image);
                resultText = JSON.stringify({ ...cleanOutput, imageAttached: true });
              } else {
                resultText = JSON.stringify({
                  ...cleanOutput,
                  imageAttached: false,
                  note: "当前模型不支持图像输入，请改用 read_authorized_pdf 读取文字摘录。",
                });
              }
            } else {
              resultText = JSON.stringify(output);
            }
          } catch (error) {
            resultText = JSON.stringify({ error: error.message || String(error) });
          }
          messages.push({
            role: "tool",
            tool_call_id: call.id,
            content: resultText,
          });
        }
        if (pendingImages.length) {
          messages.push({
            role: "user",
            content: buildUserContent(
              "以下是工具渲染的 PDF 页面图像：" + pendingImages.map(i => i.label).join("；"),
              pendingImages
            ),
          });
        }
      }

      if (turn.text && !messageHistory) {
        history.push({ question, answer: turn.text });
      }
      return { text: turn.text, interrupted: false, ...(usage ? { usage } : {}) };
    })().catch((error) => {
      if (turn.stopping) return { text: turn.text, interrupted: true };
      if (turn.timedOut) throw new Error("模型服务长时间没有响应，已结束本轮。可以重新发送。");
      if (error.name === "AbortError") return { text: turn.text, interrupted: true };
      if (/fetch failed|network|ECONNREFUSED|ENOTFOUND/i.test(error.message || "")) {
        throw new Error("无法连接模型服务，请检查网络和 Base URL 后重试。");
      }
      throw error;
    }).finally(() => {
      clearTimeout(turn.idleTimer);
      if (active === turn) active = null;
    });
  }

  async function interrupt() {
    const turn = active;
    if (!turn) return;
    turn.stopping = true;
    clearTimeout(turn.idleTimer);
    turn.controller.abort();
  }

  return {
    historyMessages,
    connect,
    listModels,
    ask,
    interrupt,
    close() {
      disposed = true;
      if (active) {
        active.stopping = true;
        clearTimeout(active.idleTimer);
        active.controller.abort();
      }
    },
  };
}

module.exports = { createOpenAiChat, createNodeTransport, normalizeBaseUrl };
