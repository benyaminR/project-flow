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
- those of a design they gave with what they started from or an answer: keep it in `{{run.home}}/designs/attached/`,
  with `"from": "attached"`. Save what a link shows as a picture or a page. One you can't open, such as behind a login,
  is the one thing to ask about: ask for a picture of it.

## How the app looks today

**A design that doesn't look like this app is no use.** Before you draw, read the app's screens in the repo, first those
nearest to the ones that change: colours, fonts, spacing, components, icons, navigation and words. When there is no app
yet, the design sets the look, as an iPhone app made with Expo can have it.

## Which way

1. **Something was attached at the start**: don't ask anything. Match it to the screens it shows, and draw each other
   screen **to match it**, in `{{run.home}}/designs/drawn/`, with `"from": "drawn"`. The user approves them with the plan.
2. **The run started from a spec issue** (`from` above is `spec`): don't ask either. Draw **one suggested version** of
   the screens not covered, with `"from": "suggested"`, showing what the spec and its issues say is on each: the run
   doesn't change them. If the spec has a design of its own, in its body or as a link, copy it into
   `{{run.home}}/designs/attached/`, and draw the other screens to match it.
3. **Otherwise, ask** one round with one question for all the screens not covered, naming them:
   - **Make some**: you make three versions, and the user picks one. Recommend this, unless the change on screen is so
     small that a design adds nothing.
   - **Attach a design**: the user attaches their own, to their answer.
   - **Not needed**, with exactly this explanation: "The agents that build it decide how it looks, and the tester can't
     check it against a design."

Every page you draw is a clickable web page at the size of the device: plain HTML, CSS and a little JavaScript, no build
step, opening from the file alone, with made-up data. Tapping through the screens works as it will in the app. **Each
screen's page shows that screen as soon as it opens**: the agents that build it look at it as a picture.

### Make some

1. Make **three versions**, each covering **every screen not covered** and **everything that was settled**. Each looks
   like the app today, and they **differ in how they solve the screen** (layout, what comes first, how much is shown),
   not only in colour; without an app yet, they may differ in style too.
2. Keep them in `{{run.home}}/designs/round-<n>/<a|b|c>/`, with an `index.html` that leads to each screen.
3. Ask the user to pick one: one option per version (`A`, `B`, `C`), each saying in a sentence how it differs, with your
   recommendation and why. Attach each version's `index.html` **by its full path**. List what a version adds that nobody
   settled, such as a new button, as `decided`.
4. If they say what to change instead, make another three from what they said, under the next `round-<n>`. **Earlier
   rounds stay**: never overwrite one, attach its versions too, and the user may still pick one by its round and letter.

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
    { "id": "orders", "title": "Orders", "file": "{{run.home}}/designs/round-2/b/orders.html", "from": "picked" },
    { "id": "receipt", "title": "Receipt", "file": null, "from": "agents" }
  ]
}
```

- `file` is the full path, in the run home, of the page or picture that shows this screen, or `null` when the agents
  decide how it looks.
- `from` is `picked`, `attached`, `drawn`, `suggested`, or `agents`.

## What to return

For the session that writes the spec and its issues, which never sees your rounds:

- each screen by its `id`, with **every part on it, from top to bottom**, in the design's words, and what tapping each
  part does; `the agents decide` for a screen left to them;
- the small things you decided, as the user kept or changed them, and anything else they said.

Or, in one sentence, that no screen changes. Then finish as your instructions say.
