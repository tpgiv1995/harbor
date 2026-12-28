'use strict';

// Claude Code 2.1.300 stores a copy of every API request in the transcript:
// `api-request`, `api-request-blob` and `api-request-shape` (see the CLI review
// of 2026-10-15 in docs/claude/providers.md). They are never conversation, the
// readers that classify by `type` already ignore them once parsed, and they are
// large: 14 to 36 percent of a transcript's bytes, single records of 60 KB to
// several MB. Recognising one from the start of its LINE lets a reader skip it
// before decoding or JSON.parse, which is the whole cost, and keeps it out of
// any reader that counts lines (a tail window grown until it holds N records).
//
// The CLI writes `type` as the record's first key (every one of 8,974 request
// records in 60 real transcripts, 2026-10-19); a few plain keys ahead of it are
// allowed. Only the record's OWN type counts: a tool call whose input holds a
// `"type":"api-request"` of its own is conversation, so everything before the
// key must be top-level scalars, up to it.
const START = '{"type":"api-request';
const START_BYTES = Buffer.from(START);
const MARKER = '"type":"api-request';
const WINDOW = 256;
const OWN_TYPE = /^\{(?:"[^"\\]*":(?:"(?:[^"\\]|\\.)*"|null|true|false|-?[\d.eE+-]+),){0,8}"type":"api-request/;

function isApiRequestRecordLine(line) {
  if (typeof line !== 'string') return false;
  if (line.startsWith(START)) return true;
  return line.lastIndexOf(MARKER, WINDOW) !== -1 && OWN_TYPE.test(line.slice(0, WINDOW + MARKER.length));
}

// The same test on raw bytes, for readers that split a Buffer on 0x0a and
// should not decode a multi-megabyte record only to drop it.
function isApiRequestRecordBytes(buffer, start = 0, end = buffer.length) {
  if (end - start < START_BYTES.length) return false;
  if (buffer.compare(START_BYTES, 0, START_BYTES.length, start, start + START_BYTES.length) === 0) return true;
  return isApiRequestRecordLine(buffer.toString('latin1', start, Math.min(end, start + WINDOW + MARKER.length)));
}

module.exports = { isApiRequestRecordLine, isApiRequestRecordBytes };
