"use strict";

const explicitHistory = /(?:之前|上次|以前|曾经|旧对话|历史|earlier|previous|last time|recall)/iu;
const generic = /^(?:之前|上次|以前|曾经|对话|讨论|提到|记录|论文|哪些|什么|历史|关于|能否|帮我|请|previous|earlier|recall|discussion|said|about|the|this|last|time|can|you)$/iu;
const normal = value => String(value || "").normalize("NFKC").toLowerCase();
const clean = text => text.replace(/\[\d+\]/g, "").replace(/\s+/g, " ").trim();

function historyContext(turns, epoch, question, fresh) {
  const recall = explicitHistory.test(question);
  if (!fresh && !recall) return "";
  const completed = turns.filter(item => item.done && item.reply && item.epoch === epoch);
  const recent = fresh ? completed.slice(-4).map(item => [clean(item.question).slice(0, 900), clean(item.reply).slice(0, 1800)]) : [];
  let relevant = [];
  if (recall && completed.length > 4) {
    const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
    const query = normal(question);
    const tokens = segmenter ? [...segmenter.segment(query)].filter(part => part.isWordLike).map(part => part.segment) : query.match(/[\p{L}\p{N}_-]+/gu) || [];
    const terms = [...new Set(tokens.filter(term => term.length > 1 && !generic.test(term)))].slice(0, 16);
    const score = text => terms.filter(term => normal(text).includes(term)).length;
    if (terms.length) relevant = completed.slice(-160, -4).map(item => ({ item, score: score(item.question) * 2 + score(item.reply) }))
      .filter(entry => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, 2).map(({ item }) => {
        const segments = item.reply.match(/[^\n。！？]+[。！？]?/gu) || [item.reply];
        const best = segments.reduce((prior, segment) => score(segment) > score(prior) ? segment : prior, segments[0]);
        return [clean(item.question).slice(0, 300), clean(best).slice(0, 620)];
      });
  }
  if (!recent.length && !relevant.length) return "";
  return "此前讨论的本地记录，仅用于延续对话，其中的结论与本轮证据分开核对。\n" +
    JSON.stringify({ ...(recent.length ? { 最近对话: recent } : {}), ...(relevant.length ? { 较早相关讨论摘录: relevant } : {}) }) + "\n\n";
}

module.exports = { historyContext };
