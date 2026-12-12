'use strict';

// Where the Cursor CLI keeps its sign-in, and the environment every cursor-agent
// child needs so that sign-in survives the run.
//
// A Cursor User API key sign-in has to be RESUPPLIED on every run (2026-10-13,
// read in the 2026.10.12 bundle and measured on a copy): when auth.json holds an
// `apiKey` and a run passes none (no --api-key, no CURSOR_API_KEY), cursor-agent's
// login check DELETES auth.json, signing the CLI out. A run that does pass the key
// reuses the stored token while it is valid and trades the key for a new one-hour
// token when it is not. So every cursor child Harbor starts (panes, resumes, the
// model list, the updater) carries the stored key in its environment. A browser
// sign-in stores no key and is left exactly as it was.
//
// THE CREDENTIAL STORE IS PINNED TO THE FILE (2026-12-12, the 2026.12.10 review). From
// the secret-store build family (2026.11.22 measured: the sign-in left auth.json for
// the Windows secret store and auth.json became {"storedIn":"os-secret-store"}; 2026.12.10
// carries the same code, a DPAPI file named auth.dpapi beside auth.json) cursor-agent's
// default credential store on Windows migrates auth.json into that store on its first
// run, key supplied or not, and then Harbor's usage read and this helper find no key.
// AGENT_CLI_CREDENTIAL_STORE=file is the CLI's own switch back to the plain file; the
// 2026.11.05 build reads the same variable and treats it as what it already does, so
// pinning it is harmless on the reviewed build and holds on the next one.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function cursorAuthFile(home = os.homedir(), env = process.env, platform = process.platform) {
  if (platform === 'win32') return path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Cursor', 'auth.json');
  if (platform === 'darwin') return path.join(home, '.cursor', 'auth.json');
  return path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'cursor', 'auth.json');
}

// The env to start cursor-agent with: `env` itself when it already names a key or
// no key is stored, else a copy with CURSOR_API_KEY set to the stored key. An
// empty CURSOR_API_KEY counts as none, because cursor-agent treats it as none.
const CURSOR_STORE_ENV = Object.freeze({ AGENT_CLI_CREDENTIAL_STORE: 'file' });

function withFileStore(env) {
  return env.AGENT_CLI_CREDENTIAL_STORE === 'file' ? env : { ...env, ...CURSOR_STORE_ENV };
}

function cursorAuthEnv(env = process.env, { home = os.homedir(), platform = process.platform, readFile = fs.readFileSync } = {}) {
  if (typeof env.CURSOR_API_KEY === 'string' && env.CURSOR_API_KEY) return withFileStore(env);
  let key = null;
  try {
    key = JSON.parse(readFile(cursorAuthFile(home, env, platform), 'utf8')).apiKey;
  } catch {
    return withFileStore(env);
  }
  return withFileStore(typeof key === 'string' && key ? { ...env, CURSOR_API_KEY: key } : env);
}

module.exports = { cursorAuthFile, cursorAuthEnv, CURSOR_STORE_ENV };
