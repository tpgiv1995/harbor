import React, { useEffect, useMemo, useState } from 'react';
import slashTokens from '../../../src/renderer/stage/slash-tokens.cjs';
import './slash.css';

const {
  parseSlashTokens,
  activeSlashToken,
  slashAtCaret,
  slashMatchesFor,
  slashChrome,
  commandText,
  commandNames,
  readyCommand,
  classifySlashTokens,
} = slashTokens;

const SOURCE_LABEL = {
  'built-in': 'Built-in',
  user: 'User',
  project: 'Project',
  plugin: 'Plugin',
  skill: 'Skill',
  shared: 'Shared',
};

// `caret`: { text, at } as of the last keystroke, for a command typed in front of words
// already in the box (slash-tokens.cjs).
export function useSlashState(text, commands, caret = null) {
  const knownNames = useMemo(
    () => commandNames(commands),
    [commands],
  );
  const tokens = useMemo(() => parseSlashTokens(text), [text]);
  const atCaret = Boolean(caret && caret.text === text && text.slice(caret.at).trim());
  const active = useMemo(() => (atCaret ? slashAtCaret(text, caret.at) : activeSlashToken(text, tokens)), [text, tokens, atCaret, caret]);
  const classified = useMemo(() => classifySlashTokens(tokens, knownNames, text), [tokens, knownNames, text]);
  const chrome = useMemo(() => slashChrome(tokens, knownNames, text), [tokens, knownNames, text]);
  const matches = useMemo(() => slashMatchesFor(active, commands), [active, commands]);
  const open = Boolean(active && matches.length > 0 && !readyCommand(active, matches, text));
  return { active, atCaret, classified, chrome, matches, open, knownNames };
}

export function SlashPalette({
  open,
  matches,
  highlight,
  onHighlight,
  onPick,
  onDismiss,
}) {
  const [pos, setPos] = useState(null);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return undefined;
    }
    const update = () => {
      const field = document.querySelector('.composer-field .composer-input');
      const stack = document.querySelector('.composer-field');
      if (!field || !stack) return;
      const rect = field.getBoundingClientRect();
      setPos({
        left: rect.left,
        bottom: window.innerHeight - rect.top + 6,
        width: rect.width,
      });
    };
    update();
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [open, matches.length]);

  if (!open || !pos) return null;

  return (
    <div className="slash-palette" style={{ left: pos.left, bottom: pos.bottom, width: pos.width }} role="listbox">
      {matches.map((command, index) => (
        <button
          key={`${command.source}:${command.name}`}
          type="button"
          role="option"
          aria-selected={index === highlight}
          className={`slash-palette-row${index === highlight ? ' active' : ''}`}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => onHighlight(index)}
          onClick={() => onPick(command)}
        >
          <span className="slash-palette-name">{commandText(command)}</span>
          <span className="slash-palette-src">{SOURCE_LABEL[command.source] || command.source}</span>
          {command.description ? <span className="slash-palette-desc">{command.description}</span> : null}
        </button>
      ))}
      <button type="button" className="slash-palette-dismiss" onClick={onDismiss}>Dismiss</button>
    </div>
  );
}
