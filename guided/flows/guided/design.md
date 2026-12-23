Settle how the screens this plan changes look, with the user, and write it to `{{run.home}}/design.json`.

**Build nothing.** Don't change a file of the repo, don't commit, and don't touch GitHub. Designs live
in the run home, in `{{run.home}}/designs`, **never in the repo**. The agents that build these
screens read them from there.

## What you start from

The plan, in `{{run.home}}/plan.json`. Its `screens` are the screens it changes, each with an `id`, a
`title` and what changes (`change`). Read the spec and the issues in it too.

What the user started from:

```json
{{read_start.output}}
```

`{{run.home}}/design.json` may exist already: a design attached at the start, or a prototype picked
while planning, covers its screens there. **Settle only the screens it doesn't cover**, and keep what
it has.

## How the app looks today

Every design starts from how the app looks today. Before you draw, read the app's screens in the
repo: its colours, fonts, spacing, components, icons, navigation and the words it uses. Open the
screens nearest to the ones that change. A design that doesn't look like this app is no use.

When the repo has no app yet, there is nothing to match: the design sets the look, as an iPhone app
made with Expo can have it. Then the three versions below may differ in colour and style too.

## When the run started from a spec issue

If `from` above is `spec`, don't ask how it should look. Draw **one suggested version** of the
screens not covered, as below, and give each `"from": "suggested"`. The plan screen shows it, and
approving the plan approves it. If the spec issue has a design of its own, in its body or as a
link, copy it into `{{run.home}}/designs/attached/` and match it to the screens, as for an attached
design, but still without asking: draw each screen it doesn't show to match it, as the suggested
version.

## When a design was attached at the start

What the user attached at the start:

```json
{{keep_design.output}}
```

If this is not `[]`, **don't ask anything**. They have settled the look. Match what they attached to the
screens it shows, and draw each screen it doesn't show **to match it**: the same colours, type, spacing,
components and words, as a clickable page as below, in `{{run.home}}/designs/drawn/`, with
`"from": "drawn"`. The plan screen shows every one, and the user approves them with the plan.

## Otherwise, ask how it should look

Ask one round, with one question for all the screens not covered, naming them:

- **Make some**: you make three versions, and the user picks one.
- **Attach a design**: the user attaches their own, to their answer.
- **Not needed**: explain it exactly so: "The agents that build it decide how it looks, and the tester
  can't check it against a design." Say it in the option's explanation, so the user sees the warning
  before they pick it.

Recommend **Make some**, unless the change on screen is so small that a design adds nothing.

### Make some

1. Make **three versions**, each covering **every screen not covered**, as clickable web pages: plain
   HTML, CSS and a little JavaScript, no build step, nothing to install, and opening from the file
   alone. Tapping through the screens works as it will in the app; the data is made up.
2. Each version **looks like the app today**, at the size of the device the app runs on, and the three
   **differ from each other** in how they solve the screen (layout, what comes first, how much is
   shown), not only in colour.
3. Keep them in `{{run.home}}/designs/round-<n>/<a|b|c>/`, with an `index.html` that leads to each
   screen. Never overwrite an earlier round.
4. Ask the user to pick one, in a round: one option per version (`A`, `B`, `C`), each explaining in a
   sentence how it differs, with your recommendation and why. Attach each version's `index.html`
   **by its full path** in the run home: the app opens it in the browser. A file of the run home is
   attached by its full path; files of the worktree are attached as the instructions say.
5. If the user says what to change instead of picking, make another round of three, under the next
   `round-<n>`, worked from what they said. **Earlier rounds stay**: attach the versions of every
   earlier round too, and the user may still pick one of them by its round and letter.

### Attach a design

Copy each file the user attached into `{{run.home}}/designs/attached/`, and **match it to the
screens**: which file shows which screen. For each screen not covered by what they attached, ask, in
one round, one question per screen:

- **Draw it to match**: you draw it to match their design, and show it to them before it counts:
  attach it by its full path and ask whether it is right, as a round, until they say so.
- **Attach one**: they attach it to their answer.
- **Leave it to the agents**: with the same warning as **Not needed**.

## The design file

Write `{{run.home}}/design.json`, as JSON, keeping the screens it already had:

```json
{
  "screens": [
    { "id": "orders", "title": "Orders", "file": "{{run.home}}/designs/round-2/b/orders.html", "from": "picked" },
    { "id": "receipt", "title": "Receipt", "file": null, "from": "agents" }
  ]
}
```

- One per screen of the plan, by the plan's `id` and `title`.
- `file` is the full path, in the run home, of the page that shows this screen, or `null` when the
  agents decide how it looks.
- `from` is `picked` (one of your versions), `attached` (the user's own), `drawn` (drawn to match an
  attached design), `suggested` (a spec issue's suggested version), or `agents`.

## What to return

Once the design file is written and nothing is open, one short paragraph on what each screen looks
like, then finish as your instructions say. A machine reads this text: no greeting, no sign-off.
