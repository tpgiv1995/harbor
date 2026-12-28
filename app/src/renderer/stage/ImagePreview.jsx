import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import drawing from './picture-marks.cjs';

export function markPicture(src, name) {
  window.dispatchEvent(new CustomEvent('harbor-mark-picture', { detail: { src, name } }));
}

async function saveCanvas(img, marks) {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0);
  drawing.paint(ctx, marks);
  const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
  const buffer = await blob.arrayBuffer();
  const path = await window.harbor.clipboard.saveImage({ buffer, ext: 'png' });
  if (!path) throw new Error('Image write failed');
  const thumb = document.createElement('canvas');
  const scale = 100 / Math.max(canvas.width, canvas.height);
  thumb.width = Math.max(1, Math.round(canvas.width * scale));
  thumb.height = Math.max(1, Math.round(canvas.height * scale));
  thumb.getContext('2d').drawImage(canvas, 0, 0, thumb.width, thumb.height);
  return { path, thumbDataUri: thumb.toDataURL() };
}

export function ImagePreview({ src, name, original, initial = [], onSave, onClose }) {
  const [marks, update] = useState(initial);
  const [tool, choose] = useState('Box');
  const [ready, loaded] = useState(false);
  const [error, fail] = useState('');
  const [busy, saving] = useState(false);
  const img = useRef(null), layer = useRef(null), drag = useRef(null), lock = useRef(false);
  const render = items => {
    const canvas = layer.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    canvas.width = Math.round(rect.width * devicePixelRatio);
    canvas.height = Math.round(rect.height * devicePixelRatio);
    drawing.paint(canvas.getContext('2d'), items);
  };
  useLayoutEffect(() => {
    if (!ready) return;
    render(marks);
    const observer = new ResizeObserver(() => render(marks));
    observer.observe(layer.current);
    return () => observer.disconnect();
  }, [ready, marks]);

  async function finish() {
    if (lock.current) return;
    if (marks === initial || (!initial.length && !marks.length)) return onClose();
    lock.current = true;
    saving(true);
    try {
      const source = original || (await saveCanvas(img.current, [])).path;
      const result = marks.length ? await saveCanvas(img.current, marks) : { path: source };
      onSave({ kind: 'image', ...result, ...(marks.length ? { markup: { source, marks } } : {}) });
      onClose();
    } catch {
      fail('Could not save this picture. Try Done again.');
      lock.current = false;
      saving(false);
    }
  }

  useEffect(() => {
    const handle = e => {
      if (e.key === 'Tab') {
        const buttons = [...document.querySelectorAll('.image-preview-head button:enabled')];
        const at = buttons.indexOf(document.activeElement);
        e.preventDefault();
        e.stopImmediatePropagation();
        buttons[(at + (e.shiftKey ? -1 : 1) + buttons.length) % buttons.length]?.focus();
        return;
      }
      e.stopImmediatePropagation();
      e.preventDefault();
      if (busy) return;
      if (e.key === 'Escape') finish();
      else if (e.ctrlKey && e.key.toLowerCase() === 'z') update(m => m.slice(0, -1));
      else if (['Enter', ' '].includes(e.key)) e.target.closest('.image-preview button')?.click();
      else if (!e.ctrlKey && !e.altKey) {
        const next = { b: 'Box', a: 'Arrow', n: 'Number' }[e.key.toLowerCase()];
        if (next) choose(next);
      }
    };
    window.addEventListener('keydown', handle, true);
    return () => window.removeEventListener('keydown', handle, true);
  });

  function point(e) {
    return drawing.position(e.currentTarget.getBoundingClientRect(), e.clientX, e.clientY);
  }
  function draw(e, commit) {
    const start = drag.current;
    if (!start || e.pointerId !== start.pointer) return;
    const next = drawing.addMark(marks, start.tool, start.from, point(e), start.width);
    render(next);
    if (commit) {
      drag.current = null;
      update(next);
    }
  }
  return createPortal(
    <div className="image-preview" role="dialog" aria-modal="true" aria-label={'Image preview: ' + name}>
      <button type="button" tabIndex={-1} className="image-preview-backdrop" aria-label="Close preview" onClick={finish} />
      <div className="image-preview-panel">
        <div className="image-preview-head">
          <span className="image-preview-name" title={name}>{name}</span>
          {['Box', 'Arrow', 'Number'].map(t => <button key={t} type="button" disabled={!ready || busy}
            aria-pressed={tool === t} title={t + ' (' + t[0] + ')'} onClick={() => choose(t)}>{t}</button>)}
          <button disabled={!marks.length || busy} onClick={() => update(marks.slice(0, -1))}>Undo</button>
          <button disabled={!marks.length || busy} onClick={() => update([])}>Clear</button>
          <button autoFocus disabled={busy} onClick={finish}>{busy ? 'Saving…' : 'Done'}</button>
        </div>
        {error && <div className="image-preview-empty" role="alert">{error}</div>}
        <div className="image-preview-body">
          {src ? <div className="picture-paper">
            <img ref={img} className="image-preview-img" crossOrigin="anonymous" src={src} alt={name}
              onLoad={() => loaded(true)} onError={() => fail('Could not open this picture.')} />
            {ready && <canvas ref={layer} onPointerDown={e => {
              if (busy || e.button !== 0 || drag.current) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              const rect = e.currentTarget.getBoundingClientRect();
              drag.current = { from: point(e), tool, pointer: e.pointerId, width: 3 / Math.max(rect.width, rect.height) };
            }} onPointerMove={e => draw(e, false)} onPointerUp={e => draw(e, true)}
              onPointerCancel={() => { drag.current = null; render(marks); }} />}
          </div> : <span className="image-preview-empty">Preview unavailable</span>}
        </div>
      </div>
    </div>, document.body);
}

export default ImagePreview;
