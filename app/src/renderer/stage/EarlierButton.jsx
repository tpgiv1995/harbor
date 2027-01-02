import React, { useEffect, useRef } from 'react';

// Stands where a window's conversation stops being whole, and reads the part of the
// session that is only in its file (use-earlier.js). It asks by itself when it comes
// into reach of the view, so scrolling up simply continues. A window that fills itself at its
// latest message does so without a word: only somebody who scrolled up or pressed is waiting.
export function EarlierButton({ earlier, scrollRef, following }) {
  const ref = useRef(null);
  const { more, busy, error, load, open } = earlier;
  useEffect(() => {
    if (!more || busy || error || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    const watch = new IntersectionObserver(([seen]) => { if (seen?.isIntersecting) load({ auto: true, following }); }, { root: scrollRef.current, rootMargin: '500px 0px 0px 0px' });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [more, busy, error, load, following, scrollRef, earlier.rows.length]);
  if (!more) return open ? <p className="conv-earlier" data-anchor="earlier" data-copy="skip">This is where the session began.</p> : null;
  return (
    <div className="conv-earlier" data-anchor="earlier" data-copy="skip" ref={ref}>
      <button type="button" disabled={busy} onClick={() => load({ following })}>{busy && busy !== 'quiet' ? 'Reading…' : earlier.at > 0 ? 'Show the messages in between' : 'Show earlier messages'}</button>
      {error ? <span role="alert">{error}</span> : null}
    </div>
  );
}
