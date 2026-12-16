import {featureReport, meaningful, parseFields, ruleTriage} from './core.mjs';

const DAY = 86_400_000;
const holdReasons = {
  filler: 'Suspected Spam',
  'repeated-text': 'Suspected Spam',
  'short-placeholders': 'Needs Manual Review',
  'same-report': 'Potential Duplicate',
  burst: 'Rate Limited',
  'daily-limit': 'Rate Limited',
  'history-unavailable': 'Needs Manual Review',
  'ai-spam': 'Suspected Spam'
};

export const holdLabels = reason => ['Triage Hold', holdReasons[reason] ?? 'Needs Manual Review'];
export const held = issue => issue.labels?.some(l =>
  ['Triage Hold', 'Suspected Spam', 'Spam', 'Rate Limited'].includes(l.name ?? l)) ?? false;

function normalize(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase()
    .replace(/https?:\/\/\S+|<[^<>\n]*>/giu, ' ')
    .replace(/[\p{Cf}\p{M}]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function prose(issue) {
  const f = parseFields(issue.body);
  const feature = featureReport(issue, f);
  const fields = feature ? ['Feature Description', 'Motivation and Benefits'] :
    ['Issue Description', 'Steps to Reproduce', 'Expected Behavior'];
  return fields.map(k => meaningful(f[k]) ? normalize(f[k]) : '');
}

// Evaluate independent free-text answers only. Versions, platform, logs and
// checklist text must neither inflate the report nor count as numeric filler.
export function contentRisk(issue) {
  const answers = prose(issue);
  const filled = answers.filter(Boolean);
  if (!filled.length) return 'no-prose';
  const filler = v => /^[\p{N} ]+$/u.test(v) || /^(.)\1{3,}$/u.test(v.replaceAll(' ', '')) ||
    /^(?:test|asdf|qwerty|lorem ipsum|blah|foo|bar|xxx)(?:[ \d]*)$/.test(v);
  if (filled.filter(filler).length >= 2) {
    // For example, reports comparing a numeric result with a target FPS.
    if (filled.some(v => !filler(v) && (/[^\x00-\x7F]/.test(v) || v.replace(/[^a-z]/g, '').length >= 12)))
      return 'numeric-answers';
    return 'filler';
  }
  if (filled.length === answers.length && new Set(filled).size === 1) return 'repeated-text';

  // Ambiguous, unusually short answers go to a human without a spam verdict.
  const title = normalize(issue.title?.replace(/^\s*\[(?:bug|suggestion)\]/i, ''));
  if (/^[a-z0-9 ]{0,3}$/.test(title) && filled.filter(v =>
    /^[a-z0-9]+$/.test(v) && v.replace(/[^a-z]/g, '').length < 4).length >= 2)
    return 'short-placeholders';
  return null;
}

export function historyRisk(issue, history, limits) {
  const created = Date.parse(issue.created_at);
  if (!Number.isFinite(created) || !issue.user?.id || !Array.isArray(history)) return 'history-unavailable';
  const earlier = history.filter(x => {
    const age = created - Date.parse(x.created_at);
    return !x.pull_request && x.user?.id === issue.user.id && x.number !== issue.number &&
      age < DAY && (age > 0 || (age === 0 && x.number < issue.number));
  });
  if (earlier.filter(x => created - Date.parse(x.created_at) < limits.burstMinutes * 60_000).length >= limits.burstLimit)
    return 'burst';
  if (earlier.length >= limits.dailyLimit) return 'daily-limit';
  if (history.length >= 100) return 'history-unavailable'; // only one bounded page
  const answers = prose(issue);
  if (answers.filter(Boolean).length >= 2 && answers.join('').length >= 12 &&
      earlier.some(x => prose(x).join('\n') === answers.join('\n'))) return 'same-report';
  return null;
}

export function eligibleCandidate(item, issue, cfg) {
  if (item.pull_request || item.number === issue.number || held(item)) return false;
  if (item.labels?.some(l => ['AI Disabled', 'Needs Manual Review'].includes(l.name ?? l))) return false;
  const r = ruleTriage(item, cfg);
  return r.consent && !r.missing.length && !contentRisk(item);
}
