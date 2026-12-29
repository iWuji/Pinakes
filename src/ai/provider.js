"use strict";

const { createCodexChat, codexConfigVersion } = require("../codex-chat.js");
const { createOpenAiChat } = require("./openai-chat.js");

const AI_PROVIDERS = [
  { id: "codex", label: "本机 Codex CLI" },
  { id: "openai", label: "OpenAI 兼容 API" },
];

// 生成不泄露 API Key 明文的轻量指纹（兼容无 node:crypto 的浏览器/App 环境）。
function secretFingerprint(secret) {
  const input = String(secret || "");
  if (!input) return "none";
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${input.length}:${(h2 >>> 0).toString(16)}${(h1 >>> 0).toString(16)}`;
}

function createAiProvider(settings = {}, deps = {}) {
  const provider = settings.aiProvider === "openai" ? "openai" : "codex";
  if (provider === "openai") {
    return createOpenAiChat({
      standalone: deps.tools === false,
      baseUrl: settings.aiApiBaseUrl,
      apiKey: settings.aiApiKey,
      model: settings.aiApiModel,
      idleTimeoutMs: deps.idleTimeoutMs,
    }, deps.fetch);
  }
  return createCodexChat({
    tools: deps.tools,
    executable: settings.aiExecutable,
    model: settings.aiModel,
    directory: settings.aiConfigDirectory,
    fullAccessCwd: deps.fullAccessCwd,
    idleTimeoutMs: deps.idleTimeoutMs,
    stopTimeoutMs: deps.stopTimeoutMs,
  }, deps.spawn);
}

async function aiProviderVersion(settings = {}) {
  const provider = settings.aiProvider === "openai" ? "openai" : "codex";
  if (provider === "openai") {
    return JSON.stringify([
      "openai",
      String(settings.aiApiBaseUrl || "").trim(),
      secretFingerprint(settings.aiApiKey),
      String(settings.aiApiModel || "").trim(),
    ]);
  }
  return JSON.stringify([
    "codex",
    settings.aiExecutable || "",
    settings.aiModel || "",
    await codexConfigVersion(settings.aiConfigDirectory),
  ]);
}

module.exports = { AI_PROVIDERS, createAiProvider, aiProviderVersion, secretFingerprint };
