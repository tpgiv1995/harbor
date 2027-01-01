import React, { useEffect, useRef, useState } from 'react';
import model from '../wizard-model.cjs';
import homeCheck from '../codex-home-check.cjs';
import { Field, PathInput, TextInput, Toggle, errorFor, setupBadgeStyle } from './controls.jsx';

// Step 3. Codex (any number of accounts), Cursor and Gemini, same shape as the
// Claude step: detect the binary, confirm the account where it can be read,
// allow zero.
//
// A Codex account IS readable (2026-10-15): its home's auth.json carries the
// ChatGPT login's id_token, and main reads back only that token's email claim,
// the same confirmation the Claude step shows from .claude.json. An API-key
// login has no email and says so. Cursor and Gemini record no account email
// Harbor can read, so they show no confirmation line rather than a guessed one.
function CodexAccounts({ state, patch, errors }) {
  const accounts = state.codex.accounts || [];
  const [note, setNote] = useState(null);
  // Rows being read back, by account id (never by index: a removed row shifts
  // every index after it).
  const [checking, setChecking] = useState({});
  const patchRef = useRef(patch);
  patchRef.current = patch;
  const checkerRef = useRef(null);
  // Debounced, tagged by account id and path; an answer for a row that is gone
  // or whose home changed since is dropped.
  // Built lazily and dropped on unmount, so a remount (StrictMode) gets a live one.
  const checker = () => {
    if (!checkerRef.current) {
      checkerRef.current = homeCheck.createCodexHomeChecker({
        readHome: (payload) => window.harbor.setup.readHome(payload),
        apply: (accountId, home, fields) => patchRef.current((prev) => homeCheck.applyCodexHomeResult(prev, accountId, home, fields)),
        onChecking: (accountId, busy) => setChecking((prev) => {
          if (Boolean(prev[accountId]) === busy) return prev;
          const next = { ...prev };
          if (busy) next[accountId] = true;
          else delete next[accountId];
          return next;
        }),
      });
    }
    return checkerRef.current;
  };
  // A saved row shows the account it had when it was saved; the home may hold
  // another login by now.
  useEffect(() => {
    for (const account of accounts) if (account.configHome) checker().check(account.id, account.configHome, { immediate: true });
    return () => {
      checkerRef.current?.dispose();
      checkerRef.current = null;
    };
  }, []);

  const setAccount = (accountId, patchObj) => patch((prev) => ({
    ...prev,
    codex: {
      ...prev.codex,
      accounts: prev.codex.accounts.map((account) => (account.id === accountId ? { ...account, ...patchObj } : account)),
    },
  }));

  const recheck = (accountId, home, options) => checker().check(accountId, home, options);

  const signIn = async (account) => {
    const result = await window.harbor.setup.login({
      provider: 'codex',
      bin: state.codex.bin,
      configHome: account.configHome,
    });
    setNote(result?.launched
      ? { kind: 'ok', text: result.note, command: result.manualCommand, label: result.manualCommandLabel }
      : { kind: 'warn', text: result?.reason || 'Harbor could not open a terminal.', command: result?.manualCommand, label: result?.manualCommandLabel });
  };

  return (
    <>
      {accounts.map((account, index) => (
        <div className="setup-subcard" key={account.id}>
          <div className="setup-profile-head">
            <span className="setup-badge" style={setupBadgeStyle(account)}>{account.letter}</span>
            <strong className="setup-profile-name">{account.label}</strong>
            {accounts.length > 1 ? (
              <button
                type="button"
                className="setup-btn ghost setup-remove"
                onClick={() => {
                  checker().cancel(account.id);
                  patch((prev) => ({
                    ...prev,
                    codex: { ...prev.codex, accounts: prev.codex.accounts.filter((row) => row.id !== account.id) },
                  }));
                }}
              >
                Remove
              </button>
            ) : null}
          </div>
          <div className="setup-grid">
            <Field label="Name" error={errorFor(errors, `codex.accounts.${index}.label`)}>
              <TextInput value={account.label} onChange={(value) => setAccount(account.id, { label: value })} />
            </Field>
            <Field
              label="Codex home"
              error={errorFor(errors, `codex.accounts.${index}.configHome`)}
              hint="The folder holding this account's codex sessions."
            >
              <PathInput
                value={account.configHome}
                onChange={(value) => { setAccount(account.id, { configHome: value, email: null, emailReason: null }); recheck(account.id, value); }}
                placeholder="/home/you/.codex"
                title="Choose the codex home"
              />
            </Field>
          </div>
          <div className="setup-account" data-authed={account.email ? '1' : '0'}>
            <span className="setup-account-dot" aria-hidden="true" />
            <span className="setup-account-note">
              {checking[account.id] ? 'Checking…'
                : account.email ? <>Signed in as <strong>{account.email}</strong></>
                  : (account.emailReason || 'No account email read from this home yet. Sign in, then check again.')}
            </span>
            <button type="button" className="setup-btn ghost setup-recheck" onClick={() => recheck(account.id, account.configHome, { immediate: true })}>
              Check again
            </button>
            <button type="button" className="setup-btn ghost setup-signin" onClick={() => signIn(account)}>
              Sign in
            </button>
          </div>
        </div>
      ))}
      {note ? (
        <div className={`setup-note ${note.kind === 'ok' ? '' : 'warn'}`}>
          <p>{note.text}</p>
          {note.command ? <><div className="setup-note-fine">{note.label || 'Shell command'}</div>
            <div className="setup-cmd"><code>{note.command}</code></div></> : null}
        </div>
      ) : null}
      <button
        type="button"
        className="setup-btn ghost setup-add-codex"
        onClick={() => patch((prev) => ({
          ...prev,
          codex: {
            ...prev.codex,
            accounts: [...prev.codex.accounts, model.seedCodexAccount({}, prev.codex.accounts.length, prev.codex.accounts)],
          },
        }))}
      >
        {accounts.length ? '+ Add another Codex account' : '+ Add a Codex account'}
      </button>
    </>
  );
}

// What a question needs to reach Harbor as Gemini asked it, with every choice and its description.
const HOOK_NOTE = {
  installed: 'Questions come to Harbor as forms',
  old: 'Its question hook is from an older Harbor',
  missing: 'Questions are read from its screen',
  other: 'Another "harbor" entry stands in its hooks.json',
};

function GeminiAccount({ account, bin, error, onSignIn }) {
  const [status, setStatus] = useState('unknown');
  const [hook, setHook] = useState(null);
  const [hookError, setHookError] = useState(null);
  const revision = useRef(0);
  const addHook = async () => {
    const started = ++revision.current;
    setHookError(null);
    const result = await window.harbor.setup.geminiHook({ home: account.configHome.trim() }).catch((failure) => ({ ok: false, reason: String(failure?.message || failure) }));
    if (started !== revision.current) return;
    if (result?.ok) setHook(result.hook); else setHookError(result?.reason || 'The hook was not added');
  };
  // Probe on entry and on Check again, never once per character of a path.
  const [probe, setProbe] = useState({ home: account.configHome, bin });
  const current = probe.home === account.configHome && probe.bin === bin;
  useEffect(() => {
    const started = ++revision.current;
    setHook(null);
    setHookError(null);
    if (!current || error || !bin || !account.configHome.trim()) {
      setStatus('unknown');
      return undefined;
    }
    setStatus('checking');
    window.harbor.setup.readHome({ provider: 'gemini', home: account.configHome.trim(), bin })
      .then(result => {
        if (started !== revision.current) return;
        setStatus(result?.status || 'unknown');
        setHook(result?.hook || null);
        setHookError(result?.reason || null);
      })
      .catch(() => { if (started === revision.current) setStatus('unknown'); });
    return () => { revision.current++; };
  }, [current, probe, error, account.configHome, bin]);
  const signedIn = status === 'signedIn';
  return <div className="setup-account" data-authed={signedIn ? '1' : '0'}>
    <span className="setup-account-dot" aria-hidden="true" />
    <span className="setup-account-note" role="status">
      {{ checking: 'Checking…', signedIn: 'Signed in', signedOut: 'Signed out', unknown: 'Sign-in status unknown' }[status]}
    </span>
    <button type="button" className="setup-btn ghost setup-recheck" disabled={!!error || status === 'checking'} onClick={() => setProbe({ home: account.configHome, bin })}>Check again</button>
    {!signedIn && <button type="button" className="setup-btn ghost setup-signin" disabled={!!error || status === 'checking'} onClick={onSignIn}>Sign in</button>}
    {current && (hook || hookError) && <span className="setup-account-note" role="status">{hookError || HOOK_NOTE[hook]}</span>}
    {current && ['missing', 'old'].includes(hook) && <button type="button" className="setup-btn ghost" onClick={addHook} title="Adds one entry named harbor to this account's hooks.json. Running sessions have it after a reopen">{hook === 'old' ? 'Update the hook' : 'Send them as forms'}</button>}
  </div>;
}

function GeminiCard({ state, patch, providers, errors }) {
  const [note, setNote] = useState(null);
  const { accounts, bin } = state.gemini;
  const update = change => patch(prev => ({ ...prev, gemini: { ...prev.gemini, accounts: change(prev.gemini.accounts, prev) } }));
  const signIn = async account => {
    const result = await window.harbor.setup.login({
      provider: 'gemini',
      bin: state.gemini.bin,
      configHome: account.configHome.trim(),
    });
    setNote(result?.launched
      ? { kind: 'ok', text: 'Sign in with Google for ' + account.label + ' in the terminal, then choose Check again.', command: result.manualCommand, label: result.manualCommandLabel }
      : { kind: 'warn', text: result?.reason || 'Harbor could not open a terminal.', command: result?.manualCommand, label: result?.manualCommandLabel });
  };
  return (
    <div className="setup-card" data-provider="gemini">
      <Toggle
        name="gemini"
        checked={state.gemini.enabled}
        onChange={(value) => patch((prev) => ({ ...prev, gemini: { ...prev.gemini, enabled: value } }))}
        label="Gemini"
        description={providers.gemini?.found
          ? `Found at ${providers.gemini.path}`
          : 'Not found. You can still enable it and enter the path yourself.'}
      />
      {state.gemini.enabled ? (
        <>
          <div className="setup-grid">
            <Field label="agy binary" error={errorFor(errors, 'gemini.bin')}>
              <TextInput
                value={state.gemini.bin}
                onChange={(value) => patch((prev) => ({ ...prev, gemini: { ...prev.gemini, bin: value } }))}
                mono
                placeholder="agy"
              />
            </Field>
          </div>
          {accounts.map((account, index) => {
            const field = key => errorFor(errors, 'gemini.accounts.' + index + '.' + key);
            const set = fields => update(rows => rows.map(row => row.id === account.id ? { ...row, ...fields } : row));
            return <div className="setup-subcard" key={account.id}>
              <div className="setup-profile-head">
                <span className="setup-badge" style={setupBadgeStyle(account)}>{account.letter}</span>
                <strong className="setup-profile-name">{account.label}</strong>
                <label className="setup-default-pick">
                  <input type="radio" name="gemini-default" checked={account === (accounts.find(row => row.isDefault) || accounts[0])}
                    onChange={() => update(rows => rows.map(row => ({ ...row, isDefault: row.id === account.id })))} />
                  <span>Default</span>
                </label>
                {accounts.length > 1 && <button type="button" className="setup-btn ghost setup-remove"
                  onClick={() => update(rows => rows.filter(row => row.id !== account.id))}>Remove</button>}
              </div>
              <div className="setup-grid three">
                <Field label="Name" error={field('label')}>
                  <TextInput value={account.label} onChange={label => set({ label })} />
                </Field>
                <Field label="Badge" error={field('letter')}>
                  <TextInput maxLength={1} value={account.letter} onChange={letter => set({ letter })} />
                </Field>
                <Field label="Color" error={field('color')}>
                  <input type="color" className="sf-input" value={account.color} onChange={event => set({ color: event.target.value })} />
                </Field>
              </div>
              <Field label="Gemini home" error={field('configHome')} hint="Use a different folder for each Google account." wide>
                <PathInput value={account.configHome} onChange={configHome => set({ configHome, email: null })}
                  placeholder={state.gemini.userProfile} title="Choose the folder Gemini keeps its state under" />
              </Field>
              <GeminiAccount account={account} bin={bin} error={!bin.trim() || !account.configHome.trim() || field('configHome')} onSignIn={() => signIn(account)} />
            </div>;
          })}
          <button type="button" className="setup-btn ghost setup-add-gemini"
            onClick={() => update((rows, prev) => [...rows, model.seedGeminiAccount(prev)])}>Add another Gemini account</button>
          <p className="setup-note-fine">Answer Google’s first-run setup and terms in the Gemini session window.</p>
          {note ? (
            <div className={`setup-note ${note.kind === 'ok' ? '' : 'warn'}`}>
              <p>{note.text}</p>
              {note.command ? <><div className="setup-note-fine">{note.label || 'Shell command'}</div>
                <div className="setup-cmd"><code>{note.command}</code></div></> : null}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function ProvidersStep({ state, patch, detected, errors, showErrors }) {
  const shown = showErrors ? errors : [];
  const providers = detected?.providers || {};
  const total = model.accountCount(state);

  return (
    <div className="setup-pane">
      <p className="setup-lede">
        Harbor drives Codex, Cursor, and Gemini sessions the same way it drives Claude ones. Turn on the
        ones you use. All three are optional, and you can leave them all off.
      </p>

      <div className="setup-card" data-provider="codex">
        <Toggle
          name="codex"
          checked={state.codex.enabled}
          onChange={(value) => patch((prev) => ({ ...prev, codex: { ...prev.codex, enabled: value, accounts: value && !prev.codex.accounts.length ? [model.seedCodexAccount(detected || {}, 0)] : prev.codex.accounts } }))}
          label="Codex"
          description={providers.codex?.found
            ? `Found at ${providers.codex.path}`
            : 'Not found on PATH. You can still enable it and enter the path yourself.'}
        />
        {state.codex.enabled ? (
          <>
            <Field label="codex binary" error={errorFor(shown, 'codex.bin')}>
              <TextInput
                value={state.codex.bin}
                onChange={(value) => patch((prev) => ({ ...prev, codex: { ...prev.codex, bin: value } }))}
                mono
                placeholder="codex"
              />
            </Field>
            <CodexAccounts state={state} patch={patch} errors={shown} />
          </>
        ) : null}
      </div>

      <div className="setup-card" data-provider="cursor">
        <Toggle
          name="cursor"
          checked={state.cursor.enabled}
          onChange={(value) => patch((prev) => ({ ...prev, cursor: { ...prev.cursor, enabled: value } }))}
          label="Cursor"
          description={providers.cursor?.found
            ? `Found at ${providers.cursor.path}`
            : 'Not found on PATH. You can still enable it and enter the path yourself.'}
        />
        {state.cursor.enabled ? (
          <>
            <div className="setup-grid">
              <Field label="cursor-agent binary" error={errorFor(shown, 'cursor.bin')}>
                <TextInput
                  value={state.cursor.bin}
                  onChange={(value) => patch((prev) => ({ ...prev, cursor: { ...prev.cursor, bin: value } }))}
                  mono
                  placeholder="cursor-agent"
                />
              </Field>
              <Field label="Cursor config folder" hint="Optional; used to find agent transcripts.">
                <PathInput
                  value={state.cursor.configHome}
                  onChange={(value) => patch((prev) => ({ ...prev, cursor: { ...prev.cursor, configHome: value } }))}
                  placeholder="/home/you/.cursor"
                  title="Choose the cursor config folder"
                />
              </Field>
            </div>
            <p className="setup-note-fine">
              Cursor transcripts do not record the folder a session ran in. Harbor recovers it when it
              can and says so honestly when it cannot, rather than guessing a project.
            </p>
          </>
        ) : null}
      </div>

      <GeminiCard state={state} patch={patch} providers={providers} errors={shown} />

      <div className="setup-summary" data-accounts={total}>
        <span className="setup-summary-count">{total.toLocaleString('en-US')}</span>
        <span className="setup-summary-text">
          {total === 0
            ? 'accounts configured. Harbor needs at least one to be useful.'
            : `account${total === 1 ? '' : 's'} configured. That is enough to finish.`}
        </span>
      </div>
      {errorFor(shown, 'accounts') ? <p className="setup-error">{errorFor(shown, 'accounts')}</p> : null}
    </div>
  );
}
