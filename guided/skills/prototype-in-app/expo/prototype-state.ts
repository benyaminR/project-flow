// Which direction, colors, screen and data state the prototype shows. In memory only; a link can set it.
import { useSyncExternalStore } from "react";
import { Platform } from "react-native";

export interface PrototypeChoice {
  variant: string;
  /** The theme chosen for each direction, so flipping away and back keeps it. */
  themeOf: Readonly<Record<string, string>>;
  state: string;
  /** Where in the prototype, when it has several screens of its own. It stays on a flip, to compare like with like. */
  screen: string;
  /** Whether the switcher shows; pictures are taken without it. */
  bar: boolean;
}

let choice: PrototypeChoice = { variant: "current", themeOf: {}, state: "ready", screen: "home", bar: true };
const listeners = new Set<() => void>();

export function readChoice(): PrototypeChoice {
  return choice;
}

export function choose(change: Partial<PrototypeChoice>): void {
  choice = { ...choice, ...change };
  listeners.forEach((listener) => listener());
}

export function chooseTheme(variant: string, theme: string): void {
  choose({ variant, themeOf: { ...choice.themeOf, [variant]: theme } });
}

/** How long a phone hides the switcher for a picture. It then returns, or the user would have no way to flip. */
const hiddenFor = 12_000;
let returning: ReturnType<typeof setTimeout> | undefined;

/** Takes the choice from a link such as `exp://127.0.0.1:8090/--/?variant=a:dark&state=empty&bar=0`; `:dark` is a's theme. */
export function chooseFromLink(url: string | null | undefined): void {
  const query = url?.split("?")[1];
  if (!query) return;
  const given = Object.fromEntries(query.split("&").map((part) => part.split("=").map(decodeURIComponent)));
  const [variant, theme] = (given.variant ?? "").split(":");
  if (variant && theme) chooseTheme(variant, theme);
  choose({
    ...(variant && { variant }),
    ...(given.state && { state: given.state }),
    ...(given.screen && { screen: given.screen }),
    ...(given.bar && { bar: given.bar !== "0" }),
  });
  clearTimeout(returning);
  // In the browser it stays hidden: the comparison page shows the directions without it.
  if (!choice.bar && Platform.OS !== "web") returning = setTimeout(() => choose({ bar: true }), hiddenFor);
}

export function useChoice(): PrototypeChoice {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readChoice,
    readChoice,
  );
}
