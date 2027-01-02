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
  // A Cursor project's folder is looked up when the list is made, never saved with a row's facts.
  'c0050119f79dedaa': 'de855f9475efa9c4',
  '58de2a7381de7160': 'de855f9475efa9c4',
  '173aeb4b43a32730': '1491d28f2cab1809',
  '5b6aa95edfa64b91': '1491d28f2cab1809',
  // The plan of a Gemini folder is put on a row when the list is made, never saved with its facts.
  'ef84089fb6c66ab9': 'de855f9475efa9c4',
  '004a4341027b5142': '1491d28f2cab1809',
  // Gemini's rows, its own title, and which window a conversation belongs to: made when the list is, never saved with its facts.
  'e15042535b11d346': 'de855f9475efa9c4',
  '1dcdaf0eb384d8b2': '1491d28f2cab1809',
  'b7d28500fee1c0c6': 'de855f9475efa9c4',
  '4d862a649d0092d3': '1491d28f2cab1809',
  // Gemini's turns, files, agents, and cost, and agy's word on which conversation a window holds. The saved facts of the other
  // providers are the same (2,131 files read by both readers); a Gemini head is read again by its own mark.
  '25f951d8b9c41a45': 'de855f9475efa9c4',
  'b145d984255ff543': 'de855f9475efa9c4',
  'af4f82589405d9c8': '1491d28f2cab1809',
  '9e475dac9ad27066': '1491d28f2cab1809',
  // Claude input and scrollback recognise local submissions. The saved
  // Codex, Cursor, and Gemini file facts are unchanged.
  '8e94c3ef660f876e': 'de855f9475efa9c4',
  'f1b9d0007cd1c3a1': 'de855f9475efa9c4',
  'fd0b21c7bb05c618': '1491d28f2cab1809',
  '7ec42c3cb8e358c5': '1491d28f2cab1809',
  // When a Codex log was last written is read beside its head. A Codex row says so by its own mark
  // (factsFormat) and is read again; what is saved of the others is unchanged.
  'd5372e60cb040366': 'de855f9475efa9c4',
  '7609cce75db32d52': 'de855f9475efa9c4',
  '81f2c016445025f7': '1491d28f2cab1809',
  '47e4e8adf892eefc': '1491d28f2cab1809',
  // Reading a search hit adds no fields to the saved session facts.
  'd6399ec33eb17de4': 'de855f9475efa9c4',
  '9d6b4997b116cc68': 'de855f9475efa9c4',
  '2ccc5d85414aa60b': '1491d28f2cab1809',
  'b6a53c2a8be784fd': '1491d28f2cab1809',
  // Messages between Claude sessions whose queue entry has no words. The saved facts of Codex, Cursor, and Gemini files are
  // the same (every file on this computer read by both readers).
  '73d204dc8dafc6f4': 'de855f9475efa9c4',
  'a585fe25eb257fb8': 'de855f9475efa9c4',
  '8a16cc01a2079700': '1491d28f2cab1809',
  '2923dd27af1ced7c': '1491d28f2cab1809',
  // A note has its own room in a window. No saved fact is read from one (14,707 files read by both readers).
  'cbebdad413c17a45': 'de855f9475efa9c4',
  '6c981d5cdef450fd': '1491d28f2cab1809',
};
