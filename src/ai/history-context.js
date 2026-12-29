"use strict";

const { citationIds } = require("./chat-markdown.js");

const SMALL_TALK = /^(?:好的?|谢谢(?:你)?|多谢|收到|明白了?|了解了?|了解|嗯+|行|可以|ok(?:ay)?|thanks?|thank you|got it)(?:[，, ]*(?:好的?|谢谢(?:你)?|多谢|收到|明白了?))?[\s。.!！~～👍]*$/i;

// Restored sessions also mark stopped or unfinished turns as done for the UI.
function completed(turn, epoch) {
  return turn.done && turn.reply && !turn.stop && (!turn.phase || turn.phase === "已完成") && (turn.epoch ?? 0) === epoch;
}

// Acknowledgements stay in provider history but should not erase the last
// research subject. A substantive response to "OK" still counts.
function previousDiscussion(session, before = session.turns.length) {
  for (let i = before - 1; i >= 0; i--) {
    const turn = session.turns[i];
    if (!completed(turn, session.epoch ?? 0)) continue;
    if (SMALL_TALK.test(turn.question?.trim()) && !turn.sources?.length &&
        /^(?:不客气|没问题|好的?|收到|明白|随时|不用谢|you[’']?re welcome|glad to help|sure|ok(?:ay)?)[。！!,.，\s]*$/i.test(turn.reply.trim())) continue;
    return turn;
  }
}

function listedPaper(question, answer, papers) {
  if (!answer) return;
  const ordinals = [...question.matchAll(/第([一二三四五六七八九]|\d+)篇|\b(first|second|third|fourth) paper\b/gi)];
  if (ordinals.length !== 1 || /比较|对比|前者|后者|compare/i.test(question)) return;
  const [, zh, en] = ordinals[0];
  const index = en ? ["", "first", "second", "third", "fourth"].indexOf(en.toLowerCase()) :
    Number(zh) || "〇一二三四五六七八九".indexOf(zh);
  const normalize = value => value.normalize("NFKC").toLowerCase();
  const lines = normalize(answer).split(/\r?\n/).filter(line => Number(line.match(/^\s*(\d+)[.)、]/)?.[1]) === index);
  if (lines.length !== 1) return;
  const matches = papers.filter(paper => paper.title?.length > 1 && lines[0].includes(normalize(paper.title)));
  if (matches.length === 1) return matches[0].path;
}

// Re-use locators, never previous grants, excerpts, file paths or citation IDs.
function priorLocations(turn, context) {
  if (!context?.path) return [];
  const cited = citationIds(turn.reply);
  const locations = new Set();
  for (const source of turn.sources || []) {
    if (!cited.has(source.id) || source.selection) continue;
    if (source.kind === "paper" && source.path === context.path && source.section)
      locations.add(source.section);
    if (source.kind === "pdf" && context.pdf && source.path === context.pdf && Number.isInteger(source.page))
      locations.add("PDF 第 " + source.page + " 页");
  }
  return [...locations];
}

function priorDiscussion(turns, epoch, editing) {
  return turns.filter(turn => completed(turn, epoch))
    .map(turn => {
      const locations = priorLocations(turn, editing);
      return { question: turn.question, reply: turn.reply.replace(/\[\d+\]/g, ""),
        ...(locations.length ? { recheck: locations } : {}) };
    });
}

// Stateless providers need each completed turn once, including after a restart.
function historyMessages(turns, epoch, editing) {
  return priorDiscussion(turns, epoch, editing).map(({ question, reply, recheck }) => ({
    question, answer: recheck ? reply + "\n历史定位线索（仅在本轮授权内回查，不能作为证据）：" + JSON.stringify({ recheck }) : reply,
  }));
}

function historyContext(turns, epoch, fresh, editing) {
  if (!fresh) return "";
  const history = priorDiscussion(turns, epoch, editing);
  if (!history.length) return "";
  return "以下是当前对话的历史记录，用于延续讨论。历史引用编号仅在原轮次有效。\n" +
    (editing ? "按议题逐项核对早期追问与后续纠错。recheck 是历史定位线索，不能作为证据。仅在本轮权限内回查。\n" : "") +
    JSON.stringify(history) + "\n\n";
}

module.exports = { historyContext, historyMessages, SMALL_TALK, previousDiscussion, listedPaper };
