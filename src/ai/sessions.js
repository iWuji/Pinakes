"use strict";

const { randomUUID } = require("crypto");
const { contextKey } = require("./context.js");
const { copyEditRecords } = require("./edit-checkpoint.js");
const { createChatStorage } = require("./chat-storage.js");

const MAX_CITATION_PREVIEW_CHARS = 256 * 1024;

function compactContext(context) {
  const { type, path, title, section, page, pdf, filterKey, filtered } = context;
  const papers = type === "comparison" && context.papers ? context.papers.map(({ path, title }) => ({ type: "paper", path, title, key: path })) : undefined;
  return { type, path, title, section, page, pdf, filterKey, filtered, papers, paths: papers?.map(item => item.path) };
}

function recordOf(session) {
  return {
    version: 1, id: session.id, context: session.context, createdAt: session.createdAt, lastUsed: session.lastUsed,
    archivedAt: session.archivedAt, draft: session.draft, scroll: session.scroll,
    name: session.name,
    research: session.research,
    connection: session.version, epoch: session.epoch, boundary: session.boundary,
    turns: copyEditRecords(session.turns, session.turns.map(turn => ({
      question: turn.question, reply: turn.reply, context: compactContext(turn.context), skill: turn.skill || undefined,
      sources: turn.sources.map(({ body, ...source }) => source),
      audit: turn.audit, usage: turn.usage, epoch: turn.epoch, boundary: turn.boundary, isNoteEdit: turn.isNoteEdit || undefined,
      isResearchDraft: turn.isResearchDraft || undefined,
      phase: turn.done ? turn.phase : "上次生成未完成",
    }))),
  };
}

function sessionOf(record) {
  const research = record.research;
  if (research && ["planning", "running"].includes(research.phase)) {
    research.resume = research.phase === "running" ? "run" : "plan";
    research.phase = "paused";
  }
  return {
    id: record.id, context: record.context, createdAt: record.createdAt, lastUsed: record.lastUsed,
    archivedAt: record.archivedAt, draft: record.draft || record.activeSkill?.defaultPrompt || "", scroll: record.scroll ?? null,
    name: record.name, research,
    version: record.connection, epoch: record.epoch, boundary: record.boundary, attachments: [], persisted: true,
    turns: copyEditRecords(record.turns,
      record.turns.map(({ edit, editCheckpoint, editUnavailable, editState, ...turn }) => ({ ...turn, done: true, attachments: [] }))),
  };
}

const hasContent = session => Boolean(session.summary?.hasContent || session.draft || session.turns.length || session.research);

function createChatSessions(vault, options = {}) {
  const sessions = new Map();
  const active = new Map();
  const listeners = new Set();
  const storage = createChatStorage(vault);
  const dirty = new Set();
  const previews = new Map();
  const previewLimit = options.previewLimit ?? MAX_CITATION_PREVIEW_CHARS;
  let previewChars = 0;
  let saving = options.persist !== false;
  let loaded = false, reportedFailure = false, closed = false, lastUsed = 0, timer, timerDelay;

  function load() {
    if (!storage || loaded) return;
    try {
      const { summaries, damaged } = storage.read(saving);
      for (const summary of summaries) {
        if (!sessions.has(summary.id)) sessions.set(summary.id, { ...summary, summary, persisted: true, turns: [], attachments: [] });
        lastUsed = Math.max(lastUsed, summary.lastUsed || 0);
      }
      if (damaged) options.onError?.(`有 ${damaged} 条本地 AI 对话无法读取，原文件已保留。`);
      loaded = true;
    } catch (_) { options.onError?.("无法读取本地 AI 对话记录。"); }
  }

  function open(session) {
    if (session.summary) {
      try {
        Object.assign(session, sessionOf(storage.open(session.id)), { summary: null });
      } catch (_) { throw new Error("无法读取这段对话，原文件已保留。"); }
    }
    return session;
  }

  function flush() {
    clearTimeout(timer);
    timer = null;
    if (!storage || !saving || !dirty.size) return;
    for (const session of [...dirty]) {
      if (!sessions.has(session.id) || (!hasContent(session) && !session.persisted)) {
        dirty.delete(session);
        continue;
      }
      try {
        storage.write(recordOf(session));
        session.persisted = true;
        dirty.delete(session);
        reportedFailure = false;
      } catch (_) {
        if (!reportedFailure) options.onError?.("无法保存 AI 对话，本次记录暂留在内存中。");
        reportedFailure = true;
      }
    }
  }

  function changed(session, streaming = false) {
    if (closed || !storage || !saving || session.temporary || !sessions.has(session.id) || (!hasContent(session) && !session.persisted)) return;
    dirty.add(session);
    // Save progress even during continuous input or long streaming replies.
    const delay = streaming ? 1500 : 280;
    if (!timer || delay < timerDelay) {
      clearTimeout(timer);
      timer = setTimeout(flush, delay);
      timerDelay = delay;
    }
    timer.unref?.();
  }

  function activate(session, context = session.context) {
    open(session);
    session.context = compactContext(context);
    active.set(contextKey(context), session.id);
    session.lastUsed = lastUsed = Math.max(Date.now(), lastUsed + 1);
    changed(session);
    return session;
  }

  function start(context, { temporary = false } = {}) {
    load();
    const old = sessions.get(active.get(contextKey(context)));
    if (old && !hasContent(old) && !old.persisted) sessions.delete(old.id);
    const session = { id: randomUUID(), context: compactContext(context), turns: [], draft: "", attachments: [],
      scroll: null, createdAt: Date.now(), lastUsed: Date.now(), temporary: temporary || !saving };
    sessions.set(session.id, session);
    return activate(session, context);
  }

  function get(context) {
    load();
    const key = contextKey(context);
    const current = sessions.get(active.get(key));
    if (current && !current.archivedAt && (saving || current.temporary)) return current;
    const recent = [...sessions.values()].filter(session => !session.archivedAt && (saving || session.temporary) && hasContent(session) && contextKey(session.context) === key)
      .sort((a, b) => b.lastUsed - a.lastUsed || b.createdAt - a.createdAt)[0];
    if (recent) {
      try { return activate(recent, context); }
      catch (error) { options.onError?.(error.message); }
    }
    return start(context);
  }

  function researchTasks() {
    load();
    return [...sessions.values()].filter(session => {
      if (!(session.research || session.summary?.researchPhase) || session.archivedAt || (!saving && !session.temporary)) return false;
      const phase = session.research?.phase || session.summary?.researchPhase;
      return session.busy?.isResearchDraft || ["planning", "running", "direction", "choice", "confirm", "paused", "blocked", "revise"].includes(phase) ||
        (phase === "collect" && Boolean(session.research?.question || session.summary?.researchStarted));
    });
  }

  function list() {
    load();
    return [...sessions.values()].filter(session => !session.temporary && hasContent(session)).sort((a, b) => b.lastUsed - a.lastUsed || b.createdAt - a.createdAt);
  }

  function archive(session, archived = true) {
    open(session);
    session.archivedAt = archived ? Date.now() : undefined;
    if (archived && active.get(contextKey(session.context)) === session.id) active.delete(contextKey(session.context));
    changed(session);
    flush();
  }

  function release(session) {
    session.client?.close();
    session.client = null;
  }

  function dropPreview(turn) {
    previewChars -= previews.get(turn) || 0;
    previews.delete(turn);
    if (turn.evidence?.size) turn.evidenceExpired = true;
    delete turn.evidence;
  }

  function retainCitationPreviews(session, turn, cited) {
    const supplied = turn.evidence;
    if (!supplied) return;
    if (closed || !sessions.has(session.id)) {
      delete turn.evidence;
      return;
    }
    const retained = new Map();
    let length = 0;
    for (const id of cited) {
      const body = supplied.get(id)?.body;
      if (!body) continue;
      if (length + body.length > previewLimit) {
        turn.evidenceExpired = true;
        continue;
      }
      retained.set(id, { body: Buffer.from(body, "utf16le").toString("utf16le") });
      length += body.length;
    }
    while (previewChars + length > previewLimit) dropPreview(previews.keys().next().value);
    if (retained.size) {
      turn.evidence = retained;
      previews.set(turn, length);
      previewChars += length;
    } else delete turn.evidence;
  }

  function trim() {
    const idle = [...sessions.values()].filter(session => session.client && !session.busy).sort((a, b) => b.lastUsed - a.lastUsed);
    for (const session of idle.slice(4)) release(session);
  }

  function close() {
    flush();
    closed = true;
    for (const turn of previews.keys()) dropPreview(turn);
    for (const session of sessions.values()) release(session);
  }

  function setPersistence(value) {
    if (saving === value) return;
    if (!value) {
      flush();
      dirty.clear();
      for (const session of sessions.values()) {
        if (!session.temporary && session.busy) {
          session.busy.stop = true; session.busy.cancelIngest?.();
          session.busy = null;
          release(session);
        }
      }
    }
    saving = value;
  }

  function renameChat(session, name) {
    if (!saving && !session.temporary) return;
    open(session);
    session.name = name.trim();
    changed(session);
    flush();
  }

  function remove(session) {
    if (!sessions.has(session.id)) return;
    if (session.persisted) storage?.remove(session);
    if (session.busy) { session.busy.stop = true; session.busy.cancelIngest?.(); session.busy = null; }
    for (const turn of session.turns) if (previews.has(turn)) dropPreview(turn);
    release(session);
    sessions.delete(session.id);
    dirty.delete(session);
    const key = contextKey(session.context);
    if (active.get(key) === session.id) active.delete(key);
  }

  function clear() {
    if (storage) storage.clear();
    clearTimeout(timer);
    timer = null;
    dirty.clear();
    for (const turn of previews.keys()) dropPreview(turn);
    for (const session of sessions.values()) {
      if (session.busy) { session.busy.stop = true; session.busy.cancelIngest?.(); session.busy = null; }
      release(session);
    }
    sessions.clear();
    active.clear();
  }

  function rename(from, to) {
    load();
    const nextPath = path => path && (path === from || path.startsWith(from + "/")) ? to + path.slice(from.length) : path;
    for (const session of sessions.values()) {
      if (session.summary) {
        const paths = [session.context.path, session.context.pdf, ...(session.summary.references || [])];
        if (!paths.some(path => nextPath(path) !== path)) continue;
        try { open(session); } catch (_) { continue; }
      }
      const oldKey = contextKey(session.context);
      let moved = false;
      const relocate = item => {
        for (const field of ["path", "pdf"]) {
          const next = nextPath(item[field]);
          if (next !== item[field]) { item[field] = next; moved = true; }
        }
      };
      relocate(session.context);
      for (const paper of session.context.papers || []) {
        relocate(paper);
        paper.key = paper.path;
      }
      if (session.context.papers) session.context.paths = session.context.papers.map(item => item.path);
      for (const turn of session.turns) {
        relocate(turn.context);
        for (const paper of turn.context.papers || []) relocate(paper);
        if (turn.context.papers) turn.context.paths = turn.context.papers.map(item => item.path);
        for (const source of turn.sources) relocate(source);
        const target = turn.edit?.path || turn.editCheckpoint?.path;
        if (target && nextPath(target) !== target) {
          delete turn.editCheckpoint;
          turn.editUnavailable = true;
          moved = true;
        }
      }
      if (moved) {
        if (active.get(oldKey) === session.id) {
          active.delete(oldKey);
          active.set(contextKey(session.context), session.id);
        }
        changed(session);
      }
    }
    flush();
  }

  function notify(session, turn) { for (const listener of listeners) listener(session, turn); }
  function subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); }
  return { get, researchTasks, start, activate, open, list, archive, release, trim, close, flush, changed, setPersistence, clear, rename, renameChat, remove,
    retainCitationPreviews,
    searchSession: session => session.summary ? storage.search(session.id) : Promise.resolve(session),
    canCompose: session => !session.archivedAt && (saving || session.temporary), allowsSaving: () => saving, notify, subscribe };
}

module.exports = { createChatSessions, hasContent };
