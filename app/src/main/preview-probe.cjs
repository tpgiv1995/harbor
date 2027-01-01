'use strict';

// This function runs in a fresh isolated-world call. It only reads the DOM.
// The pointer surface and outline live in Harbor, outside the guest.
function probe(request, doc = document) {
  const size = doc.defaultView;
  const kind = (node) => node.localName;
  const escape = (s) => size.CSS.escape(s);
  function local(node) {
    const root = node.getRootNode();
    const path = [];
    for (let el = node; el; el = el.parentElement) {
      if (el.id && !/\s/.test(el.id) && root.querySelectorAll('#' + escape(el.id)).length === 1) {
        path.unshift('#' + escape(el.id));
        break;
      }
      const number = Array.prototype.indexOf.call(el.parentNode.children, el) + 1;
      path.unshift(escape(kind(el)) + ':nth-child(' + number + ')');
    }
    return path.join(' > ');
  }
  function outer(node) {
    if (node.parentElement) return node.parentElement;
    const root = node.getRootNode();
    return root.host || root.defaultView?.frameElement;
  }
  function selector(node) {
    const root = node.getRootNode();
    if (root.host) return selector(root.host) + ' >>> ' + local(node);
    if (root !== doc) return selector(root.defaultView.frameElement) + ' >>frame>> ' + local(node);
    return local(node);
  }
  function locate(path) {
    const parts = path.split(/ (>>>|>>frame>>) /);
    let root = doc, found;
    for (let i = 0; i < parts.length; i += 2) {
      const matches = root?.querySelectorAll(parts[i]);
      if (matches?.length !== 1) return null;
      found = matches[0];
      root = parts[i + 1] === '>>>' ? found.shadowRoot : found.contentDocument;
    }
    return found;
  }
  const frameScale = (el, rect) => [rect.width / el.offsetWidth || 1, rect.height / el.offsetHeight || 1];
  function under(x, y) {
    let root = doc, el = root.elementFromPoint(x, y);
    while (el) {
      if (el.shadowRoot) {
        const child = el.shadowRoot.elementFromPoint(x, y);
        if (!child || child === el) break;
        el = child;
      } else if (kind(el) === 'iframe' && el.contentDocument) {
        const r = el.getBoundingClientRect();
        const [sx, sy] = frameScale(el, r);
        x = (x - r.left) / sx - el.clientLeft;
        y = (y - r.top) / sy - el.clientTop;
        root = el.contentDocument;
        el = root.elementFromPoint(x, y);
      } else break;
    }
    return el;
  }
  let el = request.selector ? locate(request.selector) : under(request.x * size.innerWidth, request.y * size.innerHeight);
  if (!el) return null;
  let depth = 0;
  while (depth < request.depth && outer(el)) { el = outer(el); depth++; }
  const path = selector(el);
  if (path.length > 4096 || locate(path) !== el) return null;
  let { left, top, width, height } = el.getBoundingClientRect();
  let parent = el.ownerDocument.defaultView.frameElement;
  while (parent) {
    const rect = parent.getBoundingClientRect();
    const [sx, sy] = frameScale(parent, rect);
    left = rect.left + (left + parent.clientLeft) * sx;
    top = rect.top + (top + parent.clientTop) * sy;
    width *= sx;
    height *= sy;
    parent = parent.ownerDocument.defaultView.frameElement;
  }
  const tag = kind(el);
  const rect = { x: left / size.innerWidth, y: top / size.innerHeight, w: width / size.innerWidth, h: height / size.innerHeight };
  const hit = { depth, tag, label: ({ tr: 'table row', td: 'table cell', a: 'link', img: 'picture' })[tag] || tag, rect };
  if (!request.pick) return hit;
  const root = el.getRootNode();
  let heading = '';
  for (const h of root.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]')) {
    if (!(h.compareDocumentPosition(el) & 4)) break;
    heading = h.textContent;
  }
  // innerText supplies cell tabs and rendered block and list breaks.
  const words = (node) => (node?.innerText ?? node?.textContent ?? '').trim()
    .split(/[\t\r\n]+/).map((part) => part.trim()).filter(Boolean).join(', ');
  const text = words(el);
  // A repeated action in a row is clearer with that row's heading
  // than with the page-wide title. Keep the usual heading otherwise.
  if (tag === 'button' || tag === 'a') {
    const group = el.closest?.('section,li,tr,[role=row],[role=listitem]');
    const title = group?.querySelector('th,h1,h2,h3,h4,h5,h6,[role=heading],strong');
    if (title && !el.contains(title) && (title.compareDocumentPosition(el) & 4)) heading = words(title) || heading;
  }
  const firstCell = tag === 'tr' ? words(el.cells?.[0]) : '';
  const named = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((id) => id && root.getElementById(id)?.textContent).filter(Boolean).join(' ');
  const label = el.getAttribute('aria-label') || named || el.labels?.[0]?.textContent || el.getAttribute('alt') ||
    el.getAttribute('title') || '';
  // Reading attributes avoids constructing a second custom element or
  // serializing a whole subtree just to capture its opening tag.
  let opening = '<' + tag;
  for (const attribute of el.attributes) {
    const value = attribute.value.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
    opening += ' ' + attribute.name + '="' + value + '"';
    if (opening.length > 8192) break;
  }
  opening += '>';
  return { ...hit, selector: path, label: label.slice(0, 200), firstCell: firstCell.slice(0, 200), text: text.slice(0, 500),
    heading: heading.slice(0, 500), opening: opening.slice(0, 8192), topDocument: el.ownerDocument === doc };
}

// Scroll only the nearest page surface under this gesture. A wheel or a swipe
// on the picker must never become a click or give the preview focus.
function scrollAt(x, y, distance) {
  let el = document.elementFromPoint(x * innerWidth, y * innerHeight);
  while (el && el !== document.scrollingElement) {
    const style = getComputedStyle(el);
    if (el.scrollHeight > el.clientHeight && /^(auto|scroll|overlay)$/.test(style.overflowY)) {
      const before = el.scrollTop;
      el.scrollBy({ top: distance, behavior: 'instant' });
      if (before !== el.scrollTop) return;
    }
    el = el.parentElement;
  }
  scrollBy({ top: distance, behavior: 'instant' });
}
module.exports = { probe, scrollAt };
