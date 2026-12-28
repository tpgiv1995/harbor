import React, { memo, useCallback, useState } from 'react';
import turnCards from './turn-cards.cjs';
import './turn-cards.css';

const { editTotals, fileBadge, filesLabel } = turnCards;
const EDITS_SHOWN = 3;

function Counts({ added, removed }) {
  return (
    <span className="conv-edit-counts">
      <span className="conv-edit-add">+{added}</span>
      {removed !== null ? <span className="conv-edit-del">−{removed}</span> : null}
    </span>
  );
}

// "Edited N files": what a finished turn changed, one row per file (summed
// across every edit to it), the first three shown. A row with diff previews
// opens them inline; one without stays a plain row. `files` is the parser's
// array, the same object until that turn's totals change, so this memo holds
// while the conversation grows.
export const EditsCard = memo(function EditsCard({ files, anchor, since, onReview }) {
  const [showAll, setShowAll] = useState(false);
  const [open, setOpen] = useState(() => new Set());
  const toggle = useCallback((filePath) => {
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(filePath)) next.add(filePath);
      return next;
    });
  }, []);
  const shown = showAll ? files : files.slice(0, EDITS_SHOWN);
  const totals = editTotals(files);
  return (
    <div className="conv-edits" data-anchor={anchor}>
      <div className="conv-edits-head">
        <span>{filesLabel(files.length)}</span>
        {onReview && <button type="button" className="sp-review" onMouseDown={(event) => event.preventDefault()} onClick={(event) => { event.stopPropagation(); onReview(since); }}>Review</button>}
        {files.length > 1 ? <Counts {...totals} /> : null}
      </div>
      {shown.map((row) => {
        const expandable = row.diffs.length > 0;
        const isOpen = expandable && open.has(row.path);
        const badge = fileBadge(row.path);
        const label = (
          <>
            <span className="conv-edit-badge" aria-hidden="true">{badge || '·'}</span>
            <span className="conv-edit-name">{row.name}</span>
            <Counts added={row.added} removed={row.removed} />
          </>
        );
        return (
          <div key={row.path} className="conv-edit">
            {expandable ? (
              <button type="button" className="conv-edit-row" title={row.path} aria-expanded={isOpen} onClick={() => toggle(row.path)}>{label}</button>
            ) : <div className="conv-edit-row static" title={row.path}>{label}</div>}
            {isOpen ? (
              <div className="conv-act-code conv-edit-diff">
                {row.diffs.map((hunk) => (
                  <div className="conv-edit-hunk" key={hunk.key}>
                    {hunk.lines.map((line, i) => (
                      <div key={i} className={`diff-${line.t}`} title={line.s}>{line.s}</div>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
      {files.length > EDITS_SHOWN ? (
        <button type="button" className="conv-edits-more" aria-expanded={showAll} onClick={() => setShowAll((value) => !value)}>
          {showAll ? 'Show fewer' : `Show ${files.length - EDITS_SHOWN} more`}
        </button>
      ) : null}
    </div>
  );
});
