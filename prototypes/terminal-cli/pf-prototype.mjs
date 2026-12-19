#!/usr/bin/env node
// PROTOTYPE, throw away. Not project-flow code.
// Question: "How does a run look in the terminal?"
// (https://github.com/benyaminR/project-flow/issues/13, feeds #12 "What does the terminal show?")
//
// A fake Stone run (5 items, the flow sketched in #7) is simulated in memory. Nothing is
// written to disk, no Claude, no git. The live `start` view comes in 4 structurally different
// variants (←/→ to switch); the other screens (status, runs, logs, approval, exit summaries,
// dry run) have one take each, to react to.
//
//   node prototypes/terminal-cli/pf-prototype.mjs                 interactive player
//   node prototypes/terminal-cli/pf-prototype.mjs print <screen>  print one screen and exit
//        screens: start status runs logs approval exits dryrun
//        flags:   --variant A|B|C|D  --at 15m  --scenario happy|quarantine|usage-limit  --item 504

// ───────────────────────────── fake flow ─────────────────────────────

const RUN = 'stone-spec-412';
const HOME = `~/.project-flow/stone/${RUN}`;
const CMD = 'project-flow';
const CONCURRENCY = 3;

const ITEMS = [
  { id: '501', title: 'Auth schema', deps: [], area: 'auth', file: 'schema' },
  { id: '502', title: 'Session store', deps: ['501'], area: 'session', file: 'store' },
  { id: '503', title: 'Login form', deps: ['502'], ui: true, area: 'auth', file: 'LoginForm' },
  { id: '504', title: 'Rate limiter', deps: [], area: 'rate-limit', file: 'window' },
  { id: '505', title: 'Audit log', deps: ['501'], area: 'audit', file: 'log' },
];

const GATES = { unit: ['typecheck', 'lint', 'unit'], full: ['typecheck', 'lint', 'unit', 'e2e'] };

const BODY = [
  { id: 'install', type: 'shell', dur: 18, run: 'npm ci' },
  { id: 'implement', type: 'agent', dur: 170, max_runs: 3 },
  { id: 'unit_gate', type: 'gate', gate: 'unit', dur: 35, retry_from: 'implement' },
  { id: 'review', type: 'agent', dur: 80 },
  { id: 'review_gate', type: 'gate', gate: 'unit', dur: 35, retry_from: 'implement' },
  { id: 'ui_signoff', type: 'approval', when: 'item.ui', retry_from: 'implement' },
  { id: 'merge', type: 'merge', dur: 4, lock: 'merge', on_failure: ['conflict'], retry_from: 'implement' },
  { id: 'reinstall', type: 'shell', dur: 18, run: 'npm ci', lock: 'merge', on_failure: ['reset'], retry_from: 'implement' },
  { id: 'full_gate', type: 'gate', gate: 'full', dur: 110, lock: 'merge', on_failure: ['reset'], retry_from: 'implement' },
  { id: 'close_issue', type: 'shell', dur: 3, run: 'gh issue close {{item.id}}' },
];
const ONFAIL = {
  conflict: { id: 'conflict', type: 'agent', dur: 50 },
  reset: { id: 'reset', type: 'shell', dur: 2, run: 'git reset --hard {{merge.pre_sha}}' },
};
const REPORTS = [
  { id: 'spec_review', type: 'agent', dur: 90 },
  { id: 'naming_audit', type: 'agent', dur: 60 },
  { id: 'design_review', type: 'agent', dur: 120 },
];
const TOP = [
  { id: 'discover', type: 'shell', dur: 4, run: 'node scripts/discover.mjs --spec 412' },
  { id: 'units', type: 'for_each' },
  { id: 'reports', type: 'parallel' },
  { id: 'pr', type: 'shell', dur: 6, run: 'gh pr create --base main --head pf/412', when: 'inputs.pr' },
];

const TOOLS = {
  implement: ['Read GLOSSARY.md', 'Grep "{area}" src/', 'Read src/{area}/index.ts', 'Edit src/{area}/{file}.ts',
    'Write src/{area}/{file}.test.ts', 'Bash npm test -- {file}', 'Edit src/{area}/{file}.ts', 'Bash npm run typecheck'],
  review: ['Bash git diff {green}..HEAD', 'Read src/{area}/{file}.ts', 'Edit src/{area}/{file}.ts (naming)', 'Bash npm test -- {file}'],
  conflict: ['Bash git diff --name-only --diff-filter=U', 'Read src/session/store.ts', 'Edit src/session/store.ts (resolve markers)'],
  spec_review: ['Read specs/412.md', 'Bash git log --oneline main..pf/412', 'Write report'],
  naming_audit: ['Read GLOSSARY.md', 'Grep -r "Session" src/', 'Write report'],
  design_review: ['Read specs/412.md', 'Bash npx playwright screenshot /login', 'Read screenshots/login.png', 'Write report'],
};

// ───────────────────────────── simulation ─────────────────────────────

let shaN = 0;
const sha = () => ['3f9c2a1', '8be0d4f', 'c41a9e7', '0d7f2b3', 'e9a61c5', '5b2c8d0', 'a7e3f19', '19c0b6e', '6f4d2a8', 'd2e8b71', '4c9f0e2', 'b8a1d36'][shaN++ % 12];
const hash = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
const factor = (s) => 0.75 + (hash(s) % 50) / 100;

class Sim {
  constructor(scenario = 'happy', opts = {}) {
    shaN = 0;
    this.scenario = scenario;
    this.autoApprove = !!opts.autoApprove;
    this.t = 0;
    this.events = [];
    this.status = 'running';
    this.reason = null;
    this.top = TOP.map((n) => ({ ...n, state: 'pending' }));
    this.topIdx = 0;
    this.items = ITEMS.map((d) => ({ ...d, status: 'pending', idx: 0, runs: {}, exec: {}, ns: {}, cur: null, lock: null,
      startedAt: null, endedAt: null, lastFailure: null, lastTool: null, reason: null, onfail: null }));
    this.locks = {};
    this.lastGreen = sha();
    this.approvals = [];
    this.groupFailed = false;
    this.reports = REPORTS.map((r) => ({ ...r, state: 'pending' }));
    this.turns = 0;
    this.prUrl = null;
  }
  item(id) { return this.items.find((i) => i.id === id); }
  ev(item, node, n, kind, text) { this.events.push({ t: this.t, item, node, n, kind, text }); }
  pendingApprovals() { return this.approvals.filter((a) => !a.answer); }

  tick() {
    if (this.status !== 'running') return;
    this.t++;
    if (this.scenario === 'usage-limit' && this.t === 760) return this.stop('usage-limit');
    if (this.t % 120 === 0) this.ev(null, null, 0, 'progress', this.progressLine());
    const top = this.top[this.topIdx];
    if (!top) return;
    if (top.id === 'discover') {
      if (top.state === 'pending') { top.state = 'running'; top.rem = top.dur; top.startedAt = this.t; this.ev('run', 'discover', 1, 'start', `$ ${top.run}`); }
      if (--top.rem <= 0) { top.state = 'done'; top.endedAt = this.t; this.ev('run', 'discover', 1, 'ok', 'exit 0 · 5 items: 501 504 → 502 505 → 503'); this.topIdx++; }
    } else if (top.id === 'units') this.tickUnits(top);
    else if (top.id === 'reports') this.tickReports(top);
    else if (top.id === 'pr') {
      if (top.state === 'pending') {
        if (this.groupFailed) { top.state = 'skipped'; this.ev('run', 'pr', 0, 'skip', 'skipped: group units failed'); return this.end(); }
        top.state = 'running'; top.rem = top.dur; top.startedAt = this.t; this.ev('run', 'pr', 1, 'start', `$ ${top.run}`);
      }
      if (--top.rem <= 0) { top.state = 'done'; this.prUrl = 'https://github.com/acme/stone/pull/431'; this.ev('run', 'pr', 1, 'ok', this.prUrl); this.end(); }
    }
  }

  tickUnits(top) {
    if (top.state === 'pending') { top.state = 'running'; top.startedAt = this.t; this.ev('run', 'units', 1, 'start', `for_each 5 items · concurrency ${CONCURRENCY}`); }
    for (const it of this.items) if (['running', 'lock', 'waiting'].includes(it.status)) this.stepItem(it);
    for (const it of this.items) {
      if (it.status !== 'pending') continue;
      const bad = it.deps.find((d) => this.item(d).status === 'quarantined');
      if (bad) { it.status = 'quarantined'; it.reason = `blocked by ${bad}`; it.endedAt = this.t; this.ev(it.id, null, 0, 'fail', `quarantined: blocked by ${bad}`); }
    }
    let inflight = this.items.filter((i) => ['running', 'lock', 'waiting'].includes(i.status)).length;
    for (const it of this.items) {
      if (inflight >= CONCURRENCY) break;
      if (it.status === 'pending' && it.deps.every((d) => this.item(d).status === 'done')) {
        it.status = 'running'; it.startedAt = this.t; inflight++;
        this.ev(it.id, null, 0, 'start', `item started · branch pf/412/${it.id} from last green ${this.lastGreen}`);
        this.startNode(it);
      }
    }
    if (this.items.every((i) => ['done', 'quarantined'].includes(i.status))) {
      this.groupFailed = this.items.some((i) => i.status === 'quarantined');
      top.state = this.groupFailed ? 'failed' : 'done'; top.endedAt = this.t;
      this.ev('run', 'units', 1, this.groupFailed ? 'fail' : 'ok', this.groupFailed
        ? `group failed: ${this.items.filter((i) => i.status === 'quarantined').map((i) => i.id).join(', ')} quarantined`
        : '5/5 items done');
      this.topIdx++;
    } else if (!this.items.some((i) => ['running', 'lock'].includes(i.status)) && this.pendingApprovals().length) {
      if (this.autoApprove) { for (const a of this.pendingApprovals()) a.answer = 'approve'; return; }
      this.status = 'waiting'; this.reason = 'approval';
      this.ev('run', null, 0, 'run', `run waiting · approval · only approvals left · ${this.pendingApprovals().map((a) => `${a.item}/${a.node}`).join(', ')}`);
    }
  }

  tickReports(top) {
    if (top.state === 'pending') {
      top.state = 'running'; top.startedAt = this.t;
      this.ev('run', 'reports', 1, 'start', `parallel: ${REPORTS.map((r) => r.id).join(', ')}`);
      for (const r of this.reports) { r.state = 'running'; r.cur = this.mkCur({ id: 'run' }, r, 'node', 1); this.ev('run', r.id, 1, 'start', `agent: prompts/${r.id}.md`); }
    }
    for (const r of this.reports) {
      if (r.state !== 'running') continue;
      this.stepCur({ id: 'run' }, r.cur);
      if (r.cur.rem <= 0) { r.state = 'done'; this.ev('run', r.id, 1, 'ok', `${fmtDur(r.cur.dur)} · ${r.cur.turns} turns · logs/run/${r.id}-1/output.txt`); }
    }
    if (this.reports.every((r) => r.state === 'done')) { top.state = 'done'; top.endedAt = this.t; this.topIdx++; }
  }

  mkCur(it, node, kind, n) {
    const dur = Math.max(2, Math.round(node.dur * factor(it.id + node.id + n)));
    const pool = TOOLS[node.id] || [];
    return { node, kind, n, dur, rem: dur, elapsed: 0, pool, poolIdx: 0, every: pool.length ? Math.floor(dur / (pool.length + 1)) : 0, turns: 0 };
  }
  stepCur(it, c) {
    c.rem--; c.elapsed++;
    if (c.every && c.elapsed % c.every === 0 && c.poolIdx < c.pool.length) {
      const it2 = this.item(it.id) || { area: 'x', file: 'x' };
      const line = c.pool[c.poolIdx++].replace('{area}', it2.area).replace('{file}', it2.file).replace('{green}', this.lastGreen);
      c.turns += 2; this.turns += 2;
      if (it2.lastTool !== undefined) it2.lastTool = line;
      this.ev(it.id, c.node.id, c.n, 'tool', line);
    }
  }

  stepItem(it) {
    if (it.status === 'lock') return this.startNode(it);
    if (it.status === 'waiting') {
      const a = this.approvals.find((x) => x.item === it.id && x.answer && !x.handled);
      if (!a) return;
      a.handled = true;
      const node = BODY[it.idx];
      it.status = 'running';
      if (a.answer === 'approve') { it.ns[node.id] = 'done'; this.ev(it.id, node.id, a.n, 'ok', 'approved'); return this.afterPass(it, node); }
      it.ns[node.id] = 'failed'; it.lastFailure = a.text; this.ev(it.id, node.id, a.n, 'fail', `rejected: "${a.text}"`);
      return this.afterFail(it, node);
    }
    this.stepCur(it, it.cur);
    if (it.cur.rem <= 0) this.finishCur(it);
  }

  startNode(it) {
    for (;;) {
      if (it.idx >= BODY.length) {
        it.status = 'done'; it.endedAt = this.t; it.cur = null;
        this.ev(it.id, null, 0, 'ok', `item done in ${fmtDur(it.endedAt - it.startedAt)} · worktree and branch removed`);
        return;
      }
      const node = BODY[it.idx];
      if (node.when === 'item.ui' && !it.ui) { it.ns[node.id] = 'skipped'; it.idx++; continue; }
      if (node.lock && it.lock !== node.lock) {
        const h = this.locks[node.lock];
        if (h && h !== it.id) {
          if (it.status !== 'lock') { it.status = 'lock'; it.waitingLock = node.lock; this.ev(it.id, node.id, 0, 'lock', `waiting for lock ${node.lock} (held by ${h})`); }
          return;
        }
        this.locks[node.lock] = it.id; it.lock = node.lock; it.status = 'running'; it.waitingLock = null;
        this.ev(it.id, node.id, 0, 'lock', `lock ${node.lock} acquired`);
      }
      const n = (it.exec[node.id] = (it.exec[node.id] || 0) + 1);
      if (node.type === 'approval') {
        it.status = 'waiting'; it.ns[node.id] = 'waiting'; it.cur = null;
        this.approvals.push({ item: it.id, node: node.id, n, at: this.t });
        this.ev(it.id, node.id, n, 'wait', `waiting for approval → ${CMD} approve ${RUN} ${it.id}/${node.id}`);
        return;
      }
      if (node.id === 'implement') it.runs.implement = (it.runs.implement || 0) + 1;
      it.ns[node.id] = 'running';
      it.cur = this.mkCur(it, node, 'node', n);
      if (node.type === 'merge') it.preSha = this.lastGreen;
      this.ev(it.id, node.id, n, 'start', this.startText(it, node));
      return;
    }
  }

  startText(it, node) {
    if (node.type === 'agent') {
      const r = it.runs.implement;
      return `agent: prompts/${node.id}.md${node.id === 'implement' ? ` · run ${r}/3${r > 1 ? ' · last failure fed back' : ''}` : ''}`;
    }
    if (node.type === 'gate') return `gate ${node.gate}: ${GATES[node.gate].join(' → ')}`;
    if (node.type === 'merge') return `merge pf/412/${it.id} → pf/412 · pre_sha ${it.preSha}`;
    return `$ ${node.run.replace('{{item.id}}', it.id).replace('{{merge.pre_sha}}', it.preSha || '')}`;
  }

  outcome(it, node, n) {
    const run = it.runs.implement || 1;
    if (it.id === '504' && node.id === 'unit_gate' && run === 1)
      return { ok: false, msg: 'typecheck ✓ lint ✓ unit ✗ · 2 failing: rate-limit.test.ts › resets the window after 60s' };
    if (it.id === '502' && node.id === 'merge' && n === 1)
      return { ok: false, msg: 'CONFLICT (content): merge conflict in src/session/store.ts' };
    if (it.id === '505' && node.id === 'full_gate' && (this.scenario === 'quarantine' || run === 1))
      return { ok: false, msg: 'typecheck ✓ lint ✓ unit ✓ e2e ✗ · audit-log.spec.ts › records logout: timed out after 30s' };
    return { ok: true };
  }

  finishCur(it) {
    const c = it.cur;
    if (c.kind === 'onfail') {
      this.ev(it.id, c.node.id, c.n, 'ok', c.node.type === 'agent' ? `${fmtDur(c.dur)} · ${c.turns} turns` : 'exit 0');
      if (it.onfail.queue.length) return this.startOnFail(it);
      const f = it.onfail; it.onfail = null; it.cur = null;
      if (f.node.type === 'merge') {
        it.ns.merge = 'done';
        this.ev(it.id, 'merge', f.n, 'ok', `no conflict markers left · orchestrator committed the merge ${sha()}`);
        return this.afterPass(it, f.node);
      }
      return this.afterFail(it, f.node);
    }
    const node = c.node;
    const o = this.outcome(it, node, c.n);
    if (o.ok) {
      it.ns[node.id] = 'done'; it.cur = null;
      let txt = 'exit 0';
      if (node.type === 'agent') txt = `${fmtDur(c.dur)} · ${c.turns} turns · committed ${sha()} "${node.id}: ${it.id}"`;
      if (node.type === 'gate') txt = GATES[node.gate].map((x) => `${x} ✓`).join(' ');
      if (node.type === 'merge') txt = `merged ${sha()}`;
      this.ev(it.id, node.id, c.n, 'ok', txt);
      return this.afterPass(it, node);
    }
    it.ns[node.id] = 'failed'; it.lastFailure = o.msg;
    this.ev(it.id, node.id, c.n, 'fail', o.msg);
    if (node.on_failure) { it.onfail = { queue: [...node.on_failure], node, n: c.n }; return this.startOnFail(it); }
    it.cur = null;
    this.afterFail(it, node);
  }

  startOnFail(it) {
    const def = ONFAIL[it.onfail.queue.shift()];
    const n = (it.exec[def.id] = (it.exec[def.id] || 0) + 1);
    it.cur = this.mkCur(it, def, 'onfail', n);
    this.ev(it.id, def.id, n, 'start', `on_failure of ${it.onfail.node.id} · ${def.type === 'agent' ? `agent: prompts/${def.id}.md` : `$ ${def.run.replace('{{merge.pre_sha}}', it.preSha)}`}`);
  }

  release(it, green) {
    if (!it.lock) return;
    const name = it.lock;
    delete this.locks[name]; it.lock = null;
    if (green) { this.lastGreen = sha(); this.ev(it.id, null, 0, 'lock', `lock ${name} released · last green → ${this.lastGreen}`); }
    else this.ev(it.id, null, 0, 'lock', `lock ${name} released (red) · last green stays ${this.lastGreen}`);
  }

  afterPass(it, node) {
    it.idx++;
    if (node.lock && BODY[it.idx]?.lock !== node.lock) this.release(it, true);
    this.startNode(it);
  }

  afterFail(it, node) {
    this.release(it, false);
    const target = node.retry_from;
    const used = it.runs[target] || 0;
    if (target && used < 3) {
      const ti = BODY.findIndex((b) => b.id === target);
      for (let i = ti; i < it.idx; i++) if (it.ns[BODY[i].id] === 'done') it.ns[BODY[i].id] = 'stale';
      it.idx = ti;
      this.ev(it.id, node.id, 0, 'retry', `retry from ${target} (run ${used + 1}/3) with the last failure fed back`);
      return this.startNode(it);
    }
    it.status = 'quarantined'; it.endedAt = this.t; it.cur = null;
    it.reason = target ? `budget used up (${target} ${used}/3 runs)` : `${node.id} failed`;
    this.ev(it.id, null, 0, 'fail', `quarantined: ${it.reason} · worktree kept`);
  }

  end() {
    if (this.groupFailed) { this.status = 'waiting'; this.reason = 'needs-you'; this.ev('run', null, 0, 'run', 'run waiting · needs-you · quarantined items, no PR opened'); }
    else { this.status = 'finished'; this.ev('run', null, 0, 'run', `run finished in ${fmtDur(this.t)} · ${this.prUrl}`); }
  }

  stop(reason) {
    if (this.status !== 'running') return;
    this.status = 'stopped'; this.reason = reason;
    this.interrupted = [];
    for (const it of this.items) if (it.cur) { this.interrupted.push(`${it.id}/${it.cur.node.id}`); it.ns[it.cur.node.id] = 'interrupted'; }
    for (const r of this.reports) if (r.state === 'running') { this.interrupted.push(`run/${r.id}`); }
    if (reason === 'usage-limit') this.ev('run', null, 0, 'run', `usage limit hit (resets 15:00) · WIP committed in ${this.interrupted.join(', ')} · run stopped`);
    else this.ev('run', null, 0, 'run', `stopped by you (Ctrl-C) · interrupted: ${this.interrupted.join(', ') || 'none'} · worktrees left dirty`);
  }

  resume() {
    if (this.status === 'running' || this.status === 'finished') return;
    const was = `${this.status}/${this.reason}`;
    this.status = 'running'; this.reason = null;
    for (const it of this.items) if (it.cur) { it.cur.rem = it.cur.dur; it.cur.elapsed = 0; it.cur.poolIdx = 0; it.ns[it.cur.node.id] = 'running'; }
    this.ev('run', null, 0, 'run', `resumed (was ${was}) · completed nodes skipped · interrupted nodes re-run, not counted against max_runs`);
  }

  answer(kind) {
    const a = this.pendingApprovals()[0];
    if (!a) return false;
    a.answer = kind;
    if (kind === 'reject') a.text = 'Button contrast is too low on the dark theme; use the design tokens';
    this.ev('run', null, 0, 'run', `${kind === 'approve' ? 'approved' : 'rejected'} ${a.item}/${a.node} from another terminal${this.status === 'waiting' ? ' · --resume' : ''}`);
    if (this.status === 'waiting') this.resume();
    return true;
  }

  progressLine() {
    const c = (s) => this.items.filter((i) => i.status === s).length;
    return `progress · ${c('done')}/5 done · ${c('running') + c('lock')} running · ${c('waiting')} waiting for you · ${c('quarantined')} quarantined · last green ${this.lastGreen}`;
  }
}

function simulate(seconds, scenario, opts) {
  const s = new Sim(scenario, opts);
  for (let i = 0; i < seconds; i++) s.tick();
  return s;
}

// ───────────────────────────── text helpers ─────────────────────────────

const ESC = '\x1b[';
const SGR = { reset: 0, bold: 1, dim: 2, italic: 3, inv: 7, red: 31, green: 32, yellow: 33, blue: 34, magenta: 35, cyan: 36, gray: 90, white: 97, bgGray: 100 };
const c = (styles, s) => `${ESC}${styles.split(' ').map((x) => SGR[x]).join(';')}m${s}${ESC}0m`;
const strip = (s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
const vlen = (s) => [...strip(s)].length;
const pad = (s, w) => s + ' '.repeat(Math.max(0, w - vlen(s)));
const padL = (s, w) => ' '.repeat(Math.max(0, w - vlen(s))) + s;
function trunc(s, w) {
  if (vlen(s) <= w) return s;
  let out = '', n = 0;
  for (let i = 0; i < s.length;) {
    const m = s.slice(i).match(/^\x1b\[[0-9;?]*[A-Za-z]/);
    if (m) { out += m[0]; i += m[0].length; continue; }
    const ch = String.fromCodePoint(s.codePointAt(i));
    if (n >= w - 1) { out += '…'; break; }
    out += ch; n++; i += ch.length;
  }
  return out + `${ESC}0m`;
}
function fmtDur(s) { s = Math.max(0, Math.round(s)); return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s` : `${Math.floor(s / 3600)}h${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`; }
function clock(t) { const s = 14 * 3600 + 2 * 60 + t; return [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60].map((x) => String(x).padStart(2, '0')).join(':'); }

const NODE_GLYPH = {
  done: c('green', '✓'), running: c('cyan bold', '●'), failed: c('red', '✗'), stale: c('yellow', '↻'),
  waiting: c('magenta bold', '⏸'), skipped: c('gray', '–'), interrupted: c('yellow', '◌'), pending: c('gray', '·'),
};
const ITEM_GLYPH = {
  done: c('green', '✓'), running: c('cyan bold', '●'), lock: c('yellow', '⧗'), waiting: c('magenta bold', '⏸'),
  quarantined: c('red bold', '✗'), pending: c('gray', '·'),
};
const RUN_BADGE = {
  running: c('cyan bold', '● running'), waiting: c('magenta bold', '⏸ waiting'), stopped: c('yellow bold', '◼ stopped'), finished: c('green bold', '✓ finished'),
};
const TOP_GLYPH = { pending: c('gray', '·'), running: c('cyan bold', '●'), done: c('green', '✓'), failed: c('red', '✗'), skipped: c('gray', '–') };

function itemNow(sim, it) {
  if (it.status === 'running' && it.cur) {
    const cu = it.cur;
    const nn = cu.n > 1 ? c('yellow', ` #${cu.n}`) : '';
    const run = cu.node.id === 'implement' && it.runs.implement > 1 ? c('yellow', ` run ${it.runs.implement}/3`) : '';
    const of = cu.kind === 'onfail' ? c('red', ` ← on_failure of ${it.onfail.node.id}`) : '';
    const tool = cu.node.type === 'agent' && it.lastTool && sim.events.at(-1) ? c('gray', `  ▸ ${lastToolOf(sim, it)}`) : '';
    return `${cu.node.id}${nn}${run}${of} ${c('gray', fmtDur(cu.elapsed))}${tool}`;
  }
  if (it.status === 'lock') return c('yellow', `waiting for lock ${it.waitingLock} (held by ${sim.locks[it.waitingLock]})`);
  if (it.status === 'waiting') return c('magenta bold', `${BODY[it.idx].id} needs your approval`);
  if (it.status === 'pending') return c('gray', `queued · after ${it.deps.join(', ')}`);
  if (it.status === 'done') return c('gray', `done in ${fmtDur(it.endedAt - it.startedAt)}`);
  if (it.status === 'quarantined') return c('red', `quarantined: ${it.reason}`);
  return '';
}
function lastToolOf(sim, it) {
  for (let i = sim.events.length - 1; i >= 0; i--) {
    const e = sim.events[i];
    if (e.item === it.id && e.kind === 'tool' && e.node === it.cur?.node.id && e.n === it.cur?.n) return e.text;
    if (e.item === it.id && e.kind === 'start') break;
  }
  return 'thinking…';
}

function header(sim) {
  const done = sim.items.filter((i) => i.status === 'done').length;
  const q = sim.items.filter((i) => i.status === 'quarantined').length;
  const reason = sim.reason ? c('bold', ` · ${sim.reason}`) : '';
  return [
    `${c('bold white', RUN)}  ${RUN_BADGE[sim.status]}${reason}  ${c('gray', `${fmtDur(sim.t)} elapsed · started 14:02:00`)}`,
    c('gray', `flow stone.yaml · spec=412 base=main pr=true · run branch pf/412 · last green ${sim.lastGreen} · items ${done}/5 done${q ? ` · ${q} quarantined` : ''} · ${sim.turns} turns`),
  ];
}
function attention(sim) {
  const out = [];
  for (const a of sim.pendingApprovals()) {
    out.push(`${c('magenta bold', '⏸ needs you')}  ${a.item}/${a.node} waiting ${fmtDur(sim.t - a.at)}  ${c('gray', '→')} ${CMD} approve ${RUN} ${a.item}/${a.node}`);
  }
  return out;
}

// ───────────────────────────── live view variants ─────────────────────────────

// A · Flow diagram: the flow file drawn top to bottom, items shown at the node they are on.
function variantA(sim, w) {
  const L = [...header(sim), ''];
  const at = {};
  const put = (k, s) => (at[k] = at[k] || []).push(s);
  for (const it of sim.items) {
    const tag = `${ITEM_GLYPH[it.status]} ${c('bold', it.id)} ${c('gray', it.title)}`;
    if (it.status === 'running' && it.cur) put(it.cur.kind === 'onfail' ? it.onfail.node.id : it.cur.node.id, `${tag}  ${itemNow(sim, it)}`);
    else if (it.status === 'lock') put('__lockwait', `${tag}  ${itemNow(sim, it)}`);
    else if (it.status === 'waiting') put(BODY[it.idx].id, `${tag}  ${itemNow(sim, it)}`);
    else put(`__${it.status}`, `${tag}  ${itemNow(sim, it)}`);
  }
  const top = sim.top;
  const dsc = top[0];
  L.push(`${TOP_GLYPH[dsc.state]} ${pad(c('bold', 'discover'), 16)}${c('gray', 'shell')}   ${dsc.state === 'done' ? c('gray', `${fmtDur(dsc.endedAt - dsc.startedAt)} · 5 items`) : ''}`);
  const u = top[1];
  L.push(`${TOP_GLYPH[u.state]} ${pad(c('bold', 'units'), 16)}${c('gray', `for_each discover.output · concurrency ${CONCURRENCY} · ${sim.items.filter((i) => i.status === 'done').length}/5 done`)}`);
  const row = (prefix, label, k) => {
    const list = at[k] || [];
    if (!list.length) { L.push(`${prefix}${c('gray', label)}`); return; }
    L.push(`${prefix}${pad(label, 14)}${list[0]}`);
    for (const s of list.slice(1)) L.push(`${prefix}${' '.repeat(14)}${s}`);
  };
  for (const n of BODY) {
    if (n.id === 'merge') {
      const h = sim.locks.merge;
      L.push(`${c('gray', '│ ')}${c('yellow', '┌ lock merge')} ${c('gray', '─'.repeat(10))} ${h ? c('yellow', `held by ${h}`) : c('gray', 'free')}`);
      if (at.__lockwait) for (const s of at.__lockwait) L.push(`${c('gray', '│ ')}${c('yellow', '│ ')}${pad(c('gray', 'queue'), 12)}${s}`);
    }
    const inLock = !!n.lock;
    const pre = c('gray', '│ ') + (inLock ? c('yellow', '│ ') : '  ');
    const label = n.id + (n.type === 'agent' ? '' : '') ;
    row(pre, inLock ? label : label, n.id);
    // on_failure children drawn as a branch under the node they belong to
    if (n.id === 'full_gate') L.push(`${c('gray', '│ ')}${c('yellow', '└')}`);
  }
  L.push(c('gray', '│'));
  for (const [k, label] of [['__done', '✓ done'], ['__pending', '· queued'], ['__quarantined', '✗ quarantined']]) {
    if (!at[k]) continue;
    L.push(`${c('gray', '│ ')}${pad(c('gray', label), 14)}${at[k][0]}`);
    for (const s of at[k].slice(1)) L.push(`${c('gray', '│ ')}${' '.repeat(14)}${s}`);
  }
  L.push(c('gray', '└'));
  const rp = top[2];
  L.push(`${TOP_GLYPH[rp.state]} ${pad(c('bold', 'parallel'), 16)}${sim.reports.map((r) => `${TOP_GLYPH[r.state] || TOP_GLYPH.pending} ${r.id}${r.state === 'running' ? c('gray', ` ${fmtDur(r.cur.elapsed)}`) : ''}`).join('   ')}`);
  const pr = top[3];
  L.push(`${TOP_GLYPH[pr.state]} ${pad(c('bold', 'pr'), 16)}${c('gray', 'shell · when inputs.pr')}${sim.prUrl ? `  ${sim.prUrl}` : pr.state === 'skipped' ? c('gray', '  skipped: units failed') : ''}`);
  return L;
}

// B · Grid: one row per item, one column per node. Dense; everything at a glance.
const ABBR = { install: 'inst', implement: 'impl', unit_gate: 'ugate', review: 'rev', review_gate: 'rgate', ui_signoff: 'sign', merge: 'merge', reinstall: 'reins', full_gate: 'fgate', close_issue: 'close' };
const SUP = ['', '', '²', '³', '⁴', '⁵', '⁶', '⁷', '⁸', '⁹'];
const LEGEND = { done: '✓ done', running: '● running', failed: '✗ failed', stale: '↻ will re-run', waiting: '⏸ needs you', skipped: '– skipped (when)', interrupted: '◌ interrupted', onfail: '⚑ on_failure running', lock: '⧗ waiting for lock', pending: '· not yet' };
function topGlyph(sim, t) {
  if (t.state === 'running' && sim.status === 'waiting') return c('magenta bold', '⏸');
  if (t.state === 'running' && sim.status === 'stopped') return c('yellow', '◼');
  return TOP_GLYPH[t.state];
}
function variantB(sim, w) {
  const L = [...header(sim), ...attention(sim), ''];
  const top = sim.top;
  const CW = 6; // every node column is 6 wide, glyph centred under the label
  const center = (s, wd = CW) => { const n = vlen(s); const l = Math.floor((wd - n) / 2); return ' '.repeat(Math.max(0, l)) + s + ' '.repeat(Math.max(0, wd - n - l)); };
  const nameW = Math.max(...ITEMS.map((i) => i.title.length)) + 8; // "✓ 501 " + title + gap
  const lockIdx = BODY.map((n, i) => (n.lock ? i : -1)).filter((i) => i >= 0);
  const [lo, hi] = [lockIdx[0], lockIdx.at(-1)];
  const sep = (i, side) => (side === 'l' && i === lo) || (side === 'r' && i === hi) ? c('yellow', '│') : '';
  const used = new Set();

  L.push(`${topGlyph(sim, top[0])} ${pad(c('bold', 'discover'), 10)}${c('gray', top[0].state === 'done' ? `5 items · ${fmtDur(top[0].endedAt - top[0].startedAt)}` : 'shell')}`);
  L.push(`${topGlyph(sim, top[1])} ${pad(c('bold', 'units'), 10)}${c('gray', `for_each · concurrency ${CONCURRENCY} · ${sim.items.filter((i) => i.status === 'done').length}/5 done`)}`);

  // lock bracket over merge..full_gate
  const before = BODY.slice(0, lo).length * CW;
  const span = (hi - lo + 1) * CW;
  const held = sim.locks.merge ? `lock merge ▸${sim.locks.merge}` : 'lock merge';
  const label = ` ${held} `;
  const dash = span - vlen(label);
  L.push(' '.repeat(nameW + before) + c('yellow', '┌' + '─'.repeat(Math.floor(dash / 2)) + label + '─'.repeat(Math.ceil(dash / 2)) + '┐'));
  L.push(pad('', nameW) + BODY.map((n, i) => sep(i, 'l') + c('gray', center(ABBR[n.id])) + sep(i, 'r')).join('') + '  ' + c('gray', 'now'));

  for (const it of sim.items) {
    let row = pad(`  ${ITEM_GLYPH[it.status]} ${c('bold', it.id)} ${c(it.status === 'pending' ? 'gray' : 'white', it.title)}`, nameW);
    used.add(it.status === 'lock' ? 'lock' : null);
    BODY.forEach((n, i) => {
      let st = it.ns[n.id] || 'pending';
      let g = NODE_GLYPH[st];
      if (it.cur?.kind === 'onfail' && it.onfail.node.id === n.id) { g = c('red bold', '⚑'); st = 'onfail'; }
      if (it.status === 'lock' && i === lo) { g = c('yellow', '⧗'); st = 'lock'; }
      used.add(st);
      const cnt = SUP[it.exec[n.id] || 0] || '';
      row += sep(i, 'l') + center(g + (cnt ? c('yellow', cnt) : ' ')) + sep(i, 'r');
    });
    L.push(`${row}  ${itemNow(sim, it)}`);
  }
  const legend = Object.keys(LEGEND).filter((k) => used.has(k) && k !== 'pending' && k !== 'done').map((k) => LEGEND[k]);
  L.push(c('gray', `  ${['✓ done', ...legend].join('  ')}  ·  ² = 2nd execution`));
  L.push(`${topGlyph(sim, top[2])} ${pad(c('bold', 'parallel'), 10)}${sim.reports.map((r) => `${TOP_GLYPH[r.state]} ${r.id}${r.state === 'running' ? c('gray', ` ${fmtDur(r.cur.elapsed)}`) : ''}`).join('   ')}`);
  L.push(`${topGlyph(sim, top[3])} ${pad(c('bold', 'pr'), 10)}${sim.prUrl || c('gray', top[3].state === 'skipped' ? 'skipped: units failed' : 'gh pr create · when inputs.pr')}`);
  L.push('');
  L.push(c('gray', '── recent ' + '─'.repeat(40)));
  for (const e of sim.events.filter((e) => !['tool', 'progress'].includes(e.kind)).slice(-6)) L.push(fmtEvent(e));
  return L;
}

// C · Plain stream: append-only stdout, no redraw. What you get under nohup / tmux / CI / a pipe.
function streamLines(sim) {
  const L = [c('gray', `$ ${CMD} start stone --spec 412 --base main --pr`),
    `${c('bold', RUN)} started · flow stone.yaml (snapshot saved) · run branch pf/412 from main ${'3f9c2a1'} · logs ${HOME}/`];
  for (const e of sim.events) {
    if (e.kind === 'tool') continue;
    if (e.kind === 'progress') { L.push(c('gray', `${clock(e.t)} ── ${e.text}`)); continue; }
    L.push(fmtEvent(e, true));
  }
  if (sim.status !== 'running') L.push('', ...exitSummary(sim));
  return L;
}
function variantC(sim, w, h) {
  const L = streamLines(sim);
  return L.slice(-Math.max(5, h));
}

// D · Focus: compact item list on top, the selected item's live agent feed below.
function variantD(sim, w, h, opts) {
  const L = [...header(sim), ...attention(sim)];
  const top = sim.top;
  L.push(sim.top.map((t) => `${TOP_GLYPH[t.state]} ${t.id === 'units' ? `units ${sim.items.filter((i) => i.status === 'done').length}/5` : t.id}`).join(c('gray', ' → ')));
  L.push('');
  const sel = sim.items[opts.sel ?? 0];
  for (const it of sim.items) {
    const steps = BODY.filter((n) => !(n.when && !it.ui));
    const doneN = steps.filter((n) => it.ns[n.id] === 'done').length;
    const bar = c(it.status === 'quarantined' ? 'red' : 'green', '█'.repeat(doneN)) + c('gray', '░'.repeat(steps.length - doneN));
    const mark = it === sel ? c('bold cyan', '›') : ' ';
    L.push(`${mark} ${ITEM_GLYPH[it.status]} ${c('bold', it.id)} ${pad(it.title, 14)} ${bar} ${itemNow(sim, it)}`);
  }
  L.push('');
  const where = sel.cur ? `${sel.cur.node.id}#${sel.cur.n}` : sel.status;
  L.push(c('bold', `── ${sel.id} ${sel.title} · ${where} · ${HOME}/logs/${sel.id}/${sel.cur ? `${sel.cur.node.id}-${sel.cur.n}/` : ''} `) + c('gray', '─'.repeat(20) + '  ↑/↓ pick item'));
  if (sel.lastFailure && sel.status !== 'done') L.push(c('red', `   last failure: ${sel.lastFailure}`));
  const evs = sim.events.filter((e) => e.item === sel.id);
  const room = Math.max(3, h - L.length);
  for (const e of evs.slice(-room)) L.push('   ' + fmtEvent(e, false, true));
  if (!evs.length) L.push(c('gray', `   not started · waits for ${sel.deps.join(', ')}`));
  return L;
}

const VARIANTS = {
  A: { name: 'Flow diagram', fn: variantA },
  B: { name: 'Item × node grid', fn: variantB },
  C: { name: 'Plain stream (no redraw)', fn: variantC },
  D: { name: 'Item list + live agent feed', fn: variantD },
};

function liveView(sim, variant, w, h, opts = {}) {
  const v = VARIANTS[variant];
  let L = [c('gray', `$ ${CMD} start stone --spec 412 --base main --pr`), ...v.fn(sim, w, h - 1, opts)];
  if (variant !== 'C' && sim.status !== 'running') L.push('', ...exitSummary(sim));
  return L;
}

// ───────────────────────────── events.log ─────────────────────────────

const KIND = {
  start: c('blue', '▶'), ok: c('green', '✓'), fail: c('red', '✗'), tool: c('gray', '▸'), wait: c('magenta', '⏸'), lock: c('yellow', '⧗'),
  retry: c('yellow', '↻'), run: c('bold white', '■'), skip: c('gray', '–'), progress: c('gray', '…'),
};
function fmtEvent(e, stream = false, noItem = false) {
  const who = e.item ?? 'run';
  const node = e.node ? `${e.node}${e.n ? `#${e.n}` : ''}` : '';
  const txt = e.kind === 'tool' ? c('gray', e.text) : e.kind === 'fail' ? c('red', e.text) : e.text;
  return `${c('gray', clock(e.t))}  ${noItem ? '' : pad(who === 'run' ? c('gray', 'run') : c('bold', who), 5)}${pad(node, 15)}${KIND[e.kind]} ${txt}`;
}

// ───────────────────────────── other screens ─────────────────────────────

function statusScreen(sim, variant, w, h, opts) {
  const v = variant === 'C' ? 'B' : variant;
  return [c('gray', `$ ${CMD} status ${RUN}`), c('gray', `(another terminal: prints once and exits; same picture as the live view, variant ${v})`), '',
    ...VARIANTS[v].fn(sim, w, h, opts), ...(sim.status !== 'running' ? ['', ...exitSummary(sim)] : [])];
}

function runsScreen(sim) {
  const done = sim.items.filter((i) => i.status === 'done').length;
  const active = sim.items.filter((i) => ['running', 'lock'].includes(i.status)).length;
  const live = `${RUN_BADGE[sim.status]}${sim.reason ? ` · ${sim.reason}` : ''}`;
  const rows = [
    [RUN, 'stone', live, `${done}/5${active ? ` · ${active} active` : ''}`, 'today 14:02', fmtDur(sim.t)],
    ['stone-spec-398', 'stone', `${RUN_BADGE.waiting} · approval`, '4/5 · 1 needs you', 'yesterday 16:40', '1h02m'],
    ['stone-spec-377', 'stone', RUN_BADGE.finished, '7/7', 'Dec 16 10:12', '52m10s'],
    ['stone-spec-360', 'stone', `${RUN_BADGE.stopped} · usage-limit`, '3/6 · resets 15:00', 'Dec 15 09:30', '38m02s'],
    ['docs-sync-main', 'docs-sync', `${RUN_BADGE.waiting} · needs-you`, '1/2 · 1 quarantined', 'Dec 14 18:05', '6m44s'],
    ['stone-spec-355', 'stone', `${RUN_BADGE.stopped} · crashed`, '2/4 · pid 48211 gone', 'Dec 12 11:00', '21m30s'],
  ];
  const cols = ['RUN', 'FLOW', 'STATUS', 'ITEMS', 'STARTED', 'ELAPSED'];
  const wd = cols.map((h, i) => Math.max(vlen(h), ...rows.map((r) => vlen(r[i]))) + 3);
  return [c('gray', `$ ${CMD} runs`), c('gray', `(runs for this repo, from ~/.project-flow/stone/; newest first)`), '',
    cols.map((h, i) => pad(c('gray', h), wd[i])).join(''), ...rows.map((r) => r.map((x, i) => pad(i === 0 ? c('bold', x) : x, wd[i])).join('')),
    '', c('gray', `next: ${CMD} status <run> · ${CMD} logs <run> --follow · ${CMD} resume <run> · ${CMD} stop <run>`)];
}

function logsScreen(sim, h, item) {
  const evs = sim.events.filter((e) => e.kind !== 'progress' && (!item || e.item === item));
  const head = [c('gray', `$ ${CMD} logs ${RUN}${item ? ` --item ${item}` : ''} --follow`),
    c('gray', `(tails ${HOME}/events.log · press i to cycle --item · full output per node execution in logs/<item>/<node>-<n>/)`), ''];
  return [...head, ...evs.slice(-Math.max(3, h - head.length)).map((e) => fmtEvent(e))];
}

function approvalScreen(sim) {
  const live = sim.pendingApprovals().find((a) => a.item === '503');
  const shown = live || { item: '503', node: 'ui_signoff', n: 1, at: sim.t };
  const L = [c('gray', `$ ${CMD} approve ${RUN}`)];
  if (!live) L.push(c('yellow', '(nothing is waiting in the live run right now; this is what 503/ui_signoff will show)'));
  L.push(`${c('bold', `${sim.pendingApprovals().length || 1} approval waiting`)} in ${RUN}`, '');
  L.push(`  ${c('magenta bold', '⏸')} ${c('bold', `503 Login form · ${shown.node}`)}${c('gray', ` · execution #${shown.n} · waiting ${fmtDur(sim.t - shown.at)}`)}`);
  L.push(c('gray', '  ' + '─'.repeat(78)));
  L.push(`  ${c('gray', 'asks     ')}Does the login form match the design? Try it at http://localhost:5173/login`);
  L.push(`  ${c('gray', '         ')}${c('gray', '(the approval node\'s `message:` from the flow, templated)')}`);
  L.push(`  ${c('gray', 'branch   ')}pf/412/503 · worktree ${HOME}/worktrees/503`);
  L.push(`  ${c('gray', 'changes  ')}since last green ${sim.lastGreen}`);
  for (const [f, n, bar] of [['src/auth/LoginForm.tsx', 142, '+'.repeat(24)], ['src/auth/LoginForm.test.tsx', 88, '+'.repeat(15)], ['src/auth/useLogin.ts', 41, '+'.repeat(5) + '--']])
    L.push(`  ${' '.repeat(9)}${pad(f, 30)}| ${padL(String(n), 3)} ${c('green', bar.replace(/-/g, '')) + c('red', bar.replace(/\+/g, ''))}`);
  L.push(`  ${' '.repeat(9)}${c('gray', '3 files changed, 263 insertions(+), 8 deletions(-)')}`);
  L.push(`  ${c('gray', 'gates    ')}unit_gate ${c('green', '✓')} ${c('gray', '(typecheck, lint, unit: 212 passed)')}   review_gate ${c('green', '✓')}`);
  L.push(`  ${c('gray', 'review   ')}${c('italic', '"LoginForm wired to useLogin; fixed 2 naming nits (submitLogin → logIn). No blockers.')}"`);
  L.push(`  ${c('gray', '         ')}${c('gray', '(review.output, last 3 lines · full: logs/503/review-1/output.txt)')}`);
  L.push(`  ${c('gray', 'budget   ')}implement 1/3 used · a rejection re-runs implement with your text as the last failure`);
  L.push('');
  L.push(`  ${c('green', 'approve')}   ${CMD} approve ${RUN} 503/${shown.node}${sim.status === 'waiting' ? ' --resume' : ''}`);
  L.push(`  ${c('red', 'reject')}    ${CMD} reject  ${RUN} 503/${shown.node} --text "what to change"`);
  L.push(`  ${c('gray', 'diff')}      ${c('gray', `${CMD} approve ${RUN} 503/${shown.node} --diff   (or git -C ${HOME}/worktrees/503 diff ${sim.lastGreen})`)}`);
  L.push('', c('gray', '  in the player: a = approve, r = reject (with a canned text)'));
  return L;
}

function exitSummary(sim) {
  const code = { finished: 0, 'waiting/approval': 3, 'waiting/needs-you': 4, 'stopped/user': 130, 'stopped/usage-limit': 75, 'stopped/crashed': 1 };
  const key = sim.status === 'finished' ? 'finished' : `${sim.status}/${sim.reason}`;
  const rule = c('gray', '━'.repeat(72));
  const exitTag = c('gray', `exit ${code[key]}${key === 'finished' || key === 'stopped/user' ? '' : ' (proposed)'}`);
  const done = sim.items.filter((i) => i.status === 'done');
  const L = [rule];
  if (key === 'finished') {
    L.push(`${c('green bold', '✓ finished')}  ${c('bold', RUN)} in ${fmtDur(sim.t)}   ${exitTag}`);
    L.push(`  items    ${done.length}/5 done · ${sim.turns} turns · retries: ${sim.items.filter((i) => (i.runs.implement || 0) > 1).map((i) => `${i.id} (implement ×${i.runs.implement})`).join(', ') || 'none'}`);
    L.push(`  reports  ${sim.reports.map((r) => `${c('green', '✓')} ${r.id}`).join('  ')}   ${c('gray', `→ ${HOME}/logs/run/<report>-1/output.txt`)}`);
    L.push(`  PR       ${c('bold', sim.prUrl)}`);
  } else if (key === 'waiting/approval') {
    L.push(`${c('magenta bold', '⏸ waiting · approval')}  ${c('bold', RUN)} · only approvals are left, so the process exits   ${exitTag}`);
    L.push(`  items    ${done.length}/5 done · ${sim.pendingApprovals().length} waiting for you`);
    for (const a of sim.pendingApprovals()) {
      L.push(`  ${c('magenta', '⏸')} ${a.item}/${a.node}   see it:  ${CMD} approve ${RUN}`);
      L.push(`               approve: ${CMD} approve ${RUN} ${a.item}/${a.node} --resume`);
      L.push(`               reject:  ${CMD} reject  ${RUN} ${a.item}/${a.node} --text "…" && ${CMD} resume ${RUN}`);
    }
  } else if (key === 'waiting/needs-you') {
    L.push(`${c('red bold', '✗ waiting · needs-you')}  ${c('bold', RUN)} · items are quarantined, no PR opened   ${exitTag}`);
    L.push(`  items    ${done.length}/5 done · ${sim.items.filter((i) => i.status === 'quarantined').length} quarantined`);
    for (const it of sim.items.filter((i) => i.status === 'quarantined')) {
      L.push(`  ${c('red', '✗')} ${c('bold', it.id)} ${it.title} · ${it.reason}`);
      if (it.lastFailure) L.push(`      last failure  ${c('red', it.lastFailure)}`);
      L.push(`      worktree      ${HOME}/worktrees/${it.id} (kept) · branch pf/412/${it.id}`);
      L.push(`      logs          ${HOME}/logs/${it.id}/full_gate-${it.exec.full_gate || 1}/`);
    }
    L.push(`  skipped  pr (units failed)   reports ran (continue_on_error)`);
    L.push(`  next     fix the worktree, then ${CMD} resume ${RUN}  ${c('gray', '(quarantined items get a fresh budget)')}`);
  } else if (key.startsWith('stopped')) {
    const why = { user: 'by you (Ctrl-C / project-flow stop)', 'usage-limit': 'usage limit reached · resets 15:00', crashed: 'crashed' }[sim.reason];
    L.push(`${c('yellow bold', `◼ stopped · ${sim.reason}`)}  ${c('bold', RUN)} · ${why}   ${exitTag}`);
    L.push(`  items        ${done.length}/5 done`);
    L.push(`  interrupted  ${(sim.interrupted || []).join(', ') || 'none'}  ${c('gray', sim.reason === 'usage-limit' ? '(WIP committed; re-run on resume, not counted)' : '(worktrees left dirty; re-run on resume, not counted)')}`);
    L.push(`  next         ${CMD} resume ${RUN}${sim.reason === 'usage-limit' ? c('gray', '  after 15:00') : ''}`);
  }
  L.push(`  logs     ${HOME}/   ${c('gray', `(${CMD} logs ${RUN})`)}`);
  return L;
}

function exitsScreen() {
  const runTo = (sc, opts, until) => { const s = new Sim(sc, opts); for (let i = 0; i < 6000 && s.status === 'running' && !(until && until(s)); i++) s.tick(); return s; };
  const fin = runTo('happy', { autoApprove: true });
  const wa = runTo('happy');
  const nq = runTo('quarantine', { autoApprove: true });
  const ul = runTo('usage-limit');
  const st = runTo('happy', {}, (s) => s.t >= 900); st.stop('user');
  const L = [c('gray', 'Every way `start` (or `resume`) can end. Exit codes marked (proposed) are not decided yet.'), ''];
  for (const s of [fin, wa, nq, st, ul]) L.push(...exitSummary(s), '');
  return L;
}

function dryRunScreen() {
  const L = [c('gray', `$ ${CMD} start stone --spec 412 --base main --pr --dry-run`),
    `${c('yellow bold', 'DRY RUN')} · nothing written under ${HOME}, no worktrees, no branches, no Claude`, ''];
  const tag = { RUN: c('cyan', 'RUN    '), STUBBED: c('blue', 'STUBBED'), SKIPPED: c('gray', 'SKIPPED'), WAITING: c('magenta', 'WAITING') };
  L.push(`${tag.RUN} discover        $ node scripts/discover.mjs --spec 412   ${c('gray', '(dry_run: run) → 5 items')}`);
  L.push(`        units           for_each 5 items · order 501 504 → 502 505 → 503 · ${c('gray', 'deps resolved, no cycles')}`);
  const rows = [
    ['install', 'STUBBED', '$ npm ci'], ['implement', 'STUBBED', 'prompt prompts/implement.md (rendered: 64 lines) · output ← fixtures/implement.501.txt'],
    ['unit_gate', 'STUBBED', 'gate unit: typecheck → lint → unit · pass'], ['review', 'STUBBED', 'prompt prompts/review.md (rendered: 31 lines) · output ← placeholder'],
    ['review_gate', 'STUBBED', 'gate unit · pass'], ['ui_signoff', 'SKIPPED', 'when item.ui is false'],
    ['merge', 'STUBBED', 'lock merge · merge pf/412/501 → pf/412 · pass'], ['reinstall', 'STUBBED', '$ npm ci'],
    ['full_gate', 'STUBBED', 'gate full: typecheck → lint → unit → e2e · pass'], ['close_issue', 'STUBBED', '$ gh issue close 501'],
  ];
  for (const [n, k, t] of rows) L.push(`${tag[k]}   501 ${pad(n, 12)}${t}`);
  L.push(c('gray', '          502 504 505  same as 501 (prompts differ only in item fields; use --verbose to print them)'));
  L.push(`${tag.WAITING}   503 ui_signoff  approval · auto-approved ${c('gray', '(fixtures/ui_signoff.503.json can say reject)')}`);
  L.push(`${tag.STUBBED} parallel        spec_review · naming_audit · design_review`);
  L.push(`${tag.STUBBED} pr              $ gh pr create --base main --head pf/412`);
  L.push('', `${c('green bold', '✓ dry run ok')} · flow logic completes · 63 nodes · 4 prompts rendered · 1 fixture missing (placeholder used: review)   ${c('gray', 'exit 0')}`);
  return L;
}

// ───────────────────────────── print mode ─────────────────────────────

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) o[argv[i].slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] === undefined ? true : argv[++i];
    else o._.push(argv[i]);
  }
  return o;
}
function parseAt(s) { if (!s) return 900; const m = String(s).match(/^(\d+)(m|s)?$/); return m ? Number(m[1]) * (m[2] === 'm' ? 60 : 1) : 900; }

function render(screen, sim, opts, w, h) {
  switch (screen) {
    case 'start': return liveView(sim, opts.variant, w, h, opts);
    case 'status': return statusScreen(sim, opts.variant, w, h, opts);
    case 'runs': return runsScreen(sim);
    case 'logs': return logsScreen(sim, h, opts.item);
    case 'approval': return approvalScreen(sim);
    case 'exits': return exitsScreen();
    case 'dryrun': return dryRunScreen();
  }
  return [`unknown screen ${screen}`];
}

const args = parseArgs(process.argv.slice(2));
if (args._[0] === 'print') {
  const screen = args._[1] || 'start';
  const sim = simulate(parseAt(args.at), args.scenario || 'happy', { autoApprove: !!args['auto-approve'] });
  const opts = { variant: (args.variant || 'A').toUpperCase(), item: args.item, sel: 0 };
  let out = render(screen, sim, opts, 200, 200).join('\n');
  if (!process.stdout.isTTY || args['no-color']) out = strip(out);
  console.log(out);
  process.exit(0);
}

// ───────────────────────────── interactive player ─────────────────────────────

if (!process.stdout.isTTY) {
  console.log('Run this in a terminal (it needs a TTY), or use: node pf-prototype.mjs print <screen>');
  process.exit(1);
}
const SCREENS = ['start', 'status', 'runs', 'logs', 'approval', 'exits', 'dryrun'];
const SCENARIOS = ['happy', 'quarantine', 'usage-limit'];
const st = { screen: 'start', variant: (args.variant || 'A').toUpperCase(), speed: 20, paused: false, scenario: args.scenario || 'happy', sel: 0, item: null, scroll: 0, acc: 0 };
let sim = new Sim(st.scenario);

const out = process.stdout;
out.write(`${ESC}?1049h${ESC}?25l`);
const bye = () => { out.write(`${ESC}?25h${ESC}?1049l`); process.exit(0); };
process.stdin.setRawMode(true);
process.stdin.resume();
process.stdin.setEncoding('utf8');
process.stdin.on('data', (k) => {
  const keys = Object.keys(VARIANTS);
  if (k === 'q' || k === '\x03') return bye();
  if (k === '\x1b[C') st.variant = keys[(keys.indexOf(st.variant) + 1) % keys.length];
  else if (k === '\x1b[D') st.variant = keys[(keys.indexOf(st.variant) + keys.length - 1) % keys.length];
  else if (k >= '1' && k <= '7') { st.screen = SCREENS[Number(k) - 1]; st.scroll = 0; }
  else if (k === ' ') st.paused = !st.paused;
  else if (k === '+' || k === '=') st.speed = Math.min(200, st.speed * 2);
  else if (k === '-') st.speed = Math.max(1, st.speed / 2);
  else if (k === 'a') sim.answer('approve');
  else if (k === 'r') sim.answer('reject');
  else if (k === 's') sim.stop('user');
  else if (k === 'R') sim.resume();
  else if (k === 'c') { st.scenario = SCENARIOS[(SCENARIOS.indexOf(st.scenario) + 1) % SCENARIOS.length]; sim = new Sim(st.scenario); }
  else if (k === 'n') sim = new Sim(st.scenario);
  else if (k === 'i') { const ids = [null, ...ITEMS.map((i) => i.id)]; st.item = ids[(ids.indexOf(st.item) + 1) % ids.length]; }
  else if (k === '\x1b[A') { if (st.screen === 'start' && st.variant === 'D') st.sel = (st.sel + 4) % 5; else st.scroll = Math.max(0, st.scroll - 3); }
  else if (k === '\x1b[B') { if (st.screen === 'start' && st.variant === 'D') st.sel = (st.sel + 1) % 5; else st.scroll += 3; }
  draw();
});
process.on('SIGWINCH', draw);

function bar(w) {
  const v = `${st.variant} · ${VARIANTS[st.variant].name}`;
  const scr = SCREENS.map((s, i) => (s === st.screen ? c('inv bold', ` ${i + 1} ${s} `) : ` ${i + 1} ${s} `)).join('');
  const l1 = ` PROTOTYPE  ◀ ${v} ▶  │${scr}`;
  const l2 = ` sim ${st.paused ? 'PAUSED' : `${st.speed}x`} · scenario ${st.scenario} (c) · space pause · +/- speed · a approve · r reject · s stop · R resume · n restart · i item filter · ↑↓ · q quit`;
  return [c('bgGray white', pad(trunc(l1, w), w)), c('bgGray white', pad(trunc(l2, w), w))];
}

function draw() {
  const w = out.columns || 120, h = out.rows || 40;
  const room = h - 2;
  let L = render(st.screen, sim, { variant: st.variant, item: st.item, sel: st.sel }, w, room);
  if (L.length > room) {
    const maxScroll = L.length - room;
    if (st.screen === 'logs' || (st.screen === 'start' && st.variant === 'C')) L = L.slice(-room);
    else { st.scroll = Math.min(st.scroll, maxScroll); L = L.slice(st.scroll, st.scroll + room); }
  }
  let buf = `${ESC}H`;
  for (let i = 0; i < room; i++) buf += trunc(L[i] ?? '', w) + `${ESC}K\n`;
  buf += bar(w).join('\n');
  out.write(buf);
}

setInterval(() => {
  if (!st.paused) {
    st.acc += st.speed / 10;
    while (st.acc >= 1) { sim.tick(); st.acc--; }
  }
  draw();
}, 100);
