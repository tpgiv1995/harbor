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
};
