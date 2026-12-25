---
name: prototype-in-app
description: Prototype how a screen should look and feel inside the app itself, in its own framework, as three directions the user flips between on the device. Use when a screen's design is open, for a new screen or a redesign, or when the user asks for design options, variants or directions.
---

# Prototype in the app

Three **directions** for one screen, running in the real app on the device it is made for, behind one
switcher that is the same in every project. The user flips between them, picks one or mixes them, and the
rest is thrown away.

A direction is a different answer to **what this screen is for**. "What can I still eat?" and "what did I
eat?" are two directions; the same cards in another colour are one. Colour is its own choice: each direction comes
in three **themes**, flipped in the same switcher.

## 1. Read the app

Find out, from the code:

- **The framework**, and its file here: Expo or React Native → [`expo/EXPO.md`](expo/EXPO.md), which says how to
  run, fake and photograph it. For another framework, do the same steps with its own means: the app's own
  dev server and router for web, `#Preview`s and a debug scene for SwiftUI.
- **The look**: the theme file, the shared components, the words. Directions keep the words and what the colours
  mean. The colours themselves stay with Current: an accent every direction inherits makes them look like one.
- **The data**: every function the screen loads from, what it returns, and what the user can do there.
- **The seam**: the one file all data comes through, usually an API client.

**No app yet, only an idea?** Then there is no Current, and a direction is a small app instead of a screen:

- Start from the framework's own blank template, outside every repo, in place of the copy in step 2.
- List what the idea says the user can do. Every direction reaches all of it, and differs in what it opens on and
  in its main screens. Plain forms may be shared.
- Write the seam as the idea describes the data. What a prototype can't do, such as listening through the
  microphone, is made up behind one hook, and you say so when you hand over. Its refusal is a state of its own.
- Directions differ in type as well as structure.
- Give the switcher the list of screens, so that a flip stays on the same screen, and look at each screen in step 5.

Done when you can name the seam and every action the screen offers today.

## 2. Make the copy

Work in a **throwaway copy** of the repo, outside it, with its remote removed. The copy is yours to change,
so nothing has to be hidden behind a flag or reverted later, and nothing can be merged by accident.

**Fake the seam and nothing above it.** Replace that one file with one that has the same exports and keeps
its data in memory, using the app's own calculations. The whole app then runs without a backend: its other
screens open, adding something really adds it, and **Current** is the real screen, not a drawing of it.
Fill it with a believable, slightly messy day: long names, odd numbers, something missing.

Done when the app runs from the copy and Current works from end to end.

## 3. Choose the directions

Write them down before building, one line each:

> **Name**: the question it answers · what comes first · what it costs

Name them for the idea (`Budget`, `Timeline`), so the user can say "Budget with the header of Timeline".
Each has a different first thing to look at **and** a different structure. If two would survive swapping
their colours, replace one.

Then three themes for each, named for what they look like (`Pistachio`, `Cobalt`):

- **A theme is a whole palette**: ground, cards, lines, text, accent, the data's colours, good and bad. A new
  accent on the same ground is not a theme.
- **Within a direction** they differ in ground, not just hue: at least one light and one dark.
- **Across all of them** no accent comes back, and none is the app's own. Write the accents in one list and look:
  neighbours on the colour wheel, or half of them warm, means choosing again. Check the data's colours and
  `bad` too, where the old accent creeps back in.
- **It fits the direction's idea**: one huge number can stand on a strong ground, a dense screen wants a quiet one.
- Text and its ground reach a contrast of 4.5, in every theme. Calculate it, for the coloured text as well.

When the user or the brand has fixed the colours, use those, and make the themes three ways of using them.

## 4. Build them

One file per direction, sharing the data and no layout. Colours come only from
the theme, never written in the file. Each has:

- **Everything the screen does today**: the same actions, working. What a direction moves away must be
  reachable in one tap.
- **Every state**: `ready`, `empty`, `loading`, `error`, and the state that breaks this screen in
  particular, such as over the target or a very long list. An empty state says what to do next.
- **The platform's own feel**: its icons, materials, type scale, touch sizes, haptics and spring motion.
  Emoji as icons, a card around everything and grey text on grey are the signs of a screen nobody
  designed.
- **Its three themes**, which the app's other screens follow too, so a tap doesn't lead back into the old colours.
- **One moment worth remembering**, and quiet everywhere else.

Mount them and Current behind the switcher from the framework's folder, copied as it is. It belongs to the
tool, not the design: leave its look and place alone.

## 5. Look at every one

Photograph each direction in each state and theme, and scroll to its end. **Open every picture** and compare it with
Current: text cut off or wrapping badly, something under the switcher, the notch or the home bar, numbers that
don't add up, contrast. Then tap through each action once. Fix and photograph again.

Done when you have looked at a picture of every direction in every state and theme after its last change, and the
console has no error of yours.

## 6. Hand it over

Leave it running. Show the pictures of `ready` side by side with Current, then:

| Direction | The question it answers | Best when | What it costs |
| --- | --- | --- | --- |

Show each direction's themes side by side as well. Then your recommendation with its reason, for the direction
and for its theme, how to flip both, and one question: which one, in which colours, or which mix. **Stop
there**: the choice is the user's.

- **A mix or a change**: build it as a new direction beside the ones it came from, so they can be compared.
- **A choice**: keep its pictures, one per state, as the design the build is checked against, and its file
  and its theme as the reference to build from. The real screen is written anew by the repo's rules, with tests.
