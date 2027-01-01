'use strict';
const path = require('node:path');
const { resolvePaths, listenAddress } = require('../../daemon/paths.js');
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
function lineRoot(env) { return path.join(resolvePaths(env).root, 'claude-line'); }
function directory(env) { return path.join(lineRoot(env), 'sessions'); }
function endpoint(env, channel) {
  if (typeof channel !== 'string' || !UUID.test(channel)) throw new Error('Invalid Claude input channel');
  return listenAddress(path.join(resolvePaths(env).sockets, channel + '.sock'));
}
function recordPath(env, pid) {
  if (!Number.isSafeInteger(pid) || pid < 2) throw new Error('Invalid Claude pid');
  return path.join(directory(env), pid + '.json');
}
module.exports = { lineRoot, directory, endpoint, recordPath, UUID };
