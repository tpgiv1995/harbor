import React from 'react';
import { applyFormat } from './format-markdown.cjs';
import { getSelectionOffsets, setSelectionOffsets } from './plain-text.cjs';

const BUTTONS = [
  { key: 'bold', label: 'B', title: 'Bold' },
  { key: 'italic', label: 'I', title: 'Italic' },
  { key: 'strike', label: 'S', title: 'Strikethrough' },
  { key: 'heading', label: 'H', title: 'Heading' },
  { key: 'bullets', label: '•', title: 'Bulleted list' },
  { key: 'numbers', label: '1.', title: 'Numbered list' },
  { key: 'quote', label: <svg className="mark" width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M2 9.2C2 5.8 3.8 3.9 6.6 3.4v1.8C5.2 5.6 4.5 6.4 4.4 7.6h2.4v5H2zM9.2 9.2c0-3.4 1.8-5.3 4.6-5.8v1.8c-1.4.4-2.1 1.2-2.2 2.4H14v5H9.2z" /></svg>, title: 'Quote' },
  { key: 'code', label: '<>', title: 'Inline code' },
  { key: 'codeblock', label: '{ }', title: 'Code block' },
];

// editorRef is the composer's plain-text editable box (plain-text.cjs), so the
// selection is read and set as character offsets, the way a textarea's was.
export function FormatToolbar({ editorRef, text, onChange, disabled }) {
  const run = (action) => {
    const el = editorRef.current;
    if (!el || disabled) return;
    const selection = getSelectionOffsets(el);
    const start = selection?.start ?? text.length;
    const end = selection?.end ?? text.length;
    const next = applyFormat(text, start, end, action);
    onChange(next.text);
    requestAnimationFrame(() => {
      el.focus();
      setSelectionOffsets(el, next.selectionStart, next.selectionEnd);
    });
  };

  return (
    <div className="composer-format-bar" role="toolbar" aria-label="Text formatting">
      {BUTTONS.map((item) => (
        <button
          key={item.key}
          type="button"
          className="composer-format-btn"
          title={item.title}
          aria-label={item.title}
          disabled={disabled}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => run(item.key)}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}
