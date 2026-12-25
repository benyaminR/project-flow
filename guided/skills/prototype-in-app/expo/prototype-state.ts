// What the switcher shows right now, and the colors that go with it. In memory only.
import { useSyncExternalStore } from "react";
import { themes, type Colors } from "./themes";

export interface Theme {
  key: string;
  name: string;
  isDark: boolean;
  /** Its ground and its accent, for the switcher. */
  swatch: readonly [ground: string, accent: string];
  colors: Colors;
}

export interface PrototypeChoice {
  variant: string;
  /** A theme of this direction; its first one when the direction has none of that name. */
  theme: string;
  state: string;
  /** Where in the prototype, when it has several screens of its own. It stays on a flip, to compare like with like. */
  screen: string;
}

let choice: PrototypeChoice = { variant: "current", theme: "", state: "ready", screen: "home" };
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const readChoice = (): PrototypeChoice => choice;
export const useChoice = (): PrototypeChoice => useSyncExternalStore(subscribe, readChoice, readChoice);
export function choose(change: Partial<PrototypeChoice>): void {
  choice = { ...choice, ...change };
  listeners.forEach((listener) => listener());
}

/** The themes of a direction; none for Current, which keeps the app's own colors. */
export const listThemes = (variant: string): readonly Theme[] => themes[variant] ?? [];

export function readTheme(): Theme | undefined {
  const own = listThemes(choice.variant);
  return own.find(({ key }) => key === choice.theme) ?? own[0];
}

export function useTheme(): Theme | undefined {
  useChoice();
  return readTheme();
}

/** Goes to the next theme of the direction on screen. */
export function flipTheme(): void {
  const own = listThemes(choice.variant);
  const next = own[(own.findIndex(({ key }) => key === readTheme()?.key) + 1) % own.length];
  if (next) choose({ theme: next.key });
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
