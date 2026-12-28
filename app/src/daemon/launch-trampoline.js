'use strict';

// Runs as a WMI-created process (see launch-outside-job.js), so it and what it
// starts are in no caller's Windows job. Reads the launch spec, deletes it (it
// holds the daemon's environment), starts the detached watcher windowless with
// the spec's env and log, reports its pid, exits. Argument: spec file path.
const fs = require('node:fs');
// FIRST, before child_process is destructured: this process has no console, so
// anything started without windowsHide would get a visible one.
require('./win-hide-children.js').install();
const { spawn } = require('node:child_process');

const specPath = process.argv[2];
const spec = JSON.parse(fs.readFileSync(specPath, 'utf8'));
try { fs.rmSync(specPath, { force: true }); } catch {}

const logFd = fs.openSync(spec.logPath, 'a');
const child = spawn(spec.execPath, spec.args, {
  detached: true, env: spec.env, stdio: ['ignore', logFd, logFd], windowsHide: true,
});
child.unref();
fs.closeSync(logFd);
fs.writeFileSync(spec.resultPath, JSON.stringify({ pid: child.pid }));
