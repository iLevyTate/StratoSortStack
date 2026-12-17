// @ts-check
import { useEffect, useState } from 'react';
import { peekServicesReady, whenServicesReady } from '../utils/servicesReady';

/**
 * 'pending' until the main process has finished starting its services, then
 * 'ready' or 'failed' (see utils/servicesReady.js). Components gate startup
 * reads on 'ready' so they do not keep a not-ready fallback.
 * @returns {'pending' | 'ready' | 'failed'}
 */
export function useServicesReady() {
  const [state, setState] = useState(
    /** @returns {'pending' | 'ready' | 'failed'} */ () => peekServicesReady() || 'pending'
  );
  useEffect(() => {
    // Already settled on the first render: nothing to wait for.
    if (state !== 'pending') return undefined;
    let active = true;
    // whenServicesReady never rejects; the catch satisfies
    // promise/catch-or-return.
    whenServicesReady()
      .then(
        /** @returns {undefined} */ (outcome) => {
          if (active) setState(outcome);
          return undefined;
        }
      )
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [state]);
  return state;
}
