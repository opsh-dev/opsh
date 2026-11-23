import React from 'react';
import {
  DEFAULT_THEME_ID,
  themeModelFor,
  type Mode,
  type ResolvedTheme,
  type SurfaceName,
} from '../theme.js';

const ThemeContext = React.createContext<ResolvedTheme>(themeModelFor(DEFAULT_THEME_ID));

/** Provide the active v2 theme to every panel through React context. */
export function ThemeProvider(props: {
  theme: string;
  mode?: Mode;
  /** Registry revision so terminal-derived system themes repaint. */
  revision?: number;
  children: React.ReactNode;
}): React.ReactNode {
  const theme = React.useMemo(
    () => themeModelFor(props.theme, props.mode),
    [props.theme, props.mode, props.revision],
  );
  return <ThemeContext.Provider value={theme}>{props.children}</ThemeContext.Provider>;
}

/** Switch to a resolved surface, such as a dialog or its footer. */
export function ThemeSurfaceProvider(props: {
  surface: SurfaceName;
  children: React.ReactNode;
}): React.ReactNode {
  const theme = React.useContext(ThemeContext);
  const surface = React.useMemo(() => theme.surface(props.surface), [theme, props.surface]);
  return <ThemeContext.Provider value={surface}>{props.children}</ThemeContext.Provider>;
}

/** Read the active v2 tokens. Context changes re-render every consumer. */
export function useTheme(): ResolvedTheme {
  return React.useContext(ThemeContext);
}
