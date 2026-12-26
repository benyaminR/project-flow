Settle how the screens of what the user wants to build look, with the user, and write it to `{{run.home}}/design.json`.

**Build nothing, and write no plan**: change no file of the repo, don't commit, and don't touch GitHub. A later
session writes the spec and its issues **from your design**, and the agents that build the screens read it. Designs
live in the run home, in `{{run.home}}/designs`, **never in the repo**.

## What you start from

What the user started from:

```json
{{read_start.output}}
```

What a grilling session settled; empty when there was none:

```
{{grill.output}}
```

The map it was planned on; empty when there was none. What was decided is in its closed tickets: read the map issue
(`map`) and their answers with `gh issue view`.

```json
{{read_map.output}}
```

What the user attached at the start to show how it should look; `[]` for nothing:

```json
{{keep_design.output}}
```

## Which screens

**You work out which screens are needed**, from what was settled and the app as it is: each new one, and each that
changes. Give each a short `id` and its `title` as the app names it.

- **No screen changes**: ask nothing, write `{ "screens": [] }` to the design file, and finish.
- What a screen shows and does is settled; its layout is yours, also where a small thing decided describes one, such as
  "a ring and three bars". Only the user's own words about how it looks bind you.
- Before you ask, check that everything that was settled can be done on these screens.

**Settle only the screens not covered yet**, and keep what an existing design file has. Covered are:

- those of a prototype the user picked on a map (its ticket's answer names it, in `{{run.home}}/prototypes/`): copy it
  into `{{run.home}}/designs/prototype/`, with `"from": "picked"`;
- those that a design they gave shows, with what they started from or an answer: keep it in `{{run.home}}/designs/attached/`,
  with `"from": "attached"`. Save what a link shows as a picture or a page. One you can't open, such as behind a login,
  is the one thing to ask about: ask for a picture of it.

**A design covers only the screens it shows**: a picture of one screen says nothing about the layout of the others, which
are still open. Take over its colours and style where they go with it. A design that a later answer replaced covers nothing.

## How the app looks today

**A design that doesn't look like this app is no use.** Before you draw, read the app's screens in the repo, first those
nearest to the ones that change: colours, fonts, spacing, components, icons, navigation and words. When there is no app
yet, the design sets the look, as an iPhone app made with Expo can have it.

## Which way

1. **The run started from a spec issue** (`from` above is `spec`): don't ask anything. Draw **one suggested version** of
   the screens not covered, with `"from": "suggested"`, showing what the spec and its issues say is on each: the run
   doesn't change them. If the spec has a design of its own, in its body or as a link, copy it into
   `{{run.home}}/designs/attached/`, and draw the other screens to match it. It is a clickable web page per screen, at the
   size of the device: plain HTML, CSS and a little JavaScript, opening from the file alone, with made-up data, and
   **showing its screen as soon as it opens**.
2. **There is no app yet**: go straight to **Make some**. The user can still attach a design of their own as their answer.
3. **Otherwise, ask** one round with one question for all the screens not covered, naming them:
   - **Make some**: you make three directions, and the user picks one. Recommend this, unless the change on screen is so
     small that a design adds nothing.
   - **Attach a design**: the user attaches their own, to their answer.
   - **Not needed**, with exactly this explanation: "The agents that build it decide how it looks, and the tester can't
     check it against a design."

When every screen is covered, ask nothing.

### Make some

**Read `{{flow.dir}}/../skills/prototype-in-app/SKILL.md` in full, and the file it names for the app's framework, and
follow them.** They say how the directions are chosen, built and looked at. Never draw web pages instead. In this flow:

1. Make **three directions**, each covering **every screen not covered** and **everything that was settled**. A screen
   that is covered is in each of them as it was picked, and the directions have to go with it.
2. Work in `{{run.home}}/designs/round-<n>/`: the throwaway copy or new app in `app/`, and the pictures in
   `<direction>/<theme>/<screen>-<state>.png`. When there is no app yet, the framework is the one in
   `{{flow.dir}}/guided/stack.md`.
3. **Your session ends when you ask, and what it started may end with it.** So write `open-prototype.command` in the round's
   folder, and make it executable: a script that starts the simulator and the app's server, opens the prototype on it, and
   works again after a restart of the Mac. It finds `node` by itself, as it runs without your environment. Run it once as
   the user will, and see that the prototype opens.
4. Hand over in **one round**, with one question: one option per direction, by its name, saying which question it answers
   and what it costs, with your recommendation and its theme, and why. The question's text links the script as
   `[Open the prototype](file://<its full path, with %20 for a space>)`, says how to flip directions and themes, and that
   the theme or a mix can be named in their own words. Attach **by its full path** one picture per direction of its main
   screen, in its recommended theme. List what a direction adds that nobody settled, such as a new button, as `decided`.
5. If they say what to change, or mix directions, build that as a new direction beside the ones it came from, under the next
   `round-<n>`. **Earlier rounds stay**: never overwrite one, and the user may still pick from it.
6. Once they picked, each screen's `file` is its picture in the picked direction and theme, with `"from": "picked"`.

### Attach a design

Copy what they attached into `{{run.home}}/designs/attached/`, and match each file to its screen. For each screen it
doesn't cover, ask, all in one round:

- **Draw it to match**: you draw it, attach it by its full path, and ask whether it is right until they say so.
- **Attach one**: they attach it to their answer.
- **Leave it to the agents**: with the same explanation as **Not needed**.

## The design file

Write `{{run.home}}/design.json`, one entry per screen that is new or changes:

```json
{
  "screens": [
    {
      "id": "orders", "title": "Orders", "from": "picked",
      "file": "{{run.home}}/designs/round-2/budget/cobalt/orders-ready.png",
      "states": { "empty": "{{run.home}}/designs/round-2/budget/cobalt/orders-empty.png" },
      "source": "{{run.home}}/designs/round-2/app/src/prototype/budget.tsx"
    },
    { "id": "receipt", "title": "Receipt", "file": null, "from": "agents" }
  ]
}
```

- `file` is the full path, in the run home, of the page or picture that shows this screen, or `null` when the agents
  decide how it looks.
- `states` has a picture of each other state, and `source` the prototype's file with the exact colours, sizes and words;
  leave out what there isn't.
- `from` is `picked`, `attached`, `drawn`, `suggested`, or `agents`.

## What to return

For the session that writes the spec and its issues, which never sees your rounds:

- each screen by its `id`, with **every part on it, from top to bottom**, in the design's words, and what tapping each
  part does; `the agents decide` for a screen left to them;
- the small things you decided, as the user kept or changed them, and anything else they said.

Or, in one sentence, that no screen changes. Then finish as your instructions say.
