import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { IslandBody, useIsland } from './IslandBody.jsx';
import { IslandCard } from './IslandCards.jsx';
import { ProjectIcon } from '../stage/ProjectIcon.jsx';
import { timing } from '../stage/work.cjs';
import { spell } from '../stage/turn-run.cjs';
import tray from './needs-tray.cjs';
import { queue, awayLine, diskAlert, momentLine } from './island.cjs';
import { pulse } from '../pulse.js';
import './needs-tray.css';

function Answers({ row, choose, sent, stale }) {
  return <div className="needs-answers" role="group" aria-label={'Answer ' + row.title}>
    {row.options.map((option) => <button key={option.index} type="button"
      disabled={stale || sent != null} aria-pressed={sent === option.index}
      title={[option.label, option.detail].filter(Boolean).join(' · ')}
      onClick={() => choose(row, option)}>{option.label}</button>)}
  </div>;
}

function useConnection() {
  const [status, set] = useState(null);
  const [busy, retry] = useState(false);
  useEffect(() => {
    let pending = true;
    const api = window.harbor.daemon;
    api?.getBanner().then((value) => { if (pending) set(value); }).catch(() => {});
    const off = api?.onBanner((value) => { pending = false; set(value); });
    return () => { pending = false; off?.(); };
  }, []);
  return status && status !== 'ok' ? <div className="needs-updates" data-degraded="true">
    Service disconnected
    <button type="button" disabled={busy} onClick={async () => {
      retry(true);
      try { set(await window.harbor.daemon.retry()); } catch { /* stays available */ } finally { retry(false); }
    }}>{busy ? 'Reconnecting…' : 'Reconnect and restart Harbor'}</button>
  </div> : null;
}

export function NeedsTray(tools) {
  const { selectedId, ids, sessions, asks, onOpen, onAnswer, attention, openIds, said, panel, onSeen,
    transcripts, workingIds, workers, workerList, justClosed, movedFrom, sample, search } = tools;
  const [hold, freeze] = useState(null);
  const [inside, pin] = useState(null);
  const [away, setAway] = useState(0);

  const [mail] = useState(queue);
  const [tick, wake] = useState(0);
  const [notice, update] = useState({});
  const [delivery, setDelivery] = useState({});
  const pending = useRef(new Set());
  const nav = useIsland(ids.size, () => { pin(null); freeze(null); setAway(0); });
  const { open, close } = nav;
  useLayoutEffect(() => {
    if (open) freeze(null);
    if (nav.shape !== 'card' || nav.card !== 'Now') pin(null);
  }, [open, nav.card, nav.shape]);
  const space = sample?.space;
  useLayoutEffect(() => {
    if (!space) return;
    const key = 'harbor-low-space-' + space.drive;
    let last = null;
    try { last = JSON.parse(localStorage.getItem(key)); } catch { /* first reading */ }
    const result = diskAlert(last, space.freeGB);
    if (result.last === last) return;
    try { localStorage.setItem(key, JSON.stringify(result.last)); } catch { /* storage unavailable */ }
    mail.disk(result.warn ? space.drive + ' has ' + Math.floor(space.freeGB) + ' GB free' : null, Date.now());
    wake(i => i + 1);
  }, [space, mail]);
  const problem = useConnection();
  const now = Date.now();
  const rows = tray.trayRows({ ids, sessions, asks, now });
  const updates = tray.updatesFor({ sessions, attention, open: openIds, said, items: panel.items, seen: panel.seen, rows, now, windowsOnly: true });
  const finished = updates.all.filter((item) => attention.get(item.id) === 'finished');
  const finishedKey = JSON.stringify(finished.map((row) => row.id));
  const working = workingIds.map((id) => {
    const data = transcripts.get(id);
    const session = sessions.get(id);
    const run = timing(data?.blocks);
    const silent = data?.header?.working && run.due <= now;
    const minutes = silent && Math.floor((now - run.last) / 60000);
    const line = silent ? 'no sign for ' + minutes.toLocaleString() + (minutes === 1 ? ' minute' : ' minutes')
      : [run.label, run.title, run.line].filter(Boolean).join(' · ') || 'Working';
    return { id, title: session.title || session.project, project: session.project, line, silent,
      due: data?.header?.working && run.due, when: spell(now - Date.parse(data?.header?.turn?.startTs || run.since)) };
  });
  const outside = rows.filter((row) => row.id !== selectedId);
  const quiet = working.find((row) => row.silent && row.id !== selectedId);
  const valid = notice.action && (!notice.action.saved || notice.action.saved === justClosed || (notice.action.saved === movedFrom && movedFrom.length === openIds.size && movedFrom.every((tile) => openIds.has(tile.sessionId))));
  const question = outside[0];
  const pinned = hold?.selectedId === selectedId ? hold : null;
  const paused = Boolean(hold || open);
  const priority = Boolean(outside.length || quiet || problem);

  useLayoutEffect(() => {
    const next = mail.advance({ now: Date.now(), ids: JSON.parse(finishedKey), paused, question: priority });
    update(next);
  }, [finishedKey, paused, priority, tick, mail]);

  // A single deadline across all open windows. At rest there is no timer.
  const due = Math.min(notice.due ?? Infinity, ...working.map((row) => row.due && !row.silent ? row.due : Infinity));
  useEffect(() => {
    if (!Number.isFinite(due)) return undefined;
    const timer = setTimeout(() => wake((i) => i + 1), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, tick]);
  useEffect(() => {
    let left = 0;
    const blur = () => { left = Date.now(); };
    const focus = () => {
      if (left) setAway(Date.now() - left);
      left = 0;
      wake((i) => i + 1);
    };
    const receive = (e) => { mail.notice(e.detail, Date.now()); wake((i) => i + 1); };
    window.addEventListener('harbor-action', receive);
    window.addEventListener('blur', blur);
    window.addEventListener('focus', focus);
    return () => {
      window.removeEventListener('harbor-action', receive);
      window.removeEventListener('blur', blur);
      window.removeEventListener('focus', focus);
    };
  }, [mail]);

  useEffect(() => {
    const active = new Set([...asks.values()].map((ask) => ask.id));
    setDelivery((old) => Object.keys(old).some((id) => !active.has(id))
      ? Object.fromEntries(Object.entries(old).filter(([id]) => active.has(id))) : old);
    for (const id of pending.current) if (!active.has(id)) pending.current.delete(id);
  }, [asks]);
  const seen = (list) => {
    const same = list.filter((row) => updates.all.some((fresh) => fresh.id === row.id && fresh.at === row.at));
    onSeen(same.filter((row) => attention.get(row.id) === 'finished').map((row) => row.id));
    panel.mark(same.filter((row) => row.panel).map((row) => row.id));
  };
  const visit = (row) => {
    close();
    onOpen(row.id);
    if (row.panel) { seen([row]); panel.show('Artifacts', { sessionId: row.id }); }
  };
  const stale = (row) => asks.get(row.id)?.id !== row.ask.id;
  const choose = async (row, option) => {
    const id = row.ask.id;
    if (pending.current.has(id) || stale(row)) return;
    pending.current.add(id);
    setDelivery((old) => ({ ...old, [id]: { sent: option.index } }));
    let result;
    try { result = await onAnswer(id, tray.answerPayload(row.ask, option.index)); } catch { /* show retry */ }
    if (!result?.ok) {
      pending.current.delete(id);
      setDelivery((old) => ({ ...old, [id]: { error: 'Not sent. Try again.' } }));
    }
  };
  const answers = (row) => <Answers row={row} stale={stale(row)} choose={choose} sent={delivery[row.ask.id]?.sent} />;
  const active = sessions.get(selectedId);
  const waitingHere = active?.claudeLine && active.agentStatus === 'blocked';
  const current = { selectedId, question, waitingHere, rows: outside, green: finished.length > 0, quiet, problem, count: working.length, opened: openIds.size,
    head: notice.head, done: finished.find((r) => r.id === notice.head?.id) };
  const face = pinned || current;
  const act = valid && notice.action;
  const line = momentLine({ ...current, action: act, disk: notice.disk, question: question || rows[0] });
  const icon = (row) => <span className="needs-icon"><ProjectIcon label={row.project || 'home'} /></span>;
  const button = (row) => <button type="button" className="island-words" onClick={() => visit(row)}
    title={row.title + ' · ' + row.line}>
    <b>{row.title}</b><span>{row.line}</span>
  </button>;

  const groups = inside || { rows, working, finished, other: updates.all.filter((r) => !finished.includes(r)), workerList };
  const digest = awayLine(away, groups.rows.length, groups.finished.length);
  const section = (title, tone, list, clear) => list.length > 0 && <>
    <div className="needs-updates"><i className={'needs-dot ' + tone} />{title}<small>{list.length}</small>{clear && <button type="button" onClick={() => { seen(list); pin(null); }}>Clear</button>}</div>
    {list.map((row) => <div key={row.id} className="needs-row">
      <button className="needs-open" type="button" onClick={() => visit(row)}>
        <span className="needs-row-head">{icon(row)}<span className="needs-title" title={row.title}>{row.title}</span><span>{row.when}</span></span>
        <span className="needs-line" title={row.line}>{row.line}</span>
      </button>
      {row.options && answers(row)}
      {delivery[row.ask?.id]?.error && <span className="needs-problem" role="alert">{delivery[row.ask.id].error}</span>}
    </div>)}
  </>;
  // At rest one line says the thing that matters most: what was just done, a lost service, who waits for an
  // answer, a window gone quiet, a low disk, a finish, or the count. Its answers and lists are in the Now card,
  // so nothing hangs over a window until somebody asks for it.
  const count = face.count ? face.count + ' working' : face.opened ? face.opened + ' open' : workers.length ? workers.length + (workers.length === 1 ? ' worker' : ' workers') : 'Ready';
  const waits = face.rows.length;
  const told = act ? <>
      <span className="island-action" title={act.text}>{act.text}</span>
      <button className="island-link" type="button" onClick={() => {
        mail.notice(null, Date.now()); wake((i) => i + 1); freeze(null);
        if (act.run) act.run(); else {
          visit(act);
          if (act.waiting) window.dispatchEvent(new CustomEvent('harbor-show-waiting', { detail: act.id }));
          else window.dispatchEvent(new Event('harbor-focus-composer'));
        }
      }}>{act.label}</button>
    </> : face.problem ? <button type="button" className="island-rest" onClick={() => nav.choose('Computer')}>
      <i className="needs-dot lost" /><b>Service disconnected</b><span className="island-link">Open</span>
    </button>
    : waits ? <button type="button" className="island-rest" title={'Answer here: ' + face.rows.map((row) => row.title).join(' · ')} onClick={() => nav.choose('Now')}>
      <i className="needs-dot" /><b>{waits + (waits === 1 ? ' needs you' : ' need you')}</b>
      <span>{waits === 1 ? face.rows[0].title + ' · ' + face.rows[0].line : face.rows.map((row) => row.title).join(' · ')}</span>
    </button>
    : face.waitingHere ? <button type="button" className="island-rest" onClick={() => nav.choose('Now')}>
      <i className="needs-dot" /><b>Waiting on you</b>
    </button>
    : face.quiet ? button(face.quiet)
    : notice.disk ? <>
      <span className="island-action" title={notice.disk}>{notice.disk}</span>
      <button className="island-link" type="button" onClick={() => {
        mail.disk(null, Date.now()); wake(i => i + 1); nav.choose('Computer');
      }}>Computer</button>
    </> : face.done ? face.head.more ? <button type="button" onClick={() => nav.choose('Now')}>{face.head.count} more finished</button>
      : <>{icon(face.done)}{button(face.done)}</>
    : <button type="button" className="island-rest" title="What is going on now" onClick={() => nav.choose('Now')}>
      {face.green ? <i className="needs-dot update" aria-label="Unseen finish" /> : face.count > 0 && <i ref={pulse} className="needs-dot working" />}
      <b>{count}</b>
    </button>;
  return <IslandBody nav={nav} {...{ line, count, told, search }}
    pin={over => pin(over && nav.card === 'Now' ? groups : null)} freeze={over => freeze(over ? current : null)}>
    <IslandCard card={nav.card} {...{ tools, close, problem }}>
      {digest && <div className="needs-updates">{digest}</div>}
      {problem}
      {section('Needs you', '', groups.rows)}
      {section('Finished', 'update', groups.finished, true)}
      {section('Working', 'working', groups.working)}
      {section('Artifacts', 'quiet', groups.other, true)}
      {groups.workerList(close)}
      {!groups.rows.length && !problem && !groups.working.length && !updates.all.length && !workers.length && <div className="needs-updates">All caught up</div>}
    </IslandCard>
  </IslandBody>;
}
