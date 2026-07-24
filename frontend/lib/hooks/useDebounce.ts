'use client';

import { useEffect, useState } from 'react';

/**
 * Debounce a rapidly-changing value (brief §14: search debounced 300ms).
 *
 * Returns the value only after it has stopped changing for `delay` ms, so the
 * search box fires one request when the user pauses typing rather than one per
 * keystroke.
 */
export function useDebounce<T>(value: T, delay = 300): T {
  const [debounced, setDebounced] = useState(value);

  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delay);
    return () => window.clearTimeout(id);
  }, [value, delay]);

  return debounced;
}
