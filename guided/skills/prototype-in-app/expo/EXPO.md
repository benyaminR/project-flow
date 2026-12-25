# Expo and React Native

## The copy

```sh
git clone --no-hardlinks <repo> <copy> && cd <copy> && git remote remove origin
cp -cR <repo>/node_modules node_modules     # instant on a Mac; npm ci when the repo has none
```

Add what a native look needs with `npx expo install`, so the versions fit the SDK: `expo-symbols` (SF
Symbols), `expo-glass-effect`, `expo-linear-gradient`, `expo-haptics`. All are in Expo Go.

**Expo Go first.** It needs no native build. Only an app with native modules of its own needs a development
build, which takes minutes: say so before starting one.

**No app yet:** `npx create-expo-app@latest <name>-prototype --template blank-typescript@sdk-<version>`. No router is
needed: `readChoice().screen` says where the user is (`home`, `play/<id>`), one small `nav.ts` changes it with
`choose({ screen })` and remembers the way back, and the host mounts the screen. Pass the bar `screens`, and add
`&screen=<key>` to any link below. Keep the bar outside the part that remounts, or its panel closes on each choice.

## The prototype's files

In `src/prototype/` of the app (or `prototype/` where it has no `src`):

| File | |
| --- | --- |
| `prototype-state.ts`, `prototype-theme.ts`, `prototype-bar.tsx` | copied from this folder, as they are |
| `themes.ts` | `themes`: three `Theme`s for each direction, by its key; and the type `Colors`, from the app's theme file |
| `prototype-host.tsx` | lists the directions and states, and mounts the chosen one under the bar |
| `use-<screen>.ts` | the one hook that loads the screen's data from the seam, for every direction |
| `<direction>.tsx` | one per direction |

The host calls `useTheme()` and remounts on each flip (`key={variant + theme?.key + state}`), so every direction
starts fresh. The route of the
screen renders the host. The fake seam reads `readChoice().state` to answer slowly, with nothing, or with an error.

Where the app keeps a session, start it with one, so it opens on the screen.

### Colours the whole app follows

A style sheet is built once, when its file loads, so on its own it keeps the first theme. In the copy:

1. In the app's theme file, rename its colours to `own` and export
   `colors: Colors = followTheme((theme) => theme?.colors ?? own)`. Current then keeps the app's own.
2. In **every** file of the app, by script, turn `StyleSheet.create({ … })` into
   `followTheme(() => StyleSheet.create({ … }))`.
3. Do the same to every other list or object outside a component that reads `colors`: `followTheme(() => [ … ])`.
   They are easy to miss, chart colours above all. Open each other screen in a light theme to find them.
4. Where the app sets the status bar, follow `useTheme()?.isDark`, and give a `GlassView` its `colorScheme`.

## First look: the browser

The same code runs in a browser, where a look takes a second and every direction fits side by side. In the
copy only: `npx expo install react-dom react-native-web @expo/metro-runtime`, add `"web"` to `platforms` in
`app.json`, start the server, and copy `compare.html` into the app's `public/`:

- One direction: `http://localhost:<port>/?variant=<key>&state=<key>&bar=0`, at 402 × 874. A theme goes behind the direction: `variant=<key>:<theme>`.
- All of them, live: `/compare.html?variants=current,<key>,<key>,<key>&states=ready,over,empty,loading,error`.
- One direction's themes: `/compare.html?variants=<key>:<theme>,<key>:<theme>,<key>:<theme>&states=…`.

Get layout, words, numbers, states and actions right here. It is **not the design's proof**: glass, SF
Symbols, SF Rounded, haptics, the safe areas and scrolling feel are only right on the simulator.

## Second look: the simulator

**One of your own.** Another session may be using the ones that exist, so create one and name it in every
command, never `booted`:

```sh
xcrun simctl create "Prototype <app>" "iPhone 17 Pro"
EXPO_NO_TELEMETRY=1 npx expo start --port <a free port>
```

Expo Go for this SDK is in `~/.expo/ios-simulator-app-cache` once any project has used it: `xcrun simctl
install <udid> <that .app>`. The first link asks "Open in Expo Go?" once: accept it before taking pictures.
When the user has to allow you the simulator and hasn't, leave it alone, and say that the simulator look is
still open.

**The user tries it here too**, so open its window for them: Xcode 27 and later show simulators in Device Hub
(`open "$(xcode-select -p)/../Applications/DeviceHub.app"`), earlier ones in Simulator (`open -a Simulator`).
Hand over the link with `bar=1` as a command they can run, since it opens the app on the right screen.

`shoot.sh` opens one direction in one state by its link, without the bar, and photographs it:

```sh
sh shoot.sh <udid> <port> <variant> <state> <out.png>
```

The link is `exp://127.0.0.1:<port>/--/?variant=<key>&state=<key>&bar=0`. On the phone the bar returns by
itself after 12 seconds; `bar=1` shows it at once. Expo Go's own blue gear isn't part of the design: tell the user.

## What goes wrong

- **Glass** is invisible where it doesn't exist (before iOS 26, Android, web): give it a solid colour unless
  `isLiquidGlassAvailable()`.
- **`flexWrap` with `flex: 1`** leaves gaps between the rows: lay a grid out as rows.
- **`ui-rounded`** is iOS only: elsewhere name a fallback, or numbers turn into a serif.
- **SF Symbols** need a Material name for `android` and `web`, or the icon is empty.
