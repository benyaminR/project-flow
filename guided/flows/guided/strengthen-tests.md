Write the tests that are missing on `{{run.branch}}`: mutation testing found mistakes that no test notices.

Mutation testing puts one small mistake into the code at a time, a mutant, and runs the tests. A mutant that
**survives** is a mistake the tests would let through. Too few were noticed, so the repo's bar is not met. The
scores and the mutants that survived are in `{{run.home}}/weak-tests.md`. Read it first.

- **Start where a real mistake would hurt most**: money, someone else's data, a wrong number, a lost entry.
- Read the line of each mutant and say what a user would see if that mistake were real. Test **that**, through
  the seam its neighbours are tested at, as `CLAUDE.md` says. One good test often stops several mutants.
- An assertion is on what comes out, never on how the code does it.
- A mutant that changes nothing anyone could see is equal to the code: leave it.
- Code that no behaviour needs is best taken out, and its mutants go with it.
- **The bar, and what is left out of the count, stay as they are**: change no setting of the mutation testing.
  The one exception is when the file says it could not run at all: then make it run, as
  `.nvmrc`, `package.json` and its settings mean it to.
- A test that finds a real bug stays, and you fix the bug.

Change no other behaviour. `npm run mutation` runs it again; run it for one workspace with `-w` while you
work. Run the tests you wrote, by name. After you exit, the orchestrator runs the full gate and then the
mutation testing again; if one is red, you are sent back here with what failed:

```
{{last_failure}}
```

## What to return

Which behaviour is tested now that was not, and what you left and why. A machine reads this text: no
greeting, no sign-off.
