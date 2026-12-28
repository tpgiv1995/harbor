'use strict';

function position(rect, x, y) {
  const fraction = n => Math.min(1, Math.max(0, n));
  return { x: fraction((x - rect.left) / rect.width), y: fraction((y - rect.top) / rect.height) };
}

function addMark(marks, tool, from, to, width) {
  if (tool === 'Number') {
    const number = marks.filter(m => m.number).length + 1;
    return [...marks, { tool, from, number, width }];
  }
  if (Math.hypot(to.x - from.x, to.y - from.y) < width) return marks;
  return [...marks, { tool, from, to, width }];
}

// Both canvases use the same fractions, including stroke width. A resize
// changes the entire drawing together, even during a drag.
function paint(ctx, marks) {
  const { width: w, height: h } = ctx.canvas;
  const ink = '#dc253e';
  ctx.lineJoin = ctx.lineCap = 'round';
  for (const { tool, from, to, number, width } of marks) {
    const x = from.x * w, y = from.y * h, line = width * Math.max(w, h);
    ctx.beginPath();
    if (number) {
      const r = 4.8 * line;
      const cx = Math.max(r, Math.min(w - r, x)), cy = Math.max(r, Math.min(h - r, y));
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fillStyle = ink;
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = line * .55;
      ctx.stroke();
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = 'bold ' + line * 5.5 + 'px "Segoe UI", sans-serif';
      ctx.fillText(String(number), cx, cy, r * 1.65);
      continue;
    }
    const dx = to.x * w - x, dy = to.y * h - y;
    if (tool === 'Box') ctx.rect(x, y, dx, dy);
    else {
      const angle = Math.atan2(dy, dx);
      const length = Math.min(Math.hypot(dx, dy) * .55, line * 6);
      ctx.moveTo(x, y);
      ctx.lineTo(x + dx, y + dy);
      for (const side of [-.52, .52]) {
        ctx.moveTo(x + dx, y + dy);
        ctx.lineTo(x + dx - Math.cos(angle + side) * length, y + dy - Math.sin(angle + side) * length);
      }
    }
    for (const [color, weight] of [['#fff', 1.8], [ink, 1]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = weight * line;
      ctx.stroke();
    }
  }
}

module.exports = { position, addMark, paint };
