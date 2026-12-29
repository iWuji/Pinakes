"use strict";

const { citationClaims } = require("./chat-markdown.js");

const MEASURE = /(?<![\d.])(\d+(?:,\d{3})*(?:\.\d+)?)\s*(%|毫秒|ms\b|万\s*(?:个\s*)?(?:候选|物品)|(?:个\s*)?(?:候选物品|候选项|候选|物品)|\b(?:candidates?|items?)\b)/gi;
const METRIC = /(?<![a-z0-9])((?:recall|ndcg|hit(?:\s+rate)?|hr|r|n)\s*@\s*\d+|(?:mrr|auc|accuracy|f1)(?:\s*@\s*\d+)?)(?![a-z0-9])/gi;
const RATIO = /(?<![\d.@])(?:\d+(?:\.\d+)?\s*%|\d*\.\d+)(?![\d.])/g;
const normalized = value => value.normalize("NFKC").toLowerCase();

function namedMetrics(text) {
  return [...text.matchAll(METRIC)].map(match => {
    const label = match[0], [name, cutoff] = normalized(label).replace(/\s+/g, "").split("@");
    const metric = ({ r: "recall", n: "ndcg", hitrate: "hr", hit: "hr" })[name] || name;
    return { label, key: cutoff ? `${metric}@${cutoff}` : metric, index: match.index };
  });
}

const ratio = value => Number(value.replace(/\s|%/g, "")) / (value.includes("%") ? 100 : 1);

function metricValues(text, claim) {
  const metrics = namedMetrics(text);
  return metrics.flatMap((metric, index) => {
    const start = metric.index + metric.label.length;
    // Evidence may enumerate several long variant names under one metric.
    // Never cut a value midway or cross another metric or sentence.
    const tail = text.slice(start, metrics[index + 1]?.index ?? text.length)
      .split(claim ? /[;；\n。|]/ : /[\n。|]|[;；](?!\s*(?:去掉?|移除|不含|保留|加入|完整|without\b|w\/o\b))/i, 1)[0];
    return [...tail.matchAll(RATIO)].flatMap(match => {
      if (match.index > (claim ? 85 : 240)) return [];
      const prefix = tail.slice(Math.max(0, match.index - 18), match.index);
      const after = tail.slice(match.index + match[0].length);
      if (claim && (/(?:相对|绝对提升|增量|差值|relative|delta|gain)[^,，;；]{0,12}$/i.test(prefix) || /\+\s*$/.test(prefix) ||
        /^\s*(?:个百分点|percentage points)/i.test(after))) return [];
      const raw = match[0].trim();
      return [{ ...metric, raw, number: ratio(raw), at: start + match.index }];
    });
  });
}

function cells(text) {
  const separator = /^\s*\|/.test(text) ? /[^|]+/g : /\S(?:[^\s]| (?! ))*/g;
  return [...text.matchAll(separator)].map(match => ({ value: match[0].trim().replace(/\*+/g, ""), index: match.index + match[0].search(/\S/) })).filter(cell => cell.value);
}

function metricRows(text) {
  const rows = [];
  let header, prior;
  for (const line of text.split(/\r?\n/)) {
    const fields = cells(line);
    const labels = namedMetrics(line);
    if (labels.length && (labels.length >= 2 || line.includes("|")) && ![...line.matchAll(RATIO)].length) {
      const byColumn = /^\s*\|/.test(line);
      const groups = prior && !byColumn && !namedMetrics(prior).length ? cells(prior).filter(cell => /^[\p{L}\p{N}_-]+$/u.test(cell.value) && /\p{L}/u.test(cell.value)) : [];
      header = { byColumn, labels: labels.map(label => ({ ...label,
        column: byColumn ? fields.findIndex(field => namedMetrics(field.value).some(item => item.label === label.label) &&
          label.index >= field.index && label.index < field.index + field.value.length) : label.index,
        dataset: groups.length >= 2 ? groups.reduce((closest, group) =>
          Math.abs(group.index + group.value.length / 2 - label.index) < Math.abs(closest.index + closest.value.length / 2 - label.index) ? group : closest).value : "",
      })) };
    } else if (header) {
      const numbers = fields.flatMap((cell, column) => /^(?:\d+(?:\.\d+)?%?|\.\d+)$/.test(cell.value) ? [{ ...cell, column }] : []);
      if (numbers.length && fields[0] && numbers[0].column > 0) {
        const rowName = fields[0].value.replace(/^\(\d+\)\s*:?\s*/, "");
        for (const cell of numbers) {
          const label = header.byColumn ? header.labels.find(item => item.column === cell.column) :
            header.labels.find(item => Math.abs(item.column - cell.index) < 5);
          if (label) rows.push({ ...label, rowName, number: ratio(cell.value) });
        }
      } else if (line.trim() && !/^\s*[|\s:=─━-]+\s*$/.test(line)) header = null;
    }
    prior = line;
  }
  return rows;
}

function singleMention(text, matches, field) {
  const names = [...new Set(matches.map(item => item[field]).filter(name => name?.length >= 2))];
  const mentioned = names.filter(name => new RegExp(`(?<![a-z0-9-])${normalized(name).replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&")}(?![a-z0-9-])`, "i").test(normalized(text)));
  return mentioned.length === 1 ? mentioned[0] : undefined;
}

function quantities(text, claim = false) {
  const value = text.normalize("NFKC");
  const units = [...value.matchAll(MEASURE)].flatMap(match => {
    const [, number, unit] = match;
    const prefix = value.slice(Math.max(0, match.index - 20), match.index);
    if (claim && unit === "%" && /(?:相对|relative)[^，,。;；%]{0,12}$/i.test(prefix)) return [];
    const scale = unit.startsWith("万") ? 10000 : 1;
    const kind = unit === "%" ? "rate" : /^(?:毫秒|ms)$/i.test(unit) ? "ms" : "count";
    return [{ raw: match[0].trim(), kind, number: Number(number.replace(/,/g, "")) * scale }];
  });
  if (!claim) {
    // Chinese evidence can name the unit before both endpoints of a change.
    const counts = /候选(?:物品)?(?:数(?:量)?|规模)\s*(?:从|由)\s*(\d+)\s*(?:扩(?:大)?|增(?:加)?|减(?:少)?|缩(?:小)?|降|升|变|调整)?(?:到|至)\s*(\d+)(?![\d.%万亿])/g;
    for (const [, from, to] of value.matchAll(counts)) {
      for (const raw of [from, to]) units.push({ raw, kind: "count", number: Number(raw) });
    }
  }
  return units;
}

function auditCitations(reply, evidence) {
  return evidence?.size ? auditCitationClaims(citationClaims(reply), evidence) : [];
}

function auditCitationClaims(claims, evidence) {
  if (!evidence?.size) return [];
  const warnings = [];
  const measured = new Map();
  for (const { claim, ids } of claims) {
    const cited = [...new Set(ids)].map(id => evidence.get(id)).filter(Boolean);
    if (!cited.some(source => source.body)) continue;
    const checked = cited.map(source => {
      if (!measured.has(source.id)) {
        const body = source.body.normalize("NFKC");
        measured.set(source.id, { units: quantities(body), metrics: [...metricRows(body), ...metricValues(body, false)],
          ratios: [...body.matchAll(RATIO)].map(match => ratio(match[0])) });
      }
      return measured.get(source.id);
    });
    const text = claim.normalize("NFKC");
    const metrics = metricValues(text, true);
    const observations = checked.flatMap(item => item.metrics);
    const row = singleMention(text, observations, "rowName");
    const dataset = singleMention(text, observations, "dataset");
    const seen = checked.flatMap(item => item.units);
    const sameNumber = (a, b) => Math.abs(a - b) < 1e-8;
    const missingUnits = quantities(text, true).filter(item => !metrics.some(metric => metric.raw === item.raw) &&
      !seen.some(match => match.kind === item.kind && match.number === item.number)).map(item => item.raw);
    const missingMetrics = metrics.filter(item => {
      const typed = observations.filter(value => value.key === item.key);
      const scoped = typed.filter(value => (!row || value.rowName === row) && (!dataset || value.dataset === dataset));
      if (scoped.length) return !scoped.some(match => sameNumber(match.number, item.number));
      if ((row && typed.some(value => value.rowName)) || (dataset && typed.some(value => value.dataset))) return true;
      if (typed.length) return !typed.some(match => sameNumber(match.number, item.number));
      return observations.some(value => sameNumber(value.number, item.number)) || !checked.some(entry => entry.ratios.some(value => sameNumber(value, item.number)));
    }).map(item => `${item.label} ${item.raw}`);
    const missing = [...new Set([...missingUnits, ...missingMetrics])];
    if (missing.length) warnings.push({ ids: cited.map(source => source.id), claim: claim.slice(0, 350), numbers: missing });
  }
  return warnings;
}

module.exports = { auditCitations, auditCitationClaims };
