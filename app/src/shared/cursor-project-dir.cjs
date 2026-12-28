'use strict';

// The name cursor gives a folder's project directory under ~/.cursor/projects:
// every RUN of non-alphanumerics becomes one dash, and the dashes at both ends
// are dropped ('C:\dev\demo-' -> 'C-dev-demo'), read from its own bundle. The
// one spelling every reader of that store uses, so none looks for a directory
// cursor never creates.
function cursorProjectDir(cwd) {
  return String(cwd || '').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

module.exports = { cursorProjectDir };
