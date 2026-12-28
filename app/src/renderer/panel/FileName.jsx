import React from 'react';
import './file-name.css';
import model from './panel-model.cjs';

export function FileName({ value }) {
  const [start, end] = model.splitName(value);
  return <span className="sp-cut" title={value} aria-label={value} onCopy={(event) => {
    event.preventDefault();
    event.clipboardData.setData('text/plain', value);
  }}><span aria-hidden="true">{start}</span><span aria-hidden="true"><bdi dir="ltr">{end}</bdi></span></span>;
}
