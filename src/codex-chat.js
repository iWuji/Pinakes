"use strict";

const { spawn, execFileSync } = require("child_process");
const { createInterface } = require("readline");
const { delimiter, isAbsolute, join } = require("path");
const { stat } = require("fs").promises;
const { homedir, tmpdir } = require("os");
const { CHAT_TOOLS, chatInstructions } = require("./ai/instructions.js");
const CHAT_ARGS = [
  "app-server", "--listen", "stdio://",
  "-c", "features.apps=false",
  "-c", "features.multi_agent=false", "-c", "features.plugins=false",
  "-c", "features.memories=false", "-c", "features.view_image=false",
  "-c", "features.hooks=false",
  "-c", "mcp_servers={}",
];

function useMacSystemProxy(env) {
  if (process.platform !== "darwin" || ((env.https_proxy || env.HTTPS_PROXY) && (env.http_proxy || env.HTTP_PROXY))) return;
  let settings;
  try {
    settings = execFileSync("/usr/sbin/scutil", ["--proxy"], { encoding: "utf8", timeout: 1000, maxBuffer: 65536, stdio: ["ignore", "pipe", "ignore"] });
  } catch (_) { return; }
  const fields = new Map([...settings.matchAll(/^\s*([A-Za-z]+) : ([^\r\n]+)$/gm)]
    .map(([, key, value]) => [key, value.trim()]));
  let configured = false;
  for (const scheme of ["HTTP", "HTTPS"]) {
    const variable = scheme + "_PROXY";
    if (env[variable] || env[variable.toLowerCase()] || fields.get(scheme + "Enable") !== "1") continue;
    const name = fields.get(scheme + "Proxy") || "";
    const port = fields.get(scheme + "Port") || "";
    if (!/^[\w.:[\]-]+$/.test(name) || !/^\d+$/.test(port)) continue;
    const hostname = name.includes(":") && !name.startsWith("[") ? `[${name}]` : name;
    env[variable] = `http://${hostname}:${port}`;
    configured = true;
  }
  if (configured && !env.NO_PROXY && !env.no_proxy) {
    const body = settings.match(/ExceptionsList : <array> \{([^}]*)\}/)?.[1] || "";
    const exceptions = [...body.matchAll(/^\s*\d+ : ([^\r\n]+)$/gm)].map(([, rule]) => rule.trim().replace(/^\*\./, "."));
    env.NO_PROXY = [...new Set(["localhost", "127.0.0.1", "::1", ...exceptions.filter(rule => /^[\w.:[\]/-]+$/.test(rule))])].join(",");
  }
}

function codexHome(directory) {
  const configured = String(directory || "").trim();
  if (configured && !isAbsolute(configured)) throw new Error("请输入 Codex 配置目录的绝对路径，或留空使用默认目录。");
  return configured || process.env.CODEX_HOME || join(homedir(), ".codex");
}

async function codexConfigVersion(directory) {
  const home = codexHome(directory);
  const revisions = await Promise.all(["config.toml", "cc-switch-model-catalog.json"].map(async file => {
    try {
      const info = await stat(join(home, file));
      return `${info.ino}:${info.mtimeMs}:${info.size}`;
    } catch (error) {
      if (error.code === "ENOENT") return "";
      throw new Error("无法检查 Codex 配置目录，请确认访问权限。");
    }
  }));
  return JSON.stringify([home, ...revisions]);
}

function launchOptions(home) {
  const original = process.env.PATH || process.env.Path || "";
  const fallbacks = process.platform === "win32" ? [] : [
    "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".local", "bin"),
    join(homedir(), ".codex", "bin"), join(homedir(), ".cargo", "bin"),
  ];
  const env = { ...process.env, CODEX_HOME: home };
  if (process.platform !== "win32") env.PATH = [original, ...fallbacks].filter(Boolean).join(delimiter);
  useMacSystemProxy(env);
  // Keep local model routes reachable when the shell uses a forward proxy.
  const bypass = (env.no_proxy || env.NO_PROXY || "").split(",").map(rule => rule.trim()).filter(Boolean);
  env.no_proxy = env.NO_PROXY = [...new Set([...bypass, "localhost", "127.0.0.1", "::1"])].join(",");
  return { cwd: tmpdir(), env, shell: false, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] };
}

function replyError(message, otherwise) {
  if (/login|sign.in|unauthorized|authentication|api key|\b401\b/i.test(message || ""))
    return new Error("当前供应商未通过鉴权。请检查 Codex 的供应商配置，或在终端运行 codex login。");
  if (/model.*(?:unsupported|unavailable|not found)|(?:unsupported|unknown).*model/i.test(message || ""))
    return new Error("当前 Codex 模型不可用。请在设置中清空模型名或改用账号支持的模型。");
  if (/\b429\b|quota|rate limit/i.test(message || ""))
    return new Error("Codex 额度或请求频率达到上限，请稍后重试。");
  if (/network|connect|timed out|timeout/i.test(message || ""))
    return new Error("Codex 无法连接模型服务，请检查网络后重试。");
  return new Error(otherwise);
}

function createCodexChat({ tools = true, executable = "", model = "", directory = "", fullAccessCwd = "", scheduledTask,
  stopTimeoutMs = 3500, idleTimeoutMs = 120000 } = {}, spawnProcess = spawn) {
  const configuredExecutable = String(executable || "").trim();
  const configuredModel = String(model || "").trim();
  const path = configuredExecutable || (process.platform === "win32" ? "codex.exe" : "codex");
  if (configuredExecutable && !isAbsolute(path)) throw new Error("请填写 Codex CLI 的绝对路径，或留空自动查找。");
  if (fullAccessCwd && !isAbsolute(fullAccessCwd)) throw new Error("完全访问需要本地库的绝对路径。");
  const fullAccess = Boolean(fullAccessCwd);
  if (scheduledTask && (fullAccess || !isAbsolute(scheduledTask.cwd))) throw new Error("定时任务需要本机知识库的绝对路径。");
  const home = codexHome(directory);
  let child, reader, ready, thread, active, disposed = false, nextId = 0, stderr = "";
  const requests = new Map();
  const history = [];
  let restoreContext = false;
  let evidence, totals;

  function disconnect(error) {
    const current = child;
    child = null;
    if (thread && history.length) restoreContext = true;
    reader?.close();
    reader = null;
    thread = null;
    evidence = totals = undefined;
    ready = null;
    for (const { reject, timeout } of requests.values()) {
      clearTimeout(timeout);
      reject(error);
    }
    requests.clear();
    active?.finish(error);
    if (current && current.exitCode == null) current.kill();
  }

  function send(message) {
    if (!child?.stdin.writable) throw new Error("Codex 进程已关闭，请重试。");
    child.stdin.write(JSON.stringify(message, (_key, value) => typeof value === "string" ? value.toWellFormed?.() ?? value : value) + "\n");
  }

  function request(method, params) {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        requests.delete(id);
        const stage = ({ initialize: "启动", "account/read": "登录检查", "thread/start": "建立会话",
          "model/list": "读取模型", "turn/start": "发送消息", "turn/interrupt": "停止回复" })[method];
        reject(new Error(`Codex ${stage || "请求"}超时，请重试。`));
      }, 30000);
      requests.set(id, { resolve, reject, timeout });
      try { send({ id, method, params }); }
      catch (error) { requests.delete(id); clearTimeout(timeout); reject(error); }
    });
  }

  function onLine(line) {
    let message;
    try { message = JSON.parse(line); } catch (_) { return; }
    if (!message || typeof message !== "object") return;
    if (message.method && message.id != null) {
      if (message.method === "item/tool/call") {
        const { threadId, turnId, tool, arguments: args } = message.params || {};
        const respond = (success, text) => {
          const safe = String(text ?? "");
          try { send({ id: message.id, result: { success, contentItems: [{ type: "inputText", text: safe.toWellFormed?.() ?? safe }] } }); }
          catch (_) { /* Connection closed before async tool resolved. */ }
        };
        try {
          if (threadId !== thread?.id || !active?.id || turnId !== active.id || active.stopping || !active.onTool ||
            !tools || !CHAT_TOOLS.some(item => item.name === tool)) throw new Error("本轮未授权此工具。");
          const result = active.onTool(tool, args);
          const format = output => {
            if (output && typeof output === "object" && output._image) {
              const { _image, ...clean } = output;
              return JSON.stringify({ ...clean, imageAttached: false, note: "当前 Codex CLI 通道以文字摘录为主，请改用 read_authorized_pdf 读取文字或切换至支持视觉的 OpenAI 兼容 API。" });
            }
            return JSON.stringify(output);
          };
          if (result && typeof result.then === "function") {
            result.then(output => respond(true, format(output)), error => respond(false, error.message));
          } else {
            respond(true, format(result));
          }
        } catch (error) { respond(false, error.message); }
        return;
      }
      send({ id: message.id, error: { code: -32601, message: "Pinakes does not approve tool requests." } });
      return;
    }
    if (message.id != null) {
      const pending = requests.get(message.id);
      if (!pending) return;
      requests.delete(message.id);
      clearTimeout(pending.timeout);
      if (message.error) pending.reject(replyError(message.error.message, "Codex 无法完成请求。请检查 CLI 版本和模型设置。"));
      else pending.resolve(message.result);
      return;
    }
    const turn = active;
    const params = message.params;
    if (thread && params?.threadId === thread.id && (message.method === "thread/compacted" ||
        (message.method === "item/completed" && params.item?.type === "contextCompaction"))) {
      evidence = undefined;
      if (turn) turn.nextEvidence = undefined;
    }
    if (!turn || params?.threadId !== thread?.id) return;
    const turnId = params.turnId || params.turn?.id;
    if (turn.id && turn.id !== turnId) return;
    if (message.method === "thread/tokenUsage/updated" && params.tokenUsage?.total) {
      const current = params.tokenUsage.total;
      const delta = field => current[field] - (turn.before?.[field] || 0);
      const input = delta("inputTokens"), output = delta("outputTokens"), cached = delta("cachedInputTokens");
      if ([input, output].every(value => Number.isSafeInteger(value) && value >= 0)) {
        turn.usage = { input, output, ...(cached >= 0 && cached <= input ? { cached } : {}) };
        totals = current;
      }
      return;
    }
    if (turnId && !turn.stopping) turn.watch();
    if (message.method === "turn/started") {
      turn.id = turnId;
      if (turn.stopping) interrupt().catch(turn.finish);
    } else if (message.method === "item/started" && params.item?.type === "agentMessage") {
      turn.updateMessage(params.item);
    } else if (message.method === "item/agentMessage/delta") {
      const item = turn.updateMessage({ id: params.itemId }, params.delta);
      if (item.phase !== "commentary") turn.onText(turn.text());
    } else if (message.method === "item/completed" && params.item?.type === "agentMessage") {
      const previous = turn.text();
      turn.updateMessage(params.item);
      if (previous !== turn.text()) turn.onText(turn.text());
    } else if (message.method === "turn/completed") {
      for (const item of params.turn.items || [])
        if (item.type === "agentMessage") turn.updateMessage(item);
      const { status, error } = params.turn;
      turn.finish(status === "completed" || status === "interrupted" ? null :
        replyError(error?.message, "Codex 未能完成回复，请重试。"), status);
    }
  }

  function connect() {
    if (disposed) return Promise.reject(new Error("对话已关闭。"));
    if (ready) return ready;
    stderr = "";
    const sandbox = fullAccess ? "danger-full-access" : scheduledTask?.ingest ? "workspace-write" : "read-only";
    const processHandle = child = spawnProcess(path, [
      ...CHAT_ARGS, "-c", `web_search="${scheduledTask ? "live" : "disabled"}"`,
      "-c", `features.shell_tool=${fullAccess || Boolean(scheduledTask?.ingest)}`,
    ], launchOptions(home));
    reader = createInterface({ input: child.stdout, crlfDelay: Infinity });
    reader.on("line", onLine);
    child.stderr.on("data", chunk => { stderr = (stderr + chunk).slice(-4000); });
    const fail = error => { if (child === processHandle) disconnect(error); };
    child.on("error", error => fail(new Error(error.code === "ENOENT"
      ? "找不到 Codex CLI。请在 Pinakes 设置中填写可执行文件的完整路径。"
      : "无法启动 Codex CLI。请检查可执行文件路径和运行权限。")));
    child.stdin.on("error", () => fail(replyError(stderr, "无法向 Codex CLI 发送请求。")));
    child.on("close", () => fail(replyError(stderr, "Codex CLI 已退出，请检查版本和登录状态后重试。")));
    ready = (async () => {
      await request("initialize", { clientInfo: { name: "pinakes", title: "Pinakes", version: require("../manifest.json").version },
        capabilities: { experimentalApi: true } });
      send({ method: "initialized" });
      const account = await request("account/read", { refreshToken: false });
      if (account?.requiresOpenaiAuth && !account.account) throw new Error("请在终端运行 codex login，然后再使用聊天。");
      const result = await request("thread/start", {
        ...(configuredModel ? { model: configuredModel } : {}),
        cwd: scheduledTask?.cwd || fullAccessCwd || tmpdir(), approvalPolicy: "never", sandbox, ephemeral: true,
        ...(scheduledTask?.ingest ? { config: {
          "sandbox_workspace_write": { network_access: true, writable_roots: [] },
        } } : {}),
        developerInstructions: scheduledTask?.instructions || (tools ? chatInstructions(fullAccess) : "仅按本轮要求处理提供的文本，不使用工具。"),
        dynamicTools: scheduledTask || !tools ? [] : CHAT_TOOLS.map(tool => ({ ...tool, type: "function", deferLoading: false })),
      });
      if (!result?.thread?.id) throw new Error("当前 Codex CLI 无法创建对话，请更新 Codex CLI。");
      thread = result.thread;
      return { model: result.model || configuredModel, provider: result.modelProvider, effort: result.reasoningEffort };
    })().catch(error => { fail(error); throw error; });
    return ready;
  }

  async function listModels() {
    const { model, provider, effort } = await connect();
    const models = new Map();
    let cursor = null;
    do {
      const page = await request("model/list", { limit: 50, cursor, ...(provider ? { modelProvider: provider } : {}) });
      for (const entry of page?.data || []) {
        if (!entry.model || entry.hidden || (entry.inputModalities && !entry.inputModalities.includes("text"))) continue;
        const efforts = (entry.supportedReasoningEfforts || []).map(option => option.reasoningEffort).filter(Boolean);
        models.set(entry.model, { id: entry.model, label: entry.displayName || entry.model, efforts,
          defaultEffort: entry.defaultReasoningEffort });
      }
      cursor = page?.nextCursor;
    } while (cursor);
    return { defaultModel: model, defaultEffort: effort, models: [...models.values()] };
  }

  function ask(prompt, onText = () => {}, { question = prompt, model, effort, onStarted, onTool, prepareEvidence, outputSchema } = {}) {
    if (active) return Promise.reject(new Error("请等待当前回复结束。"));
    return new Promise((resolve, reject) => {
      const turn = {
        id: null, submitted: false, stopping: false, interrupting: false, messages: new Map(), onText, onTool,
        updateMessage(item, delta) {
          const previous = turn.messages.get(item.id);
          const message = { phase: item.phase || previous?.phase,
            text: typeof delta === "string" ? (previous?.text || "") + delta : typeof item.text === "string" ? item.text : previous?.text || "" };
          turn.messages.set(item.id, message);
          return message;
        },
        text() {
          const items = [...turn.messages.values()];
          const typedAnswer = items.some(item => item.phase && item.phase !== "commentary" && item.text);
          return items.filter(item => item.text && item.phase !== "commentary" && (!typedAnswer || item.phase)).map(item => item.text).join("\n\n");
        },
        watch() {
          clearTimeout(turn.idleTimer);
          turn.idleTimer = setTimeout(() => disconnect(new Error("Codex 长时间没有响应，已结束本轮。可以重新发送。")), idleTimeoutMs);
          turn.idleTimer.unref?.();
        },
        finish(error, status) {
          if (active !== turn) return;
          clearTimeout(turn.idleTimer);
          clearTimeout(turn.stopTimer);
          active = null;
          evidence = !error && status === "completed" && turn.text() ? turn.nextEvidence : undefined;
          if (error) reject(error);
          else {
            const text = turn.text();
            if (status === "completed" && text) {
              history.push({ question, answer: text });
            }
            resolve({ text, interrupted: status === "interrupted", ...(turn.usage ? { usage: turn.usage } : {}) });
          }
        },
      };
      active = turn;
      (async () => {
        const session = await connect();
        if (active !== turn) return;
        if (turn.stopping) { turn.finish(null, "interrupted"); return; }
        turn.before = totals;
        const activeModel = model || session.model;
        const prepared = prepareEvidence?.(evidence?.model === activeModel ? evidence?.state : undefined);
        if (prepared) turn.nextEvidence = { model: activeModel, state: prepared.state };
        const text = restoreContext ? `此前对话（用于继续当前讨论）\n${JSON.stringify(history)}\n\n${prompt}` : prepared?.text || prompt;
        turn.submitted = true;
        turn.watch();
        const selectedModel = activeModel;
        const selectedEffort = effort || (selectedModel === session.model ? session.effort : undefined);
        const response = await request("turn/start", {
          threadId: thread.id, input: [{ type: "text", text, text_elements: [] }],
          ...(selectedModel ? { model: selectedModel } : {}),
          ...(selectedEffort ? { effort: selectedEffort } : {}),
          ...(outputSchema ? { outputSchema } : {}),
        });
        restoreContext = false;
        if (active !== turn) return;
        turn.id ||= response?.turn?.id;
        if (turn.stopping) await interrupt();
        else onStarted?.();
      })().catch(error => {
        if (active !== turn) return;
        disconnect(error);
      });
    });
  }

  async function interrupt() {
    const turn = active;
    if (!turn) return;
    turn.stopping = true;
    if (!turn.submitted) { turn.finish(null, "interrupted"); return; }
    clearTimeout(turn.idleTimer);
    turn.stopTimer ||= setTimeout(() => {
      turn.finish(null, "interrupted");
      disconnect(new Error("已结束本轮并重置连接。"));
    }, stopTimeoutMs);
    if (!turn.id || turn.interrupting) return;
    turn.interrupting = true;
    try { await request("turn/interrupt", { threadId: thread.id, turnId: turn.id }); }
    catch (error) {
      if (active === turn) {
        turn.finish(null, "interrupted");
        disconnect(error);
      }
    }
  }

  return { connect, listModels, ask, interrupt, close() { disposed = true; disconnect(new Error("对话已关闭。")); } };
}

module.exports = { createCodexChat, codexConfigVersion };
