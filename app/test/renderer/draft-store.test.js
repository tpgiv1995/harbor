'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  DRAFT_STORE_KEY,
  MAX_DRAFT_ENTRIES,
  emptyDraft,
  loadDraftStore,
  serializeDraft,
  deserializeDraft,
  mergeDraftEntry,
  renamedDraftStore,
  resolveDraftAlias,
  persistDraftStore,
} = require('../../src/renderer/draft-store.cjs');

describe('draft-store', () => {
  beforeEach(() => {
    global.localStorage = {
      data: {},
      getItem(key) { return this.data[key] ?? null; },
      setItem(key, value) { this.data[key] = String(value); },
    };
  });

  it('round-trips text and attachment paths', () => {
    const serialized = serializeDraft({
      text: 'hello',
      attachments: [{ path: '/tmp/a.png', thumbDataUri: 'data:image/png;base64,abc' }],
    });
    const restored = deserializeDraft(serialized);
    assert.equal(restored.text, 'hello');
    assert.deepEqual(restored.attachments, [{ kind: 'image', path: '/tmp/a.png', thumbDataUri: null }]);
  });

  it('preserves in-memory thumbnail data while persisted entries remain path-only', () => {
    const attachment = { kind: 'image', path: '/tmp/paste.png', thumbDataUri: 'data:image/png;base64,preview' };
    const entry = mergeDraftEntry(undefined, { attachments: [attachment] });

    assert.deepEqual(deserializeDraft(entry).attachments, [attachment]);
    const persisted = persistDraftStore({ session: entry });
    assert.deepEqual(persisted.session.paths, ['/tmp/paste.png']);
    assert.equal('attachments' in persisted.session, false);
  });

  it('round-trips path-only file attachments with their kind and derived basename', () => {
    const serialized = serializeDraft({
      text: 'review',
      attachments: [
        { kind: 'file', path: '/tmp/report.pdf', basename: 'report.pdf' },
        { kind: 'file', path: 'C:\\work\\notes.md', basename: 'notes.md' },
      ],
    });
    assert.deepEqual(serialized.filePaths, ['/tmp/report.pdf', 'C:\\work\\notes.md']);
    assert.deepEqual(deserializeDraft(serialized).attachments, [
      { kind: 'file', path: '/tmp/report.pdf', basename: 'report.pdf' },
      { kind: 'file', path: 'C:\\work\\notes.md', basename: 'notes.md' },
    ]);

    persistDraftStore({ session: serialized });
    const restored = deserializeDraft(loadDraftStore().session);
    assert.deepEqual(restored.attachments, [
      { kind: 'file', path: '/tmp/report.pdf', basename: 'report.pdf' },
      { kind: 'file', path: 'C:\\work\\notes.md', basename: 'notes.md' },
    ]);
  });

  it('loads the old shape without file attachments unchanged', () => {
    const old = { text: 'old draft', paths: ['/tmp/old.png'], at: 10 };
    global.localStorage.setItem(DRAFT_STORE_KEY, JSON.stringify({ session: old }));
    assert.deepEqual(loadDraftStore().session, old);
    assert.deepEqual(deserializeDraft(loadDraftStore().session), {
      text: 'old draft',
      attachments: [{ kind: 'image', path: '/tmp/old.png', thumbDataUri: null }],
    });
  });

  it('drops unknown attachment entries instead of crashing the composer', () => {
    assert.deepEqual(deserializeDraft({
      text: 'safe',
      attachments: [null, 42, {}, { kind: 'file' }, { kind: 'wat', path: '/tmp/legacy.png' }],
    }), {
      text: 'safe',
      attachments: [{ kind: 'image', path: '/tmp/legacy.png', thumbDataUri: null }],
    });
  });

  it('drops empty drafts on persist', () => {
    const stored = persistDraftStore({
      a: serializeDraft({ text: 'keep me', attachments: [] }),
      b: serializeDraft({ text: '', attachments: [] }),
    });
    assert.ok(stored.a);
    assert.equal(stored.b, undefined);
    const loaded = loadDraftStore();
    assert.equal(loaded.b, undefined);
  });

  it('caps entries by most recent timestamp', () => {
    const store = {};
    for (let i = 0; i < MAX_DRAFT_ENTRIES + 5; i += 1) {
      store[`session-${i}`] = serializeDraft({ text: `draft-${i}`, attachments: [] });
      store[`session-${i}`].at = i;
    }
    const capped = persistDraftStore(store);
    assert.equal(Object.keys(capped).length, MAX_DRAFT_ENTRIES);
    assert.equal(capped['session-54'].text, 'draft-54');
    assert.equal(capped['session-0'], undefined);
    assert.equal(global.localStorage.getItem(DRAFT_STORE_KEY).includes('session-54'), true);
  });

  it('emptyDraft is blank', () => {
    assert.deepEqual(emptyDraft(), { text: '', attachments: [] });
  });

  // Live-caught 2026-07-27: Pat typed into a brand-new session, and a few
  // seconds later the composer went blank on its own. A new session opens as a
  // provisional `pane:<id>` window and its id upgrades to the real session id
  // the instant the transcript materializes; the draft stayed keyed to the dead
  // id, so the composer read the new one, found nothing, and rebuilt itself
  // empty. The typed message is the thing being protected here.
  describe('renamedDraftStore', () => {
    it('carries a draft from the provisional pane id to the real session id', () => {
      const store = { 'pane:%1': serializeDraft({ text: 'half-written message', attachments: [] }) };
      const next = renamedDraftStore(store, 'pane:%1', 'abc-123');
      assert.equal(next['abc-123'].text, 'half-written message');
      assert.equal(next['pane:%1'], undefined, 'the dead key does not linger');
    });

    it('keeps attachment paths with the text', () => {
      const store = { 'pane:%1': serializeDraft({ text: 'see this', attachments: [{ path: '/tmp/a.png' }] }) };
      const next = renamedDraftStore(store, 'pane:%1', 'abc-123');
      assert.deepEqual(next['abc-123'].paths, ['/tmp/a.png']);
    });

    it('keeps a draft already under the destination, behind the one being written', () => {
      // Trading one lost message for another is not a fix.
      const store = {
        'pane:%1': serializeDraft({ text: 'Review it. Send me the list.', attachments: [{ path: 'a.png' }] }),
        'abc-123': serializeDraft({ text: 'saved before', attachments: [{ path: 'a.png' }, { path: 'b.png' }] }),
      };
      const next = renamedDraftStore(store, 'pane:%1', 'abc-123');
      assert.equal(next['abc-123'].text, 'Review it. Send me the list.\n\nsaved before');
      assert.deepEqual(next['abc-123'].paths, ['a.png', 'b.png']);
      assert.equal(next['pane:%1'], undefined);
      const { watchSent } = require('../../src/renderer/draft-store.cjs');
      assert.equal(watchSent('pane:%1', 'Review it.').left(next['abc-123'].text), 'Send me the list.\n\nsaved before', 'the sent words still leave it');
      const twice = renamedDraftStore({ a: store['pane:%1'], b: serializeDraft({ text: 'Review it. Send me the list.', attachments: [] }) }, 'a', 'b');
      assert.equal(twice.b.text, 'Review it. Send me the list.');
    });

    it('is a no-op when there is nothing to move', () => {
      const store = { other: serializeDraft({ text: 'untouched', attachments: [] }) };
      assert.equal(renamedDraftStore(store, 'pane:%1', 'abc-123'), store);
      assert.equal(renamedDraftStore(store, 'abc', 'abc'), store, 'same id is not a move');
    });

    it('tolerates missing arguments instead of throwing mid-launch', () => {
      assert.deepEqual(renamedDraftStore(undefined, 'a', 'b'), {});
      assert.deepEqual(renamedDraftStore({}, null, 'b'), {});
      assert.deepEqual(renamedDraftStore({}, 'a', null), {});
    });

    // SUBSTRATE-3: minting removed the claude launch upgrade, but provider-session-link
    // still upgrades live:<paneId> windows when codex/cursor evidence arrives. The
    // draft must move on that replacesKey too, not only pane:<paneId>.
    it('carries a draft from a live pane key to the linked session id', () => {
      const store = { 'live:w4:p1': serializeDraft({ text: 'typed before the link', attachments: [] }) };
      const next = renamedDraftStore(store, 'live:w4:p1', 'codex-real-id');
      assert.equal(next['codex-real-id'].text, 'typed before the link');
      assert.equal(next['live:w4:p1'], undefined);
    });
  });

  // Live-caught 2026-09-16: Pat sends a message successfully, then finds the
  // same text still in the composer minutes later. A brand-new session's FIRST
  // send races its provisional->real id upgrade: the send's clear was captured
  // against the provisional `pane:<id>`, but by the time onSend resolved the
  // draft had been renamed to the real id, so clearing the dead provisional id
  // was a no-op and the just-sent text survived. The dictation path already
  // resolved through the alias map before writing; the clear path did not. This
  // helper is the shared resolution both paths now use.
  describe('resolveDraftAlias', () => {
    it('follows a provisional -> real id upgrade so the clear lands on the renamed draft', () => {
      const alias = new Map([['pane:%1', 'abc-123']]);
      assert.equal(resolveDraftAlias(alias, 'pane:%1'), 'abc-123');
    });

    it('follows a multi-hop chain to the final id', () => {
      const alias = new Map([['pane:%1', 'live:w1:p1'], ['live:w1:p1', 'real-id']]);
      assert.equal(resolveDraftAlias(alias, 'pane:%1'), 'real-id');
    });

    it('returns the id unchanged when it has no alias', () => {
      assert.equal(resolveDraftAlias(new Map(), 'real-id'), 'real-id');
      assert.equal(resolveDraftAlias(new Map([['other', 'x']]), 'real-id'), 'real-id');
    });

    it('tolerates a missing map or id instead of throwing on a send', () => {
      assert.equal(resolveDraftAlias(null, 'real-id'), 'real-id');
      assert.equal(resolveDraftAlias(new Map(), null), null);
      assert.equal(resolveDraftAlias(undefined, undefined), null);
    });

    it('cannot loop forever on a cyclic alias map', () => {
      const alias = new Map([['a', 'b'], ['b', 'a']]);
      // The exact landing id does not matter; not hanging is what is asserted.
      const resolved = resolveDraftAlias(alias, 'a');
      assert.ok(resolved === 'a' || resolved === 'b');
    });

    it('clears the RENAMED draft when the original id is resolved through the alias', () => {
      // The whole bug in data terms: type under the provisional id, the session
      // upgrades and the draft moves, then a send clears via the resolved id.
      let store = { 'pane:%1': serializeDraft({ text: 'get up to speed on crystal', attachments: [] }) };
      const alias = new Map();
      // The upgrade lands (renameDraft + alias record), exactly as index.jsx does.
      store = renamedDraftStore(store, 'pane:%1', 'abc-123');
      alias.set('pane:%1', 'abc-123');
      assert.equal(store['abc-123'].text, 'get up to speed on crystal');
      // The send captured the provisional id; resolving it reaches the moved draft.
      const target = resolveDraftAlias(alias, 'pane:%1');
      assert.equal(target, 'abc-123');
      delete store[target];
      // Clearing the un-resolved provisional id would have been a no-op, leaving
      // the text behind; resolving first empties it.
      assert.equal(store['abc-123'], undefined);
    });
  });
});

it('a finished send takes its own words out of the box, and what was typed meanwhile stays', () => {
  const { textAfterSend } = require('../../src/renderer/draft-store.cjs');
  assert.equal(textAfterSend('go on', 'go on'), '');
  assert.equal(textAfterSend('go onReply with apple', 'go on'), 'Reply with apple');
  assert.equal(textAfterSend('go on\n\nand then this', 'go on'), 'and then this');
  assert.equal(textAfterSend('something else', 'go on'), 'something else');
  assert.equal(textAfterSend('typed', ''), 'typed');
  assert.equal(textAfterSend(undefined, 'go on'), '');
});

it('a text that took the place of the sent words is a new message, whatever it begins with', () => {
  const { watchSent } = require('../../src/renderer/draft-store.cjs');
  const typed = watchSent('a', 'Never');
  typed.see('N');
  assert.equal(typed.left('Never deploy'), 'Never deploy');
  const behind = watchSent('a', 'Never');
  behind.see('Never d');
  assert.equal(behind.left('Never deploy'), 'deploy');
  const same = watchSent('a', 'Never');
  same.see('');
  assert.equal(same.left('Never'), 'Never', 'the same word written again is a new message too');
});
