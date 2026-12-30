'use strict';

// The reader hashes its entire source. Folder reconciliation changes no
// stored facts. Keep both LF and CRLF saves usable in either direction and
// avoid migrating every log in the background. A new edit gets its own hash.
module.exports = {
  'fb6ac224d1af66a5': 'de855f9475efa9c4',
  '565c955345585123': '1491d28f2cab1809',
  // The catalog changes persistence and watch handling. Its Gemini overlay
  // is applied after extraction and is never part of the saved head facts.
  'a451d1c6e6014c17': 'de855f9475efa9c4',
  'd85e3aa5bf8f5d7e': '1491d28f2cab1809',
  // Holding phone watch reports changes no transcript facts.
  '399175686c355696': 'de855f9475efa9c4',
  'b952ebf8b878d638': '1491d28f2cab1809',
  // A line after a stopped Claude message; the saved facts are of the other providers' files.
  '1d12fca7101d1be5': 'de855f9475efa9c4',
  '4ed6a7a43861d224': '1491d28f2cab1809',
  // Short model names, and a phone's mark taken off a message: nothing saved before had one.
  'f77befe731b32df5': 'de855f9475efa9c4',
  '15945f6917a6467b': '1491d28f2cab1809',
};
