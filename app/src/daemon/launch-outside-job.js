'use strict';

// START THE DAEMON WATCHER OUTSIDE THE CALLER'S WINDOWS JOB (2026-11-22).
//
// A process is in the job its CREATOR was in. `detached: true` in libuv only
// sets DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP: it never breaks away from a
// job, and the session jobs (win-job.js) grant no breakaway to break away with.
// So a `harbor-sessiond start|handover|recover` run from an agent session put
// the new daemon in that session's job, and ending the session (keeper.js
// terminateJob) ended the daemon and every pane with it.
//
// The fix is to have a creator that is NOT in the caller's job make the
// watcher: Win32_Process.Create (WMI) hands the command to the WMI service, so
// the new process has no job of the caller's and still lands in the caller's
// interactive session (measured 2026-11-22: session 1, IsProcessInJob false).
// WMI carries no environment, so the process it creates is a tiny trampoline
// (launch-trampoline.js) that reads the real launch spec (env, argv, log) from a
// private file, deletes it, and starts the watcher exactly as the direct path
// does. Every hop is windowless: the PowerShell that talks to WMI is spawned
// with windowsHide, the WMI process gets ShowWindow=0, the trampoline runs as a
// GUI-subsystem node (ELECTRON_RUN_AS_NODE) with no console of its own.
//
// Only a caller that is itself in a job pays for the extra hop; a caller in no
// job takes the original direct spawn unchanged. If WMI refuses twice (service off,
// PowerShell missing), it falls back to the direct spawn and says so on stderr and
// in the verdict: a daemon that starts in the caller's job is the old behavior, a
// daemon that does not start is worse, because then no session can be reached at
// all. A handover has a daemon to lose, so it takes nothing instead (orNothing).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const TRAMPOLINE = path.join(__dirname, 'launch-trampoline.js');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// The direct spawn. A refused launch (access denied, no resources) is told in the
// 'error' event after spawn() has returned, and unheard it ends this process: so
// wait for one or the other and throw it to the caller, who may still have a way back.
async function directSpawn({ execPath, args, env, logPath }) {
  const logFd = fs.openSync(logPath, 'a');
  try {
    const child = spawn(execPath, args, {
      detached: true,
      env,
      stdio: ['ignore', logFd, logFd],
      // Without this a detached console child gets a NEW console, which
      // Windows 11's default terminal host shows as a VISIBLE window; closing
      // it sends CTRL_CLOSE to everything attached (the 2026-08-14 massacre,
      // live-caught again 2026-08-20).
      windowsHide: true,
    });
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
    child.unref();
    return { pid: child.pid, via: 'direct', outsideJob: false };
  } finally { fs.closeSync(logFd); }
}

const quote = (value) => `"${String(value).replace(/"/g, '""')}"`;

// Runs `cmd /c set ELECTRON_RUN_AS_NODE=1 && <execPath> <trampoline> <spec>` as
// a WMI-created process. The set is what keeps an Electron execPath from
// opening the GUI app: WMI's own environment has no ELECTRON_RUN_AS_NODE.
function wmiCommandLine(execPath, specPath) {
  return `cmd.exe /d /s /c "set ELECTRON_RUN_AS_NODE=1&& ${quote(execPath)} ${quote(TRAMPOLINE)} ${quote(specPath)}"`;
}

const CREATE_SCRIPT = [
  '$ErrorActionPreference = "Stop"',
  '$startup = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }',
  '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:HARBOR_LAUNCH_CMDLINE; CurrentDirectory = $env:HARBOR_LAUNCH_CWD; ProcessStartupInformation = $startup }',
  'if ($r.ReturnValue -ne 0) { [Console]::Error.WriteLine("Win32_Process.Create returned " + $r.ReturnValue); exit 3 }',
].join('; ');

function runPowerShell(env, timeoutMs) {
  return new Promise((resolve) => {
    let stderr = '';
    let settled = false;
    const finish = (value) => { if (!settled) { settled = true; resolve(value); } };
    let child;
    try {
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CREATE_SCRIPT], {
        env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      });
    } catch (error) { finish({ ok: false, reason: error.message }); return; }
    // If this timer fires AFTER WMI Create already succeeded, the caller falls back
    // to a direct start and a second watcher is spawned. That is harmless: the
    // store gate (probeStoreOwner, exit 3) turns the loser away, so one daemon serves.
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish({ ok: false, reason: `powershell timed out after ${timeoutMs} ms` }); }, timeoutMs);
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => { clearTimeout(timer); finish({ ok: false, reason: error.message }); });
    child.once('exit', (code) => { clearTimeout(timer); finish(code === 0 ? { ok: true } : { ok: false, reason: `powershell exited ${code}: ${stderr.trim().slice(0, 300)}` }); });
  });
}

async function launchViaWmi({ execPath, args, env, logPath, scratchDir, timeoutMs = 20000 }) {
  const id = crypto.randomBytes(6).toString('hex');
  const specPath = path.join(scratchDir, `launch-${process.pid}-${id}.json`);
  const resultPath = `${specPath}.result`;
  // The spec carries the daemon's scrubbed environment (no secrets: cleanDaemonEnv)
  // and is deleted by the trampoline as its first act. It sits in the store's
  // own directory under the profile folder, so Windows' ACL on that folder is
  // what guards it; the 0o600 mode is honoured on POSIX and a no-op on Windows.
  fs.writeFileSync(specPath, JSON.stringify({ execPath, args, env, logPath, resultPath }), { mode: 0o600 });
  try {
    const created = await runPowerShell({
      ...process.env,
      HARBOR_LAUNCH_CMDLINE: wmiCommandLine(execPath, specPath),
      HARBOR_LAUNCH_CWD: path.dirname(TRAMPOLINE),
    }, timeoutMs);
    if (!created.ok) return { failed: created.reason };
    // The WMI process exists; from here a second launch could double-start, so
    // no fallback: report what the trampoline wrote, or no pid, and let the
    // caller's readiness wait decide.
    let pid = null;
    for (const deadline = Date.now() + timeoutMs; Date.now() < deadline;) {
      try { pid = JSON.parse(fs.readFileSync(resultPath, 'utf8')).pid ?? null; break; } catch {}
      await sleep(50);
    }
    return { pid, via: 'wmi', outsideJob: true };
  } finally {
    for (const file of [specPath, resultPath]) { try { fs.rmSync(file, { force: true }); } catch {} }
  }
}

// Start `execPath ...args` detached with stdout/stderr appended to logPath and
// `env`, in no session's job. Returns { pid, via, outsideJob }; with orNothing,
// { failed } instead of a start inside the caller's job.
async function startDetachedOutsideJob(options, { inJob, wmi = launchViaWmi, orNothing = false } = {}) {
  if (process.platform === 'win32') {
    const probe = inJob ?? require('./win-job.js').processInAnyJob;
    if (probe() !== false) { // in a job, or unreadable: go outside
      let result = await wmi(options);
      if (result.failed) result = await wmi(options);
      if (!result.failed || orNothing) return result;
      process.stderr.write(`could not start outside the caller's Windows job (${result.failed}); falling back to a direct detached start, which stays in the caller's job\n`);
      return { ...(await directSpawn(options)), inCallersJob: true };
    }
  }
  return directSpawn(options);
}

module.exports = { startDetachedOutsideJob, launchViaWmi, directSpawn, wmiCommandLine };
