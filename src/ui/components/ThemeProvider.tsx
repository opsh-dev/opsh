import React from 'react';
import {
  DEFAULT_THEME_ID,
  themeFor,
  type ThemeId,
  type ThemePalette,
} from '../theme.js';

const ThemeContext = React.createContext<ThemePalette>(themeFor(DEFAULT_THEME_ID));

/** Provide the active palette to every panel through React context. */
export function ThemeProvider(props: {
  theme: ThemeId;
  children: React.ReactNode;
}): React.ReactNode {
  const palette = React.useMemo(() => themeFor(props.theme), [props.theme]);
  return <ThemeContext.Provider value={palette}>{props.children}</ThemeContext.Provider>;
}

/** Read the active palette. Context changes re-render consumers, including memoized panels. */
export function useTheme(): ThemePalette {
  return React.useContext(ThemeContext);
}
