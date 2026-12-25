// The colors of the chosen direction, for the whole app: the app's own theme file and every style sheet follow them.
import { chooseTheme, readChoice, useChoice } from "./prototype-state";
import { themes, type Colors } from "./themes";

export interface Theme {
  key: string;
  name: string;
  isDark: boolean;
  /** Its ground and its accent, for the switcher. */
  swatch: readonly [ground: string, accent: string];
  colors: Colors;
}

/** The themes of a direction; none for Current, which keeps the app's own colors. */
export const listThemes = (variant: string): readonly Theme[] => themes[variant] ?? [];

export function readTheme(): Theme | undefined {
  const { variant, themeOf } = readChoice();
  const own = listThemes(variant);
  return own.find(({ key }) => key === themeOf[variant]) ?? own[0];
}

export function useTheme(): Theme | undefined {
  useChoice();
  return readTheme();
}

/** Goes to the next theme of the direction on screen. */
export function flipTheme(): void {
  const { variant } = readChoice();
  const own = listThemes(variant);
  const next = own[(own.findIndex(({ key }) => key === readTheme()?.key) + 1) % own.length];
  if (next) chooseTheme(variant, next.key);
}

/**
 * An object made from the colors, made again for each theme. A style sheet is built once, when its file loads, so
 * without this it would keep the first theme's colors: `const styles = followTheme(() => StyleSheet.create({ … }))`.
 */
export function followTheme<T extends object>(make: (theme: Theme | undefined) => T): T {
  const made = new Map<Theme | undefined, T>();
  const read = () => {
    const theme = readTheme();
    if (!made.has(theme)) made.set(theme, make(theme));
    return made.get(theme)!;
  };
  // `has` as well as `get`: a list's `map` skips every item it is told isn't there.
  return new Proxy({} as T, { get: (_, key) => Reflect.get(read(), key), has: (_, key) => Reflect.has(read(), key) });
}
