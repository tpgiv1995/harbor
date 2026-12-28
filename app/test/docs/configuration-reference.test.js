'use strict';

// docs/CONFIGURATION.md is the reference for config.json: a preference it does
// not list is one nobody can find, and a switch that only takes hold at the
// next start has to say so in both directions.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { PREFERENCE_DEFAULTS } = require('../../src/shared/preferences.cjs');

const reference = fs.readFileSync(path.resolve(__dirname, '../../../docs/CONFIGURATION.md'), 'utf8');

test('every preference is in the example and in the table', () => {
  const example = /^ {2}"preferences": \{(.*)\}\r?$/m.exec(reference)?.[1] || '';
  for (const [key, value] of Object.entries(PREFERENCE_DEFAULTS)) {
    assert.ok(example.includes(`"${key}": ${JSON.stringify(value)}`), `${key} in the example`);
    assert.match(reference, new RegExp(`^\\| \`${key}\` \\| \`${JSON.stringify(value)}\` \\|`, 'm'), `${key} in the table`);
  }
});

test('switching control by other programs off says it needs a restart', () => {
  const section = reference.slice(reference.indexOf('## Driving Harbor from a local agent'));
  assert.match(section.replace(/\s+/g, ' '), /Switching either off again also takes a restart/);
});
