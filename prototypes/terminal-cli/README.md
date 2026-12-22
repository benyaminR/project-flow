# PROTOTYPE: how does a run look in the terminal?

Throwaway. Answers [How does a run look in the terminal?](https://github.com/benyaminR/project-flow/issues/13), which feeds [What does the terminal show?](https://github.com/benyaminR/project-flow/issues/12). Not project-flow code.

**Superseded.** The app replaced the terminal as the place to follow runs ([#88](https://github.com/benyaminR/project-flow/issues/88)): the grid, `--plain`, `status`, `logs` and `runs` are gone, and `start` prints plain event lines. Kept for reference only.

**Verdict at the time: variant B (item × node grid)** was the live `start` view, and `status` printed the same grid. See the [resolution](https://github.com/benyaminR/project-flow/issues/13). The other variants are kept for reference.

A fake Stone run (5 items, the flow sketched in issue 7) is simulated in memory. No disk, no Claude, no git.

```bash
node prototypes/terminal-cli/pf-prototype.mjs
```

- `←` / `→` switch the live `start` view between 4 variants: **A** flow diagram, **B** item × node grid, **C** plain stream (no redraw, what nohup/tmux/CI sees), **D** item list + live agent feed (`↑`/`↓` picks the item).
- `1`–`7` switch screens: start, status, runs, logs (`i` cycles `--item`), approval, exit summaries, dry run.
- `a` approve / `r` reject the waiting approval, `s` stop (Ctrl-C), `R` resume, `c` cycle scenario (happy, quarantine, usage-limit), `n` restart, `space` pause, `+`/`-` speed, `q` quit.

Print one screen without the player:

```bash
node prototypes/terminal-cli/pf-prototype.mjs print start --variant B --at 15m
```

Screens: `start status runs logs approval exits dryrun`. Flags: `--variant A|B|C|D`, `--at 15m`, `--scenario happy|quarantine|usage-limit`, `--item 504`.
