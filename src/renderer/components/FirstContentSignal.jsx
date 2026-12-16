import { useEffect } from 'react';
import { markFirstContentReady } from '../utils/firstContentSignal';

/**
 * Render as a sibling of the first screen inside its Suspense boundary. A
 * suspended sibling keeps the whole boundary uncommitted, so this effect
 * runs only once that screen is really on the page — the moment the startup
 * splash can go (see utils/firstContentSignal.js).
 */
function FirstContentSignal() {
  useEffect(() => {
    markFirstContentReady();
  }, []);
  return null;
}

export default FirstContentSignal;
