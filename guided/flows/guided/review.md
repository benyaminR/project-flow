Review the work on issue #{{item.id}} with the `mattpocock-skills:code-review` skill, then **fix what it finds yourself**.

- **Fixed point**: `{{run.branch}}`.
- **Spec**: the issue below, spec #{{publish.output.spec}}, and the design of each screen the issue touches, which
  `{{run.home}}/design.json` names. The design decides which parts are on a screen and in which words, also where the issue
  doesn't mention them; a part that another issue builds is no finding. How it looks is tested later.
- **Standards**: also the repo's naming rules and glossary, such as `naming.md` and `GLOSSARY.md`.

Leave a finding only when its fix would make the code worse.

If this is not empty, the checks failed after your last run, whose edits are still here. Fix that first:

```
{{last_failure}}
```

## The report of the session that built it

{{implement.output}}

## Issue #{{item.id}}: {{item.title}}

{{item.body}}

Read it with `gh issue view {{item.id}}` too: where its text there differs, the text on GitHub counts.

## What to return

What you fixed, and each finding you left, with why.
