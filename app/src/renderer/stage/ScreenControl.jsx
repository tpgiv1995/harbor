import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { dictate } from './screen-voice.js';
import './screen.css';

const names = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini', cursor: 'Cursor' };
export function Display({ size = 15 }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor"
    strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M9 17H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v7M6 21h5m-1 0v-4" />
    <path d="m13 11 9 5-4 1.5L16 22z" />
  </svg>;
}
function Microphone() {
  return <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"
    fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <rect x="8.5" y="2" width="7" height="13" rx="3.5" />
    <path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3M9 22h6" />
  </svg>;
}
function ScreenSheet({ api, sessionId, agent, request, choice, close, spoken, working }) {
  const dialog = useRef(null);
  const [list, receive] = useState(null);
  const [picked, select] = useState('');
  const [task, write] = useState(request?.task || '');
  const [mode, change] = useState(request?.mode || (spoken ? 'watch' : 'background'));
  const [note, warn] = useState('');
  const [audio, showAudio] = useState('');
  const [seconds, countdown] = useState(null);
  const sound = useRef(null);
  const finish = useRef(null);
  const auto = useRef(false);
  const [saving, save] = useState(false);
  const alive = useRef(true);
  const recording = useRef(null);
  const pending = useRef(null);
  const currentChoice = useRef(null);
  const start = async (words, voice, data = list, id = picked) => {
    if (pending.current || !alive.current || !id || working) return;
    let accepted = false;
    pending.current = true;
    save(true);
    warn('');
    try {
      const result = await api.screen({ action: 'start', sessionId, mode, choice: data.id, window: id,
        task: words, spoken: voice, request: request?.id });
      if (!alive.current) return;
      if (result?.ok) { accepted = true; close(); return; }
      warn(result?.reason || 'Couldn’t start. Choose the window again.');
    } catch { warn('Check this chat before trying again.'); }
    finally {
      if (alive.current && !accepted) {
        // Consume the failed choice. Keep the draft, but require the person
        // to check a fresh window list and press Start themselves.
        pause();
        const next = await api.screen({ action: 'choose', sessionId }).catch(() => null);
        if (alive.current) {
          currentChoice.current = next?.id;
          receive(next?.ok ? next : { windows: [] });
          select('');
          save(false);
          showAudio('');
        }
      }
      pending.current = null;
    }
  };
  function pause() {
    auto.current = false;
    countdown(null);
  }
  useEffect(() => {
    if (audio === 'Listening…') finish.current?.focus({ preventScroll: true });
  }, [audio]);
  useEffect(() => {
    if (working) { if (auto.current) pause(); return; }
    if (!auto.current || !seconds) return;
    const tick = setTimeout(() => {
      if (!auto.current || document.hidden || !alive.current) return;
      if (seconds > 1) countdown(seconds - 1);
      else {
        pause();
        start(task, true);
      }
    }, 1000);
    return () => clearTimeout(tick);
  }, [seconds, working]);
  function dismiss() {
    pause();
    if (pending.current) api.screen({ action: 'stop' });
    close();
  }
  useEffect(() => {
    const node = dialog.current;
    node.showModal();
    alive.current = true;
    const controller = new AbortController();
    const inactive = () => !alive.current || controller.signal.aborted;
    const away = () => {
      if (spoken && !pending.current && !inactive()) close();
    };
    const keys = event => {
      if (spoken && event.key === 'F9' && !event.repeat && event.isTrusted) {
        event.preventDefault();
        event.stopImmediatePropagation();
        recording.current?.finish();
      }
    };
    window.addEventListener('blur', away);
    window.addEventListener('keydown', keys, true);
    choice.then(result => {
      if (inactive()) return;
      if (!result?.ok) { warn(result?.reason || 'Couldn’t reach Harbor.'); return; }
      if (!result.windows?.length) { warn('Open a desktop app and try again. Minimized and protected windows stay off this list.'); return; }
      const matches = result.windows.filter(w => request?.app && [w.title, w.app].some(s =>
        s.toLowerCase() === request.app.toLowerCase()));
      currentChoice.current = result.id;
      const previous = result.windows.find(w => w.preferred);
      const first = request ? (matches.length === 1 ? matches[0] : null) : previous || (!spoken && result.windows[0]);
      receive(result);
      select(first?.id || '');
      if (spoken) {
        recording.current = dictate({
          signal: controller.signal,
          update: showAudio,
          volume: level => {
            if (sound.current) sound.current.style.transform = 'scaleX(' + level + ')';
          },
          fail: reason => { showAudio(''); warn(reason); },
          submit: (words, timedOut) => {
            if (inactive()) return;
            write(words);
            showAudio('');
            if (timedOut) warn('Recording ended at 45 seconds. Check your words before starting.');
            else if (first?.preferred && !first.remote) {
              auto.current = true;
              countdown(5);
            }
          },
        });
      }
    }).catch(() => { if (!inactive()) warn('Couldn’t list open windows.'); });
    return () => {
      alive.current = false;
      controller.abort();
      window.removeEventListener('blur', away);
      window.removeEventListener('keydown', keys, true);
      if (!pending.current) choice.then(result => {
        const latest = currentChoice.current || result?.id;
        if (latest) api.screen({ action: 'cancel', choice: latest, sessionId });
      }).catch(() => {});
      node.close();
    };
  }, []);
  const watching = mode === 'watch';
  const current = list?.windows.find(w => w.id === picked);
  const blocked = current?.remote && !watching;
  const action = request ? (watching ? 'Allow and watch' : 'Allow in background') :
    watching ? 'Start watching' : 'Start in background';
  const listening = audio === 'Listening…';
  return createPortal(<dialog ref={dialog} className="screen-sheet" aria-labelledby="screen-title"
    onCancel={dismiss} onPointerDown={pause} onKeyDown={e => { pause(); e.stopPropagation(); }} onClick={e => { if (e.target === dialog.current) dismiss(); }}>
    <div className="screen-inner">
      <header>
        <Display size={24} />
        <h2 id="screen-title">{request ? agent + ' requests screen access' : 'Use a window with ' + agent}</h2>
        <button type="button" className="screen-close" aria-label="Close" onClick={dismiss}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 3 10 10M13 3 3 13" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" /></svg>
        </button>
      </header>
      {list ? <>
        <label>Window
          <select value={picked} title={current?.title} onChange={e => select(e.target.value)} disabled={saving || !!audio}>
            {!picked && <option value="" disabled>Choose a window</option>}
            {list.windows.map(w => <option value={w.id} key={w.id}>{w.app} · {w.title}</option>)}
          </select>
        </label>
        {current && current.title.length + current.app.length > 37 && <p className="screen-full">{current.app} · {current.title}</p>}
        {request ? <div className="screen-job"><strong>Requested task in {request.app}</strong><p>{request.task}</p></div> :
          audio ? <div className="screen-voice" role="status">
            <div className="screen-level"><Microphone /><strong>{audio}</strong>
              {listening && <span><i ref={sound} /></span>}
            </div>
            <p>{listening && 'Say one task. Review it when you finish. '}Press Esc to cancel.</p>
          </div> : <label>What should {agent} do?
            <textarea rows={3} placeholder="Describe one task in this window" value={task} onChange={e => write(e.target.value)} disabled={saving} />
          </label>}
        {seconds && <div className="screen-count" role="status">
          <span>Watching starts in {seconds === 1 ? '1 second' : seconds + ' seconds'}. Esc cancels.</span>
          <button onClick={pause}>Pause</button>
        </div>}
        <div className="screen-mode">
          {!request?.mode && !audio && <div role="group" aria-label="How to work">
            <button disabled={saving} aria-pressed={!watching} onClick={() => change('background')}>In background</button>
            <button disabled={saving} aria-pressed={watching} onClick={() => change('watch')}>Watch</button>
          </div>}
          <p>{watching ? 'The app comes forward. Click, move the mouse, type, or press Esc to stop.' :
            'Keep using your mouse in the front window. Typing or pressing Esc stops the task.'}</p>
          <p>For this task only, up to five minutes.</p>
          {working && !saving && <p className="screen-remote" role="status">Wait for {agent} to finish this turn.</p>}
          {spoken && !picked && !audio && !saving && <p className="screen-remote">Choose a window to start.</p>}
          {current?.remote && <p className="screen-remote">{blocked ? 'Remote apps need Watch.' : 'Remote apps support clicks on labeled navigation only.'}</p>}
        </div>
      </> : !note && <p role="status">Finding open windows…</p>}
      {note && <p className="screen-error" role="alert">{note}</p>}
      <footer>
        <button type="button" onClick={dismiss}>{saving ? 'Stop' : note && !list ? 'Close' : 'Cancel'}</button>
        {audio ? <button className="screen-go" ref={finish} disabled={!listening} onClick={() => recording.current?.finish()}>
          {listening ? 'Finish speaking' : audio === 'Transcribing…' ? 'Processing audio…' : 'Starting…'}
        </button> :
          list && <button className="screen-go" type="button" data-screen-press="start"
            disabled={saving || working || !task.trim() || !picked || blocked} onClick={() => start(task, false)}>
            {saving ? 'Starting…' : action}
          </button>}
      </footer>
    </div>
  </dialog>, document.body);
}

export function useScreenStatus(sessionId, paneId) {
  const [current, setState] = useState(null);
  const api = window.harbor?.session;
  useEffect(() => {
    if (!api?.screen || !sessionId) return;
    let sequence = 0;
    const get = async () => {
      const n = ++sequence;
      const next = await api.screen({ action: 'get', sessionId }).catch(() => null);
      if (n === sequence) setState({ sessionId, paneId, ...next });
    };
    const detach = api.onScreenChange(get);
    get();
    return () => { sequence++; detach(); };
  }, [sessionId, paneId, api]);
  return current?.sessionId === sessionId && current?.paneId === paneId ? current : null;
}

// Use screen stands in the message box's + menu (Pat, 2027-01-01), which opens this by the `harbor-screen` event.
// `onReady` tells the menu whether this session can. What runs, and its Stop, stay in the strip above the box.
export function ScreenControl({ session, compact, slot, micBusy, working, onReady }) {
  const [sheet, open] = useState(null);
  const sessionId = session?.id;
  const api = window.harbor?.session;
  const agent = names[session?.provider] || 'Claude';
  const state = useScreenStatus(sessionId, session?.paneId);
  const running = state?.running, request = state?.pending, ended = state?.ended;
  const enabled = state?.configured && state.eligible && !compact;
  const ready = Boolean(enabled && !running);
  useEffect(() => {
    onReady(ready);
    return () => onReady(false);
  }, [ready, onReady]);
  const stop = () => api.screen({ sessionId, action: 'stop' });
  const show = spoken => {
    if (sheet || running || !enabled) return;
    if (ended) api.screen({ sessionId, action: 'dismiss', id: ended.id });
    const talk = !!(spoken && !request && !micBusy);
    const choice = api?.screen?.({ sessionId, action: 'choose', spoken: talk }) ||
      Promise.resolve({ ok: false, reason: 'Screen control needs the desktop app on Windows.' });
    open({ choice, spoken: talk, request });
  };
  useEffect(() => {
    const key = event => {
      if (event.defaultPrevented || !event.isTrusted || event.repeat || event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) return;
      if (event.key === 'Escape' && running) { event.preventDefault(); stop(); return; }
      if (event.key !== 'F9' || !enabled || sheet || micBusy || running ||
          document.hidden || document.querySelector('dialog[open], [aria-modal="true"], .jp-wrap')) return;
      event.preventDefault();
      show(true);
    };
    const jump = e => { if (!e.detail || e.detail === sessionId) show(false); };
    window.addEventListener('keydown', key, true);
    window.addEventListener('harbor-screen', jump);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('harbor-screen', jump);
    };
  });
  const owner = running && (names[running.provider] || 'An agent');
  const banner = running || request || ended;
  return <>
    {slot.current && banner && createPortal(<div className="screen-banner" role="status">
      <Display size={17} />
      {running ? <>
        <span title={running.app + ' · ' + running.title}>{owner} {running.starting ? 'is opening' : 'is using'} {running.app} · {running.title}</span>
        {running.mode === 'background' && <small>Background · Type to stop</small>}
        <button className="screen-stop" type="button" onClick={stop}>Stop <kbd>Esc</kbd></button>
      </> : request ? <>
        <span title={request.task}>{agent} wants to use {request.app} · {request.task}</span>
        <button type="button" onClick={() => api.screen({ action: 'decline', sessionId, request: request.id })}>Decline</button>
        <button type="button" className="screen-review" onClick={() => show(false)}>Review</button>
      </> : <>
        <span>{ended.reason}</span>
        <button type="button" onClick={() => api.screen({ action: 'dismiss', sessionId, id: ended.id })}>Dismiss</button>
      </>}
    </div>, slot.current)}
    {sheet && <ScreenSheet {...sheet} working={working} sessionId={sessionId} agent={agent} api={api}
      close={() => { open(null); requestAnimationFrame(() => window.dispatchEvent(new Event('harbor-focus-composer'))); }} />}
  </>;
}
