'use strict';

// The worker hashes its own bytes, so aliases for an unchanged fold live
// outside it. Both versions must read each other's saves without a cold scan.
// Keys cover LF and CRLF for worker and background-tasks respectively.
// Any subsequent edit gets a new digest and the normal rebuild by default.
module.exports = {
  // 2026-12-28: reuse command parsing during linking, after the fold.
  '6e174e7c22e64d7e': '62ccac7f8434610a',
  'd3526cbe931a0ba7': 'ac0a1ec2d6e46670',
  '21b4906ba2faac92': '677bec954772a007',
  'ac9bda31aec84a1d': 'b5e9eaa1c17542b8',
  // 2027-01-01: whether an open Codex window is in a turn is told from the fold, after it.
  '27a9ce25d7812782': 'd87c600f555e1211',
  'c9ce957646cedbf7': '858b07ef7ebb0b68',
  '38edbc0417d23932': '1d5d37fc6a6d63a7',
  'f2fbffe2f228cef4': 'ac9e16b69c17a433',
};
