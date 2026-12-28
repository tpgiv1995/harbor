'use strict';

// CODEX PERMISSION MODES. Every codex launch and resume used to hard-code
// --dangerously-bypass-approvals-and-sandbox. The bypass stays the default
// ('full'); the other three are choices the session popover and `bin/ai
// --permission` can make, and a resume reads back which one a session ran in.
//
// The flag sets were checked against codex's own parser (0.160.0, and accepted
// by 0.177.3), not its help text: --approve-for-me CONFLICTS with -s, -a and the bypass flag (clap refuses
// "the argument '--approve-for-me' cannot be used with '--sandbox'"), so auto is
// that flag alone. -a takes only on-request and never on 0.160.0. Ask and
// read-only mirror codex's own /approvals presets (on-request over a
// workspace-write or read-only sandbox) and pin approvals_reviewer=user, the
// config key codex validates (`bogus` is refused with the three allowed values),
// so a home whose config.toml routes approvals to auto_review cannot quietly
// turn "Ask" into auto, and the rollout records which one ran.
//
// One module for bin/ai (argv), the popover (labels) and resume (readback), so
// the flags, the names and the readback cannot drift apart.

const CODEX_PERMISSIONS = Object.freeze([
  Object.freeze({ id: 'auto', label: 'Auto', hint: 'Can change its own folder. A second model decides when it asks for more.', writesFolder: true }),
  Object.freeze({ id: 'ask', label: 'Ask', hint: 'Can change its own folder. Asks you before anything more.', writesFolder: true }),
  Object.freeze({ id: 'read-only', label: 'Read-only', hint: 'Can only read. Asks you before changing anything.', writesFolder: false }),
  Object.freeze({ id: 'full', label: 'Full access', hint: 'No sandbox, and it never asks.', writesFolder: false }),
]);

// Harbor's codex panes have always run with the bypass flag; that is still
// what a launch gets unless another mode is picked.
const DEFAULT_CODEX_PERMISSION = 'full';

// What a session can also have run in, read back from its record and resumed as
// it was. Not offered as choices: they come from a config.toml or codex's own
// flags. A refusal stays a refusal ("never" asks nobody), and full access that
// asked keeps asking.
const RECORDED_ONLY = Object.freeze([
  Object.freeze({ id: 'read-only-never', label: 'Read-only, never asks' }),
  Object.freeze({ id: 'write-never', label: 'Workspace-write, never asks' }),
  Object.freeze({ id: 'full-ask', label: 'Full access, asks you' }),
]);

const flags = (approval, sandbox) => Object.freeze(['-a', approval, '-s', sandbox, '-c', 'approvals_reviewer=user']);
const ARGS = Object.freeze({
  auto: Object.freeze(['--approve-for-me']),
  ask: flags('on-request', 'workspace-write'),
  'read-only': flags('on-request', 'read-only'),
  full: Object.freeze(['--dangerously-bypass-approvals-and-sandbox']),
  'read-only-never': flags('never', 'read-only'),
  'write-never': flags('never', 'workspace-write'),
  'full-ask': flags('on-request', 'danger-full-access'),
});

function isCodexPermission(mode) {
  return Object.prototype.hasOwnProperty.call(ARGS, mode);
}

function codexPermissionArgs(mode) {
  if (!isCodexPermission(mode)) throw new Error(`unknown codex permission mode: ${mode} (auto, ask, read-only, full)`);
  return [...ARGS[mode]];
}

function codexPermissionLabel(mode) {
  return [...CODEX_PERMISSIONS, ...RECORDED_ONLY].find((item) => item.id === mode)?.label || null;
}

// The sandbox a record names: 'danger-full-access', 'workspace-write',
// 'read-only', null when it names none or one this version does not know, or
// 'other' for a profile that allows LESS than every sandbox above.
// `sandbox_policy` is on a turn; a settings change between turns carries only
// the permission profile (codex 0.177.3). What the profile GRANTS decides, before
// what it is called: "disabled" is no sandbox. A managed one is a list of paths:
// workspace-write when the session's own folder may be written, read-only when it
// may not (writing one other folder, or one folder inside the project, is not
// worth writing the whole project), and neither when it keeps some path from being
// read, because both sandboxes read everything. A turn carries the sandbox's name
// and the profile side by side: the narrower of the two is the answer.
const SANDBOXES = ['read-only', 'workspace-write', 'danger-full-access']; // narrowest first
const PROFILE_NAMES = Object.freeze({ 'danger-full-access': 'danger-full-access', workspace: 'workspace-write', 'workspace-write': 'workspace-write', 'read-only': 'read-only' });
const WORKSPACE_KINDS = new Set(['project_roots', 'current_working_directory', 'cwd', 'root']);
const pathKey = (value) => {
  const key = String(value || '').replaceAll('\\', '/').replace(/^\/\/\?\//, '').replace(/\/+$/, '');
  return /^[a-z]:/i.test(key) ? key.toLowerCase() : key;
};
function managedSandbox(entries, cwd) {
  const kind = (entry) => (entry?.path?.type === 'special' ? entry.path.value?.kind : null);
  const reads = (entry) => entry?.access === 'read' || entry?.access === 'write';
  if (entries.some((entry) => !reads(entry)) || !entries.some((entry) => kind(entry) === 'root')) return 'other';
  const workspace = (entry) => (WORKSPACE_KINDS.has(kind(entry)) && !entry.path.value.subpath)
    || (entry.path?.type === 'path' && Boolean(cwd) && pathKey(entry.path.value ?? entry.path.path) === pathKey(cwd));
  return entries.some((entry) => entry.access === 'write' && workspace(entry)) ? 'workspace-write' : 'read-only';
}
function profileSandbox(profile, cwd) {
  if (profile.type === 'disabled') return 'danger-full-access';
  const entries = profile.file_system?.entries;
  return Array.isArray(entries) && entries.length ? managedSandbox(entries, cwd) : null;
}
function sandboxType({ sandboxPolicy, activeProfile, permissionProfile, cwd }) {
  const named = typeof sandboxPolicy === 'string' ? sandboxPolicy : sandboxPolicy?.type;
  const says = [];
  if (named) says.push(SANDBOXES.includes(named) ? named : null);
  if (permissionProfile) says.push(profileSandbox(permissionProfile, cwd));
  if (!says.length) return PROFILE_NAMES[String(activeProfile?.id || '').replace(/^:/, '')] || null;
  if (says.includes('other')) return 'other';
  return says.includes(null) ? null : SANDBOXES.find((sandbox) => says.includes(sandbox));
}

// Which mode a session ran in, read back from what codex RECORDED. A resume is
// never wider than the record: full access needs a record that says no sandbox
// AND no approvals, and a record that cannot be understood comes back read-only,
// asking before anything else. An approval policy with no flag of its own
// (untrusted, granular) asks inside the sandbox; without a sandbox it gets one.
// null when every mode would be wider than the record: the caller refuses.
function codexPermissionFromPolicy(record = {}) {
  const sandbox = sandboxType(record);
  if (sandbox === 'other') return null;
  const never = record.approvalPolicy === 'never';
  const onRequest = ['on-request', 'on-failure'].includes(record.approvalPolicy);
  if (sandbox === 'danger-full-access') return never ? 'full' : onRequest ? 'full-ask' : 'ask';
  if (sandbox === 'workspace-write') {
    if (never) return 'write-never';
    return onRequest && ['auto_review', 'guardian_subagent'].includes(record.approvalsReviewer) ? 'auto' : 'ask';
  }
  return sandbox && never ? 'read-only-never' : 'read-only';
}

module.exports = {
  CODEX_PERMISSIONS,
  DEFAULT_CODEX_PERMISSION,
  isCodexPermission,
  codexPermissionArgs,
  codexPermissionLabel,
  codexPermissionFromPolicy,
};
