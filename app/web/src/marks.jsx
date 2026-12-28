import React from 'react';

// Signs that used to be typed characters: where an arrow character sits in its button is the font's choice.
const TURN = { right: 0, down: 90, left: 180, up: -90 };
const sign = (size, d, turn) => (
  <svg className="mark" width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.7"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={turn ? { transform: `rotate(${turn}deg)` } : undefined}>
    <path d={d} />
  </svg>
);

export const Arrow = ({ dir = 'right', size = 14 }) => sign(size, 'M3 8h10M8.7 3.7 13 8l-4.3 4.3', TURN[dir]);
export const Chevron = ({ size = 14 }) => sign(size, 'M6 3.5 10.5 8 6 12.5');
