"use strict";

const { createNodeTransport } = require("./openai-chat.js");

const engines = { ai: "对话模型", local: "本机 LibreTranslate", deepl: "DeepL API" };
const caches = new WeakMap();

function translationEngine(settings) {
  return settings?.pdfTranslation || "ai";
}

function translationTarget(text) {
  const han = text.match(/\p{Script=Han}/gu)?.length || 0;
  const words = text.match(/[a-z]+/gi)?.length || 0;
  return han > words ? "en" : "zh";
}

async function machineTranslation(settings, text, signal, request = createNodeTransport()) {
  const engine = translationEngine(settings);
  const batch = Array.isArray(text);
  const target = translationTarget(batch ? text[0] : text);
  const headers = { "Content-Type": "application/json" };
  let url, body;
  if (engine === "local") {
    const port = Number(settings.pdfTranslationPort || 5001);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("请检查本机翻译服务端口。");
    url = "http://127.0.0.1:" + port + "/translate";
    body = { q: text, source: target === "zh" ? "en" : "zh", target, format: "text" };
  } else if (engine === "deepl") {
    const key = settings.pdfDeepLKey?.trim();
    if (!key) throw new Error("请先在 Pinakes 设置中填写 DeepL API 密钥。");
    url = (key.endsWith(":fx") ? "https://api-free.deepl.com" : "https://api.deepl.com") + "/v2/translate";
    headers.Authorization = "DeepL-Auth-Key " + key;
    body = { text: batch ? text : [text], target_lang: target === "zh" ? "ZH-HANS" : "EN-US" };
  } else throw new Error("请在 Pinakes 设置中选择 PDF 翻译服务。");

  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.throwIfAborted();
  signal?.addEventListener("abort", abort, { once: true });
  const timeout = setTimeout(abort, 60000);
  try {
    const res = await request(url, { method: "POST", headers, body: JSON.stringify(body), signal: controller.signal });
    if (!res.ok) {
      if (res.status === 456) throw new Error("DeepL 翻译额度已用完。");
      if (res.status === 403) throw new Error("翻译服务拒绝访问，请检查密钥。");
      throw new Error(engines[engine] + " 翻译失败（HTTP " + res.status + "）。");
    }
    const data = await res.json();
    if (batch) {
      const results = engine === "local" ? data.translatedText : data.translations?.map(row => row?.text);
      if (!Array.isArray(results) || results.length !== text.length ||
          results.some(line => typeof line !== "string" || !line.trim()))
        throw new Error("翻译服务返回的段落与原文不匹配，请重试。");
      return results.map(line => line.trim());
    }
    const result = engine === "local" ? data.translatedText : data.translations?.[0]?.text;
    if (typeof result !== "string" || !result.trim()) throw new Error("没有收到有效译文。");
    return result.trim();
  } catch (error) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw new Error("翻译超时，请缩短选文后重试。");
    if (error.code || error instanceof TypeError || error instanceof SyntaxError)
      throw new Error(engine === "local" ? "请确认本机 LibreTranslate 已启动，端口正确并已安装中英文模型。" : "无法连接 DeepL，请稍后重试。");
    throw error;
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener("abort", abort);
  }
}

// Scope to the current vault's plugin instance. Don't persist paper text or credentials.
async function cachedTranslation(plugin, text, options, askModel) {
  const { signal, model } = options;
  signal?.throwIfAborted();
  const settings = plugin.settings || {};
  const engine = translationEngine(settings);
  const key = JSON.stringify([engine, settings.pdfTranslationPort, engine === "ai" ? [
    settings.aiProvider, settings.aiApiBaseUrl, model || settings.aiModel, settings.aiApiModel,
  ] : null, text]);
  let cache = caches.get(plugin);
  if (!cache) caches.set(plugin, cache = new Map());
  if (cache.has(key)) return cache.get(key);
  const translation = engine === "ai" ? await askModel() : await machineTranslation(settings, text, signal);
  signal?.throwIfAborted();
  if (key.length + translation.length <= 48000) {
    if (cache.size >= 64) cache.delete(cache.keys().next().value);
    cache.set(key, translation);
  }
  return translation;
}

function clearMemoryCache(plugin) { caches.delete(plugin); }

module.exports = { engines, translationEngine, translationTarget, machineTranslation, cachedTranslation, clearMemoryCache };
