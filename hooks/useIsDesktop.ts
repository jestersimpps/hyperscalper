import { useSyncExternalStore } from 'react';

// Matches Tailwind's `md` breakpoint.
const DESKTOP_QUERY = '(min-width: 48rem)';

const subscribe = (onChange: () => void): (() => void) => {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

export const useIsDesktop = (): boolean =>
  useSyncExternalStore(subscribe, () => window.matchMedia(DESKTOP_QUERY).matches, () => true);
