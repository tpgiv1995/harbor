import { useEffect, useState } from 'react';
import stepRows from './step-rows.cjs';

// Used by both conversations. The closed state mounts no detail rows and
// makes no request. Ignore a late read after a close or session switch.
export function useRun(fold, expanded, load) {
  const [detail, set] = useState(null);
  useEffect(() => {
    if (!expanded || !fold) { set(null); return undefined; }
    let live = true;
    load(fold.key).then((result) => {
      if (live) set(result?.ok ? stepRows.withPictures(result.blocks) : false);
    }).catch(() => { if (live) set(false); });
    return () => { live = false; };
  }, [expanded, load, fold]);
  return detail;
}
