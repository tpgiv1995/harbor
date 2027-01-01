import { useCallback, useEffect, useRef, useState } from 'react';

// Cursor draws its mode in words Harbor does not read, so asking only ever
// answered "default".
const NO_MODE = new Set(['cursor']);

export function useCapabilities(client, session) {
  const request = useRef(0);
  const [capabilities, setCapabilities] = useState(null);
  const [options, setOptions] = useState(null);
  const [permissionMode, setPermissionMode] = useState(undefined);
  const [error, setError] = useState(null);

  // Read only while connected, and again on every reconnect: a composer that
  // mounted offline (a cold boot painting from the phone cache, 2026-10-11)
  // used to show "not connected" in red and keep an empty slash menu forever,
  // because nothing re-read the capabilities once the socket came back.
  const refresh = useCallback(async () => {
    // Switching sessions while a home is being read must never put the
    // first agent's commands into the second agent's picker.
    const turn = ++request.current;
    if (!client || !session?.id) return;
    if (client.getState?.() !== 'connected') return;
    try {
      const caps = await client.call('capabilities:get', { sessionId: session.id, provider: session.provider || 'claude', profileId: session.home || null });
      if (turn !== request.current) return;
      if (!caps?.ok) throw new Error(caps?.reason || 'Capabilities unavailable');
      setCapabilities(caps.capabilities);
      const [nextOptions, permission] = await Promise.all([
        client.call('new-session:options').catch(() => null),
        session.paneId && !NO_MODE.has(session.provider)
          ? client.call('capabilities:permission-mode', { paneId: session.paneId, sessionId: session.id }).catch(() => ({ mode: null }))
          : Promise.resolve({ mode: null }),
      ]);
      if (turn !== request.current) return;
      setOptions(nextOptions);
      setPermissionMode(permission?.mode ?? null);
      setError(null);
    } catch (cause) {
      if (turn === request.current) setError(String(cause?.message || cause));
    }
  }, [client, session?.id, session?.provider, session?.home, session?.paneId]);

  useEffect(() => { refresh(); return () => { request.current += 1; }; }, [refresh]);
  useEffect(() => client?.onChannel('provider-models:changed', refresh), [client, refresh]);
  useEffect(() => client?.onConnection?.((state) => { if (state === 'connected') refresh(); }), [client, refresh]);
  return { capabilities, options, permissionMode, setPermissionMode, error, refresh };
}
