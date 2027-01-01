'use strict';

// ANOTHER MODEL OR EFFORT IN A RUNNING GEMINI WINDOW (2026-12-31, measured on agy 1.6.7, idle and in the middle of a turn).
//
//     > /model gemini-4-neon-low                     > /effort high
//       ⎿  Model set to Gemini Neon (Low)              ⎿  Effort set to high
//
// The window changes at once, and a running turn goes on with it. agy also saves the pick as the ACCOUNT's default
// (`model` in <gemini_dir>\antigravity-cli\settings.json), which is why Harbor refused to type either until now: one pick
// moved every later session. So the default is read before the command and put back after it. Windows that are open, this
// one too, keep what they have: measured, four seconds after the file went back.
//
// Only the two forms above. A bare /model opens a list, and "/model gemini-4-hydrogen low" goes to the model as a message.
const fs = require('node:fs');
const path = require('node:path');

const SWITCH_RE = /^\/(?:(model)\s+(gemini-[\w.-]+)|(effort)\s+(none|low|medium|high|xhigh|max))$/i;
const ECHO_RE = /^\s*>\s*\/(model|effort)\b/;
const SAVED_MS = 1500;

function geminiSwitch(text) {
  const found = SWITCH_RE.exec(String(text || '').trim());
  return found ? `/${(found[1] || found[3]).toLowerCase()} ${(found[2] || found[4]).toLowerCase()}` : null;
}

// Whether a name agy writes ("Gemini Neon (Low)", "Gemini Pro Orchestrator (Neon)", or the id) is what this switch asked for.
function switchFits(line, name) {
  const [, , model, , level] = SWITCH_RE.exec(line) || [];
  const said = String(name || '').toLowerCase();
  const words = model ? model.toLowerCase().split('-').filter((word) => !/^(?:gemini|pro|[\d.]+)$/.test(word)) : [String(level || '').toLowerCase()];
  return words.length > 0 && words.every((word) => word && new RegExp(`\\b${word.replace(/[^a-z0-9]/g, '\\$&')}\\b`).test(said));
}

// agy's bottom line names the model it runs, in two ways: "? for shortcuts · Gemini Hydrogen (Low)" and, on a wide window,
// "? for shortcuts      Gemini Hydrogen · low · 1 subagent".
const LEVEL_RE = /^(?:none|low|medium|high|xhigh|max)$/i;
function footerModel(screen) {
  const parts = (String(screen || '').trimEnd().split('\n').at(-1) || '').split(/\s{2,}|·/).map((part) => part.trim()).filter(Boolean);
  const at = parts.findIndex((part) => /^Gemini \S/.test(part) || /^[A-Z].*\([^)]+\)$/.test(part));
  if (at < 0) return null;
  return !parts[at].endsWith(')') && LEVEL_RE.test(parts[at + 1] || '') ? `${parts[at]} (${parts[at + 1]})` : parts[at];
}
const familyWords = (name) => String(name || '').toLowerCase().replace(/\((?:low|medium|high|xhigh|max)\)/, '').split(/[^a-z]+/)
  .filter((word) => word && !/^(?:gemini|pro|low|medium|high|xhigh|max)$/.test(word)).sort().join(' ');
// Whether a saved default is the model this window runs: /effort saves that model with its new level. An unknown one is not held
// against it, and /model names its own.
const sameFamily = (line, saved, running) => !/^\/effort/i.test(line) || !running || familyWords(saved) === familyWords(running);

// The last answer to a switch on the screen: its command, its words, how far it stands over the message box, and how many
// there are. An older one only moves up, away from the box.
function lastAnswer(screen) {
  const rows = String(screen || '').split('\n').map((row) => row.replace(/\s+$/, ''));
  const echoes = rows.flatMap((row, i) => (ECHO_RE.test(row) && /^\s*⎿/.test(rows[i + 1] || '') ? [i] : []));
  if (!echoes.length) return { count: 0, below: Infinity, command: '', words: '' };
  const at = echoes.at(-1);
  const words = [rows[at + 1].replace(/^\s*⎿\s*/, '')];
  for (let i = at + 2; i < rows.length && /^\s{4,}\S/.test(rows[i]); i += 1) words.push(rows[i].trim());
  const box = rows.findLastIndex((row) => /^>/.test(row) && !ECHO_RE.test(row));
  return { count: echoes.length, below: rows.slice(at + 1, box > at ? box : undefined).filter((row) => row.trim()).length, command: ECHO_RE.exec(rows[at])[1], words: words.join(' ') };
}

// What agy answered to the switch `line` typed between these two screens; null while it has not. Output of a running turn
// scrolls an older answer up, which alone made it look new (the same pick twice): a new one is one more, or says something else.
// The same words again can be the older answer with fewer rows under it, so there agy's bottom line has to name the model too.
function switchAnswer(before, after, line) {
  const [old, now] = [lastAnswer(before), lastAnswer(after)];
  if (!now.words || (line && now.command !== /^\/(\w+)/.exec(line)[1])) return null;
  if (now.count <= old.count && now.words === old.words && now.command === old.command
    && !(now.below < old.below && line && switchFits(line, footerModel(after)))) return null;
  const set = /^(?:Model|Effort) set to\s+(.+)$/i.exec(now.words);
  if (set && line && !switchFits(line, set[1])) return null;
  return { ok: Boolean(set), words: now.words };
}

async function readSettings(file, io) {
  let text = null;
  try { text = (await io.readFile(file, 'utf8')).replace(/^\uFEFF/, ''); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (text === null || !text.trim()) return {};
  const value = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
  return value;
}

// Runs `work` (the typing), then gives the account its own default back: only when the switch was `sent`, and only over what
// this switch saved (`mine`). Another terminal may have changed the default meanwhile, and that one stays. One at a time for one
// account, in every Harbor process: a second switch would otherwise take the first one's pick for the default. `failed` hears
// when the default could not be put back.
async function keepingDefault(stateDir, work, { lock, sent = () => true, mine = () => true, failed = () => {}, io = fs.promises, sleep = (ms) => new Promise((done) => { setTimeout(done, ms); }), log = () => {} }) {
  const file = path.join(stateDir, 'settings.json');
  return lock(`harbor-gemini-default:${path.resolve(stateDir).toLowerCase()}`, async () => {
    let own;
    try { own = await readSettings(file, io); } catch {
      const error = new Error(`Harbor could not read ${file}, so it could not keep this account's default model safe, and changed nothing. Repair the file, or change the model in the >_ terminal`);
      error.code = 'GEMINI_SETTINGS_UNREADABLE';
      throw error;
    }
    try { return await work(); } finally {
      if (sent()) {
      // agy writes the file a moment before or after its answer. The same model as the default leaves it as it was.
      for (let waited = 0; waited <= SAVED_MS; waited += 100) {
        let now = null;
        let held = '';
        try { held = await io.readFile(file, 'utf8'); now = await readSettings(file, io); } catch { /* being written */ }
        if (now && now.model !== own.model) {
          const saved = now.model;
          if (!mine(saved)) break;
          if ('model' in own) now.model = own.model; else delete now.model;
          const next = `${file}.harbor-${process.pid}.tmp`;
          try {
            await io.writeFile(next, `${JSON.stringify(now, null, 2)}\n`);
            // Somebody else may have saved meanwhile: then it is read again.
            if (await io.readFile(file, 'utf8') !== held) { await io.rm(next, { force: true }); continue; }
            await io.rename(next, file);
          } catch (error) { log(`gemini default model not put back: ${error.message}`); failed(saved, error); await io.rm(next, { force: true }).catch(() => {}); }
          break;
        }
        await sleep(100);
      }
      }
    }
  });
}

module.exports = { geminiSwitch, sameFamily, footerModel, switchFits, switchAnswer, keepingDefault };
