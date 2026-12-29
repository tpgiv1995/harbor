'use strict';

// WHAT ONE PLAN HAS THAT THE OTHERS DO NOT (2026-12-29).
//
// Anthropic runs some models and lighter safeguards only for organizations it has verified (the Cyber Verification
// Program: security work is blocked less, and Mythos, the same model as Fable, is offered). That belongs to ONE plan's
// organization, so neither the installed program nor a list in this repo can say who has it. Claude Code keeps the
// answer in each plan's own folder, renewed about hourly while the plan is used:
//
//   cache/model-catalog/<organization>-<hash>-cc.json         the models that plan may start
//   cache/model-catalog/<organization>-<hash>-cc.badges.json  the badge each model carries ("CVP: Defense Access"),
//                                                             written by the 2.1.358 line
//
// Both facts are read from there and nothing is guessed: no list means nothing extra is offered, and access that is
// withdrawn leaves the menus with the next list. Proven on real plans that day (2.1.358): `--model claude-mythos-5-2`
// and `/model claude-mythos-5-2` answer on the verified plan, and another plan gets "you may not have access to it".

const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { compareVersionsDesc } = require('./model-catalog.js');
const { isPlanOnlyModel } = require('../../shared/plan-options.cjs');

const LIST = /^[0-9a-f-]{36}-[0-9a-f]+-cc\.json$/i;
const NONE = Object.freeze({ known: false, mythos: [], access: null, badges: {} });

const rowsOf = (text) => {
  const rows = JSON.parse(text)?.catalog?.config?.models;
  return Array.isArray(rows) ? rows.filter((row) => row && typeof row.id === 'string') : [];
};

async function badgesBeside(file) {
  const badges = {};
  try {
    for (const row of rowsOf(await fsp.readFile(file.replace(/\.json$/, '.badges.json'), 'utf8'))) {
      const message = row.program_badge?.message;
      if (typeof message === 'string' && message.trim() && message.length <= 60) badges[row.id] = message.trim();
    }
  } catch { /* an older Claude Code writes no badges */ }
  return badges;
}

// One plan's answer, straight from its folder. A folder whose account changed holds the old organization's files too:
// the newest list is the account in use, and only the badges beside that list count.
async function read(home) {
  const dir = path.join(home || path.join(os.homedir(), '.claude'), 'cache', 'model-catalog');
  try {
    let newest = null;
    for (const name of (await fsp.readdir(dir)).filter((entry) => LIST.test(entry))) {
      const { mtimeMs } = await fsp.stat(path.join(dir, name));
      if (!newest || mtimeMs > newest.mtimeMs) newest = { file: path.join(dir, name), mtimeMs };
    }
    const rows = newest ? rowsOf(await fsp.readFile(newest.file, 'utf8')) : [];
    if (!rows.length) return NONE;
    const badges = await badgesBeside(newest.file);
    return {
      known: true,
      mythos: rows.filter((row) => isPlanOnlyModel(row.id) && row.disabled !== true).map((row) => row.id).sort(compareVersionsDesc),
      access: Object.values(badges)[0] || null,
      badges,
    };
  } catch {
    return NONE;
  }
}

// The last answers, for the callers that cannot wait: the menus' registry and the transcript reader.
let plans = [];
async function refresh(profiles) {
  const claude = (profiles || []).filter((profile) => (profile.provider || 'claude') === 'claude' && profile.configHome);
  plans = await Promise.all(claude.map(async ({ label, id, configHome }) => ({ label: label || id, configHome, ...await read(configHome) })));
}
const of = (home) => plans.find((plan) => plan.configHome === home) || NONE;

// A resume names the model the session last ran. On a plan known not to have that model Claude could not answer at all,
// so the plan's own default stands. An unreadable list proves nothing and changes nothing.
async function modelForPlan(home, model) {
  if (!isPlanOnlyModel(model)) return model;
  const { known, mythos } = await read(home);
  return known && !mythos.includes(model) ? null : model;
}

// Claude Code records why it stopped a message (apiRefusalCategory) and whether the plan is in the program. In 45 days
// on one machine 7 sessions were stopped for `cyber`, none of them on the plan with access, and 26 messages for
// `reasoning_extraction`, which no plan changes. So a plan is named only for `cyber`, never for cryptanalysis (a
// safeguard of its own that arrives under the same category), and never to a session that already has access.
function accessHint(record) {
  if (!/^model_refusal_(no_)?fallback$/.test(record.subtype || '') || record.apiRefusalCategory !== 'cyber') return null;
  if (/cryptanalysis/i.test(record.apiRefusalExplanation || '') || record.apiRefusalCyberVerification?.type === 'active') return null;
  const plan = plans.find((entry) => entry.access);
  return plan ? `The ${plan.label} plan has ${plan.access}: security work on its own organization's systems is blocked less there.` : null;
}

module.exports = { read, refresh, of, modelForPlan, accessHint };
