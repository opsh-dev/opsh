import React from 'react';
import {
  DEFAULT_THEME_ID,
  themeFor,
  type ThemeId,
  type ThemeTokens,
} from '../theme.js';

const ThemeContext = React.createContext<ThemeTokens>(themeFor(DEFAULT_THEME_ID));

/** Provide the active token set to every panel through React context. */
export function ThemeProvider(props: {
  theme: ThemeId;
  children: React.ReactNode;
}): React.ReactNode {
  const tokens = React.useMemo(() => themeFor(props.theme), [props.theme]);
  return <ThemeContext.Provider value={tokens}>{props.children}</ThemeContext.Provider>;
}

/** Read the active tokens. Context changes re-render consumers, including memoized panels. */
export function useTheme(): ThemeTokens {
  return React.useContext(ThemeContext);
}
