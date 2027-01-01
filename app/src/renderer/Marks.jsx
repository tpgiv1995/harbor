import React from 'react';

// Marks that used to be typed characters. Where a character such as a times sign or a half-filled square
// sits is the font's choice, and it is never the middle of a button. These are drawn around the middle of their own box.
const mark = (size, children, more) => <svg width={size} height={size} viewBox="0 0 12 12" fill="none" stroke="currentColor"
  strokeWidth="1.3" strokeLinecap="round" aria-hidden="true" className="mark" {...more}>{children}</svg>;

export const CloseMark = ({ size = 12 }) => mark(size, <path d="M2 2l8 8M10 2l-8 8" />);

export const PlusMark = ({ size = 10 }) => mark(size, <path d="M6 1.5v9M1.5 6h9" />);
// A choice that is taken, where only one can be.
export const DotMark = ({ size = 10 }) => mark(size, <circle cx="6" cy="6" r="2.6" fill="currentColor" stroke="none" />);
export const CheckMark = ({ size = 10 }) => mark(size, <path d="M1.8 6.2 4.7 9.2l5.5-6.4" strokeWidth="1.7" />);
export const StarMark = ({ size = 11 }) => mark(size, <path d="m6 1 1.6 3.4 3.6.5-2.6 2.6.6 3.7L6 9.4l-3.2 1.8.6-3.7L.8 4.9l3.6-.5z" fill="currentColor" stroke="none" />);
// A plan its maker verified for security work (main/providers/plan-models.js), beside the plan's name.
export const AccessMark = ({ plan }) => (plan?.access ? <span className="plan-access" role="img" aria-label={plan.access} title={plan.access}>
  {mark(11, <path d="M6 1 10.2 2.6V6c0 2.4-1.7 4.1-4.2 5-2.5-.9-4.2-2.6-4.2-5V2.6z" strokeLinejoin="round" />)}</span> : null);
// Points down; `right` for a group that is closed.
export const Caret = ({ right, size = 8 }) => mark(size, <path d={right ? 'M3.5 1.5 9 6l-5.5 4.5z' : 'M1.5 3.5 6 9l4.5-5.5z'} fill="currentColor" stroke="none" />);

// The buttons in a window's header: one square, one weight, so no two of them look like different programs.
const HEADER = {
  plus: 'M10 4v12M4 10h12',
  copy: 'M7 7h9v9H7zM13 7V4H4v9h3',
  terminal: 'M3 4h14v12H3zM6 8l2.5 2L6 12M10.5 12.5H14',
  panel: 'M3 4h14v12H3zM12.5 4v12',
  full: 'M4 8V4h4M12 4h4v4M16 12v4h-4M8 16H4v-4',
  back: 'M8 4v4H4M12 4v4h4M8 16v-4H4M12 16v-4h4',
  close: 'M5 5l10 10M15 5 5 15',
  quote: 'M4 6.5h4.5V11H6.2q0 1.8 1.6 3M11.5 6.5H16V11h-2.3q0 1.8 1.6 3M4 6.5V11h2.2M11.5 6.5V11h2.2',
  check: 'M4.5 10.5 8.3 14.3 15.5 6.5',
  up: 'M5 12.5 10 7.5l5 5',
};
export const HeaderIcon = ({ name, size = 15 }) => <svg viewBox="0 0 20 20" width={size} height={size} fill="none" stroke="currentColor"
  strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={HEADER[name]} /></svg>;

// The four ways the windows stand, drawn on one 20 by 20 square so they are the same size beside each other.
export const LAYOUTS = [
  ['tiles', 'Windows in a grid', 'M3 4.5h6v4.75H3zM11 4.5h6v4.75h-6zM3 11h6v4.75H3zM11 11h6v4.75h-6z'],
  ['focus', 'One large window, the rest beside it', 'M3 4.5h8.5v11.25H3zM14 4.5h3v2.5h-3zM14 8.9h3v2.5h-3zM14 13.25h3v2.5h-3z'],
  ['columns', 'Windows in columns', 'M3 4.5h3.3v11.25H3zM8.35 4.5h3.3v11.25h-3.3zM13.7 4.5H17v11.25h-3.3z'],
  ['board', 'Windows by state: needs you, working, finished', 'M3 4.5h3.3v11.25H3zM8.35 4.5h3.3v5h-3.3zM13.7 4.5H17v8h-3.3z'],
];
export function LayoutButtons({ value, choose, className }) {
  return <div className={className} role="group" aria-label="How the windows stand">
    {LAYOUTS.map(([id, label, d]) => <button key={id} type="button" data-layout={id} title={label} aria-label={label} aria-pressed={value === id}
      onMouseDown={(event) => event.preventDefault()} onClick={() => choose(id)}>
      <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
    </button>)}
  </div>;
}

export const PaneIcon = ({ left }) => mark(12, <>
  <rect x="0.8" y="1.4" width="10.4" height="9.2" rx="1.8" /><path d={left ? 'M4.4 1.4v9.2' : 'M7.6 1.4v9.2'} />
</>, { className: 'mark rail-toggle-glyph', strokeWidth: 1 });
