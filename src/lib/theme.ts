import { useCallback, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';

const KEY = 'oc-theme';

function read(): ThemePreference {
  try {
    const value = localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch {
    return 'system';
  }
}

// System follows prefers-color-scheme via CSS; light/dark pin the data-theme attribute.
export function useTheme(): [ThemePreference, (next: ThemePreference) => void] {
  const [preference, setPreference] = useState<ThemePreference>(read);

  const update = useCallback((next: ThemePreference) => {
    setPreference(next);
    const root = document.documentElement;
    if (next === 'system') root.removeAttribute('data-theme');
    else root.setAttribute('data-theme', next);
    try {
      if (next === 'system') localStorage.removeItem(KEY);
      else localStorage.setItem(KEY, next);
    } catch {
      // storage unavailable (private mode): the choice lasts for this page only
    }
  }, []);

  return [preference, update];
}
