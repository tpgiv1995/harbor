'use strict';

const path = require('node:path');

const FILETIME_EPOCH_MS = 11644473600000;
// Two seconds keeps app-side questions inside their fast-path budget while
// avoiding needless kernel-table churn. CPU/orphan sweeps explicitly refresh
// at their decision boundary, so their cadence is independent of this timer.
const DEFAULT_REFRESH_MS = 2000;
const DEFAULT_STALE_MS = 5000;

function loadNative() {
  const koffi = require('koffi');
  const ntdll = koffi.load('ntdll.dll');
  const kernel32 = koffi.load('kernel32.dll');
  const querySystem = ntdll.func('NtQuerySystemInformation', 'int32', ['int32', 'void*', 'uint32', 'void*']);
  const queryProcess = ntdll.func('NtQueryInformationProcess', 'int32', ['void*', 'int32', 'void*', 'uint32', 'void*']);
  const openProcess = kernel32.func('OpenProcess', 'void*', ['uint32', 'int32', 'uint32']);
  const closeHandle = kernel32.func('CloseHandle', 'int32', ['void*']);
  const lastError = kernel32.func('GetLastError', 'uint32', []);
  const readMemory = kernel32.func('ReadProcessMemory', 'int32', ['void*', 'uint64', 'void*', 'uint64', 'void*']);
  const mismatch = 0xc0000004 | 0;
  const offsets = { next: 0, privateSet: 0x08, created: 0x20, user: 0x28, kernel: 0x30, nameLen: 0x38, namePtr: 0x40, pid: 0x50, ppid: 0x58, workingSet: 0x90, privateBytes: 0xc8 };
  let buffer = Buffer.alloc(2 * 1024 * 1024);
  const returned = Buffer.alloc(4);
  let clock = null; // what waited() needs, loaded at its first use
  return {
    snapshot() {
      for (;;) {
        const status = querySystem(5, buffer, buffer.length, returned);
        if (status === 0) break;
        if (status !== mismatch) throw new Error(`NtQuerySystemInformation failed: 0x${(status >>> 0).toString(16)}`);
        buffer = Buffer.alloc(Math.max(buffer.length * 2, returned.readUInt32LE(0) + 65536));
      }
      const table = new Map();
      const base = BigInt(koffi.address(buffer));
      let offset = 0;
      for (;;) {
        const pid = Number(buffer.readBigUInt64LE(offset + offsets.pid));
        const length = buffer.readUInt16LE(offset + offsets.nameLen);
        const pointer = buffer.readBigUInt64LE(offset + offsets.namePtr);
        const relative = Number(pointer - base);
        const name = length && relative >= 0 && relative + length <= buffer.length
          ? buffer.toString('utf16le', relative, relative + length) : '';
        table.set(pid, {
          pid, ppid: Number(buffer.readBigUInt64LE(offset + offsets.ppid)), name,
          created: buffer.readBigInt64LE(offset + offsets.created),
          cpuUsec: Number((buffer.readBigInt64LE(offset + offsets.user) + buffer.readBigInt64LE(offset + offsets.kernel)) / 10n),
          workingSet: Number(buffer.readBigUInt64LE(offset + offsets.workingSet)),
          privateSet: Number(buffer.readBigUInt64LE(offset + offsets.privateSet)),
          privateBytes: Number(buffer.readBigUInt64LE(offset + offsets.privateBytes)),
        });
        const next = buffer.readUInt32LE(offset + offsets.next);
        if (!next) break;
        offset += next;
      }
      return table;
    },
    // How many ms ago the first thread with one of these names began its present wait: 0 while it runs, null when
    // the process has no such thread. Windows keeps the moment for every thread, so nobody has to watch for it.
    // Read from the last snapshot.
    waited(pid, names) {
      let offset = 0;
      while (Number(buffer.readBigUInt64LE(offset + offsets.pid)) !== pid) {
        const next = buffer.readUInt32LE(offset + offsets.next);
        if (!next) return null;
        offset += next;
      }
      if (!clock) {
        const basic = Buffer.alloc(64);
        if (querySystem(0, basic, basic.length, returned) !== 0) return null;
        clock = {
          tickMs: basic.readUInt32LE(4) / 10_000,
          now: kernel32.func('GetTickCount64', 'uint64', []),
          openThread: kernel32.func('OpenThread', 'void*', ['uint32', 'int32', 'uint32']),
          describe: kernel32.func('GetThreadDescription', 'int32', ['void*', '_Out_ void**']),
          free: kernel32.func('LocalFree', 'void*', ['void*']),
        };
      }
      if (!(clock.tickMs > 0)) return null;
      const ticks = Math.floor(Number(clock.now()) / clock.tickMs);
      let best = names.length;
      let ms = null;
      for (let i = 0, count = buffer.readUInt32LE(offset + 4); i < count; i += 1) {
        const at = offset + 0x100 + i * 0x50;
        if (at + 0x50 > buffer.length || Number(buffer.readBigUInt64LE(at + 0x28)) !== pid) return null;
        const handle = clock.openThread(0x0800, 0, Number(buffer.readBigUInt64LE(at + 0x30)));
        if (!handle) continue;
        const text = [null];
        let name = '';
        try {
          if (clock.describe(handle, text) >= 0 && text[0]) { name = koffi.decode(text[0], 'char16_t', -1); clock.free(text[0]); }
        } finally { closeHandle(handle); }
        const rank = names.indexOf(name);
        if (rank < 0 || rank >= best) continue;
        best = rank;
        const waiting = buffer.readUInt32LE(at + 0x44) === 5;
        ms = waiting ? Math.max(0, (ticks - buffer.readUInt32LE(at + 0x18)) | 0) * clock.tickMs : 0;
      }
      return ms;
    },
    commandLine(pid) {
      const handle = openProcess(0x1000, 0, pid);
      if (!handle) return { ok: false, error: `OpenProcess: ${lastError()}` };
      try {
        let output = Buffer.alloc(4096);
        for (;;) {
          const status = queryProcess(handle, 60, output, output.length, returned);
          if (status === 0) break;
          if (status !== mismatch || output.length >= 1024 * 1024) return { ok: false, error: `NtQueryInformationProcess: 0x${(status >>> 0).toString(16)}` };
          output = Buffer.alloc(Math.max(output.length * 2, returned.readUInt32LE(0) + 16));
        }
        const length = output.readUInt16LE(0);
        const relative = Number(output.readBigUInt64LE(8) - BigInt(koffi.address(output)));
        if (relative < 0 || relative + length > output.length) return { ok: false, error: 'cmdline pointer outside buffer' };
        return { ok: true, cmdline: output.toString('utf16le', relative, relative + length) };
      } finally { closeHandle(handle); }
    },
    // A process's folder, and the variables it was started with that are NAMED here. An environment holds keys and
    // passwords too: nothing but the names asked for leaves this function.
    origin(pid, names) {
      const handle = openProcess(0x1010, 0, pid);
      if (!handle) return null;
      const read = (address, size) => {
        const out = Buffer.alloc(size);
        return size && readMemory(handle, address, out, size, null) ? out : null;
      };
      try {
        const basic = Buffer.alloc(48);
        if (queryProcess(handle, 0, basic, basic.length, null) !== 0) return null;
        const params = read(basic.readBigUInt64LE(8) + 0x20n, 8)?.readBigUInt64LE(0);
        const block = params ? read(params, 0x3f8) : null;
        if (!block) return null;
        const folder = read(block.readBigUInt64LE(0x40), block.readUInt16LE(0x38))?.toString('utf16le') || null;
        const size = Math.min(Number(block.readBigUInt64LE(0x3f0)), 1024 * 1024);
        const text = read(block.readBigUInt64LE(0x80), size)?.toString('utf16le') || '';
        const env = {};
        for (const line of text.split('\0')) {
          const at = line.indexOf('=');
          if (at > 0 && names.includes(line.slice(0, at))) env[line.slice(0, at)] = line.slice(at + 1);
        }
        return { folder, env };
      } finally { closeHandle(handle); }
    },
  };
}

function createProcessIntel(options = {}) {
  const clock = options.clock || Date.now;
  const log = options.log || (() => {});
  const platform = options.platform || process.platform;
  const refreshMs = Number(options.refreshMs ?? process.env.HARBOR_SESSIOND_INTEL_REFRESH_MS ?? DEFAULT_REFRESH_MS);
  const staleMs = Number(options.staleMs ?? process.env.HARBOR_SESSIOND_INTEL_STALE_MS ?? DEFAULT_STALE_MS);
  let native = options.native || null;
  let table = null;
  let capturedAt = 0;
  let timer = null;
  let failure = null;
  let logged = false;
  const cmdlines = new Map();

  function disable(error) {
    failure = error instanceof Error ? error : new Error(String(error));
    table = null;
    if (!logged) { logged = true; log(`process intel unavailable: ${failure.message}; using PowerShell CIM fallback`); }
    return null;
  }
  function refresh() {
    if (failure) return null;
    try {
      if (!native) native = loadNative();
      const next = native.snapshot();
      const self = next.get(process.pid);
      if (!self || self.ppid !== process.ppid || !/^(node|electron)(\.exe)?$/i.test(path.win32.basename(self.name || ''))) {
        throw new Error(`SYSTEM_PROCESS_INFORMATION layout self-check failed (pid=${process.pid}, ppid=${self?.ppid}, name=${self?.name || ''})`);
      }
      table = next;
      capturedAt = clock();
      for (const [key] of cmdlines) {
        const [pid, created] = key.split(':');
        if (String(next.get(Number(pid))?.created) !== created) cmdlines.delete(key);
      }
      return table;
    } catch (error) { return disable(error); }
  }
  function fresh() { return table && clock() - capturedAt <= staleMs ? table : null; }
  function age() { return table ? Math.max(0, clock() - capturedAt) : null; }
  function cmdline(pid, source = fresh()) {
    const row = source?.get(pid);
    if (!row) return '';
    const key = `${pid}:${row.created}`;
    if (!cmdlines.has(key)) {
      const answer = native.commandLine(pid);
      cmdlines.set(key, answer?.ok ? String(answer.cmdline || '') : '');
    }
    return cmdlines.get(key);
  }
  function info(pid) {
    const source = fresh();
    if (!source) return null;
    const row = source.get(pid);
    if (!row) return { age_ms: age(), alive: false, pid };
    const command = cmdline(pid, source);
    return { age_ms: age(), alive: true, pid, ppid: row.ppid, name: row.name, cmdline: command, created: Number(row.created), startedAt: Number(row.created) / 10000 - FILETIME_EPOCH_MS, cpuUsec: row.cpuUsec, workingSet: row.workingSet, privateBytes: row.privateBytes };
  }
  function tree(pid, { maxDepth = 12, maxNodes = 64 } = {}) {
    const source = fresh();
    if (!source || !source.has(pid)) return null;
    const children = new Map();
    for (const row of source.values()) { if (!children.has(row.ppid)) children.set(row.ppid, []); children.get(row.ppid).push(row.pid); }
    const rows = []; const queue = [{ pid, depth: 0 }]; const seen = new Set();
    while (queue.length && rows.length < maxNodes) {
      const item = queue.shift();
      if (seen.has(item.pid) || item.depth >= maxDepth) continue;
      seen.add(item.pid);
      const row = source.get(item.pid); if (!row) continue;
      rows.push({ pid: row.pid, ppid: row.ppid, name: row.name, cmdline: cmdline(row.pid, source), created: Number(row.created), startedAt: Number(row.created) / 10000 - FILETIME_EPOCH_MS, depth: item.depth });
      for (const child of children.get(item.pid) || []) queue.push({ pid: child, depth: item.depth + 1 });
    }
    return { age_ms: age(), processes: rows };
  }
  function find(needle) {
    const source = fresh();
    if (!source) return null;
    const matches = [];
    if (!needle) return { age_ms: age(), processes: matches };
    for (const row of source.values()) { const command = cmdline(row.pid, source); if (command && command.includes(needle)) matches.push({ pid: row.pid, ppid: row.ppid, name: row.name, cmdline: command, created: Number(row.created) }); }
    return { age_ms: age(), processes: matches };
  }
  function cpuTable() { const source = fresh(); return source && new Map([...source].map(([pid, row]) => [pid, { ppid: row.ppid, cpuUsec: row.cpuUsec }])); }
  function orphanTable() { const source = fresh(); return source && new Map([...source].map(([pid, row]) => [pid, { ppid: row.ppid, command: cmdline(pid, source), created: Number(row.created) }])); }
  function alive(pid, created) { const row = fresh()?.get(pid); return Boolean(row && (created === undefined || String(row.created) === String(created))); }
  function start() { if (platform !== 'win32' || process.env.HARBOR_SESSIOND_NO_INTEL === '1') return disable(new Error(platform !== 'win32' ? 'not win32' : 'opted out')); refresh(); if (!failure && refreshMs > 0) { timer = setInterval(refresh, refreshMs); timer.unref?.(); } return !failure; }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  return { start, stop, refresh, info, tree, find, cmdline, alive, cpuTable, orphanTable, age, get available() { return !failure && Boolean(table); }, get reason() { return failure?.message || null; } };
}

module.exports = { createProcessIntel, loadNative, FILETIME_EPOCH_MS, DEFAULT_REFRESH_MS, DEFAULT_STALE_MS };
