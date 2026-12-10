#!/usr/bin/env node
// Probe PermissionRequest hook: record stdin; answer allow only when <outDir>/allow exists.
import fs from 'node:fs';
import path from 'node:path';
const outDir = process.argv[2];
let raw = '';
process.stdin.setEncoding('utf8');
for await (const c of process.stdin) raw += c;
let input = {};
try { input = JSON.parse(raw); } catch {}
const allow = fs.existsSync(path.join(outDir, 'allow'));
fs.appendFileSync(path.join(outDir, 'pr.jsonl'), JSON.stringify({ at: new Date().toISOString(), allow, input }) + '\n');
if (allow) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'allow' } } }));
process.exit(0);
