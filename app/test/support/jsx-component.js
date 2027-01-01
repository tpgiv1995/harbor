'use strict';

// Renders one component (or hook) from a source file with a stand-in React:
// state and effects are real enough to drive it, child components stay as
// elements the test can find by name. No DOM, no build.

const path = require('node:path');
const { createRequire } = require('node:module');
const { buildSync } = require('esbuild');
const React = require('react');

const EMPTY = { '.css': 'empty', '.png': 'empty', '.jpg': 'empty', '.svg': 'empty', '.woff2': 'empty' };

function component(entry, name, { context = null } = {}) {
  let states = [];
  let deps = [];
  let pending = [];
  let cleanups = [];
  let cursor = 0;
  const effect = (fn, next) => {
    const i = cursor++;
    if (!deps[i] || !next || next.some((x, j) => x !== deps[i][j])) {
      deps[i] = next || null;
      pending.push([i, fn]);
    }
  };
  const react = {
    ...React,
    useState: (initial) => {
      const i = cursor++;
      const own = states;
      if (!(i in own)) own[i] = typeof initial === 'function' ? initial() : initial;
      return [own[i], (value) => { own[i] = typeof value === 'function' ? value(own[i]) : value; }];
    },
    useReducer: (reducer, initial) => {
      const i = cursor++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (action) => { states[i] = reducer(states[i], action); }];
    },
    useEffect: effect,
    useLayoutEffect: effect,
    useImperativeHandle: () => {},
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    useRef: (value) => { const i = cursor++; return states[i] ||= { current: value }; },
    useContext: () => context,
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
  };
  const code = buildSync({
    entryPoints: [entry], bundle: true, write: false, platform: 'node', format: 'cjs',
    external: ['react', 'react-dom'], loader: EMPTY, logLevel: 'silent',
    // Vite supplies the project icon glob. This harness loads no image assets.
    define: { 'import.meta.glob': 'emptyAssetGlob' }, banner: { js: 'const emptyAssetGlob = () => ({});' },
  }).outputFiles[0].text;
  const module = { exports: {} };
  const req = createRequire(entry);
  new Function('require', 'module', 'exports', code)((id) => (id === 'react' ? react : req(id)), module, module.exports);
  const render = (...args) => { cursor = 0; return module.exports[name](...args); };
  const flush = async () => {
    for (const [i, fn] of pending.splice(0)) {
      cleanups[i]?.();
      const cleanup = fn();
      cleanups[i] = typeof cleanup === 'function' ? cleanup : null;
    }
    for (let n = 0; n < 4; n += 1) await new Promise((resolve) => setImmediate(resolve));
  };
  // Render, run the effects, and render again until what they loaded shows.
  const settle = async (...args) => {
    let tree = render(...args);
    for (let n = 0; n < 3; n += 1) { await flush(); tree = render(...args); }
    return tree;
  };
  const unmount = () => { for (const cleanup of cleanups.splice(0)) cleanup?.(); };
  // Taken off the screen and built anew, by the same module.
  const remount = () => { unmount(); [states, deps, pending, cleanups] = [[], [], [], []]; };
  return { render, flush, settle, unmount, remount };
}

function nodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  return [tree, ...nodes(tree.props?.children)];
}

function text(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (typeof tree !== 'object') return String(tree);
  if (Array.isArray(tree)) return tree.map(text).join('');
  return text(tree.props?.children);
}

const named = (tree, name) => nodes(tree).filter((node) => node.type?.name === name);
const webFile = (file) => path.resolve(__dirname, '../../web/src', file);

module.exports = { component, nodes, text, named, webFile };
