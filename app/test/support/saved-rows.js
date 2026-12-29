'use strict';

// What provider-history.js learned, kept in a real catalog file as the app keeps it.
// Every call opens and closes the file, so two of them are two launches.

const { openCatalog } = require('../../src/main/providers/catalog-store.js');
const { fromCatalog, toCatalog } = require('../../src/main/providers/provider-rows.js');

function savedRows(file) {
  const using = (work) => { const store = openCatalog({ file, log: (line) => { throw new Error(line); } }); try { return work(store); } finally { store.close(); } };
  return {
    rows: () => using((store) => [...store.otherRows()].map(fromCatalog)),
    save: ({ put, gone }) => using((store) => store.save({ put: put.map(toCatalog), gone })),
    of: (path) => using((store) => { const row = store.byPath(path); return row && fromCatalog(row); }),
  };
}
module.exports = { savedRows };
