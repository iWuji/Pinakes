"use strict";

const RESEARCH_QUESTION_REQUIRED = "请写清要研究的对象，以及想比较、理解或验证什么。";

function researchDraftQuestion(value) {
  const text = String(value ?? "").trim();
  const key = text.normalize("NFKC").toLowerCase().replace(/[\p{P}\p{S}\p{Z}\p{C}\s]/gu, "");
  if (key.length < 2 || !/\p{L}/u.test(key) ||
    /^(?:test|testing|demo|draft|dummy|todo|tbd|untitled|测试|试试|随便|待定|示例|草稿|未命名|新建专题|新建想法|研究主题|研究问题|研究目标|深度研究|深度调研)\d*$/u.test(key)) return "";
  const han = key.match(/\p{Script=Han}/gu) || [];
  const words = (text.normalize("NFKC").toLowerCase().match(/[a-z][a-z0-9]+/g) || [])
    .filter(word => !/^(?:a|an|and|for|in|of|on|the|to|with|research|study|topic|about)$/.test(word));
  const distinct = new Set(words).size;
  return new Set(han).size >= 4 || (han.length >= 2 && distinct > 0) || distinct >= 2 ? text : "";
}

module.exports = { researchDraftQuestion, RESEARCH_QUESTION_REQUIRED };
