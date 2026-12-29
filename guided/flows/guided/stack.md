# The stack of a new app

What an app is built with when the repo has no code yet; in a repo that has code, the code decides instead. It is
**settled: never ask the user about it**. If what they start from names something else for a part, such as another
database, that wins for that part, without a question. The two commands of the gates below work either way.

## The parts

One repo, with npm workspaces, on Node 22 (`.nvmrc`), in strict TypeScript everywhere:

| Folder | What it is | Built with |
| --- | --- | --- |
| `apps/mobile` | The app, for iPhone | Expo with Expo Router |
| `apps/api` | The backend | Fastify, started with `tsx`; SQLite through Drizzle and `better-sqlite3` when something has to be stored |
| `packages/shared` | Every request and response, as schemas both sides use | zod |

- Leave out `apps/api` and `packages/shared` when nothing in the plan needs a backend, such as an account,
  data shared between devices, or a service whose key must stay secret.
- Use the current stable versions. Take the Expo ones from `npx expo install`, so that they fit together.
  That goes for `react-native-reanimated` and `react-native-worklets` too: Expo Router brings them, and npm would pick
  versions the iPhone build fails with. Install them yourself, also when no code uses them.
- `apps/mobile/app.json` has an `ios.bundleIdentifier`, so that the tester can build the app unattended.
- The app finds the backend through the launch argument `apiUrl` (`Settings.get("apiUrl")` from `react-native`), else
  `EXPO_PUBLIC_API_URL`, else `http://localhost:3000`. The backend takes its port from `PORT` and its database file from
  `DATABASE_FILE`. So the tester can run the app several times side by side.
- The one client in `src/api/` handles what goes wrong for every request: when the backend refuses the saved login (401),
  it deletes the login from the phone and the app shows the sign-in screen; when there is no connection or an error, the
  screen gets an error it can show, with a way to try again.
- A secret, such as the key of an outside service, is only ever read by the backend, from a git-ignored
  `.env`. `.env.example` is committed, and names each one without its value.
- `.gitignore` has at least `node_modules`, `.env`, `.expo`, `dist`, `coverage`, `reports`, `stryker-tmp`, the database file, and
  `apps/mobile/ios` and `apps/mobile/android`, which Expo generates.

## Where the code goes

By feature, and inside a backend feature by layer. A feature is a thing the user has a word for, such as
`food` or `orders`, never a kind of file:

```
apps/api/
  src/server.ts                     starts it; nothing else
  src/app.ts                        builds the Fastify app: plugins, and one register() per feature
  src/features/orders/
    orders.routes.ts                HTTP only: reads the request, calls the service, answers
    orders.service.ts               the rules, in plain TypeScript
    orders.repository.ts            every query of this feature
  src/database/{schema,database}.ts the tables, and opening the database
  migrations/                       generated, and committed
apps/mobile/src/
  app/                              routes only: each file shows one screen of a feature
  features/orders/                  its screens, components, hooks and calculations
  components/                       what several features show
  api/                              the one client that talks to the backend
  lib/                              small helpers without a screen
packages/shared/src/orders.ts       its requests and responses
```

- A layer with nothing to do is left out: a feature that stores nothing has no repository.
- One feature uses another through its service, never through its repository.
- A file stays in its feature until a second feature needs it.

**ESLint keeps the layers**, so the skeleton has these rules from the start, after every other block of
`eslint.config.mjs`:

```js
const layer = (files, group, message) => ({ files, rules: { "no-restricted-imports": ["error", { patterns: [{ group, message }] }] } });

layer(["apps/api/src/features/**/*.routes.ts"], ["**/*.repository*", "**/database/**", "drizzle-orm", "drizzle-orm/**"], "Routes call a service."),
layer(["apps/api/src/features/**/*.service.ts"], ["fastify", "**/*.routes*", "**/database/**", "drizzle-orm", "drizzle-orm/**", "../*/*.repository*"], "A service holds the rules: no HTTP, no SQL, and another feature only through its service."),
layer(["apps/api/src/features/**/*.repository.ts"], ["fastify", "**/*.routes*", "**/*.service*", "../*/*.repository*"], "A repository only reads and writes its own feature's data."),
layer(["apps/mobile/src/app/**/*.{ts,tsx}"], ["**/api/**"], "A route only shows a screen of a feature."),
layer(["apps/mobile/src/features/**/*.{ts,tsx}"], ["**/app/**"], "A feature doesn't know the routes."),
layer(["apps/mobile/src/{components,api,lib}/**/*.{ts,tsx}"], ["**/app/**", "**/features/**"], "Shared code doesn't know the features."),
```

## The database

- The tables are in `src/database/schema.ts`, in Drizzle's words. **No `CREATE TABLE` or `ALTER TABLE` is
  written by hand.**
- `apps/api/drizzle.config.ts` is
  `defineConfig({ dialect: "sqlite", schema: "./src/database/schema.ts", out: "./migrations" })`. After each
  change of the schema, `npm run migration -w apps/api` (`drizzle-kit generate`) writes the migration, and
  it is committed with the change. A migration that is on the main branch is never edited.
- Opening the database runs the migrations that are missing, with `migrate` from
  `drizzle-orm/better-sqlite3/migrator`, in the tests' in-memory database too. So a database that already has
  data gets the change and keeps its rows.
- Queries go through Drizzle. SQL by hand, with its `sql` tag, only where Drizzle can't say it.

## The gates

Two commands, from the repo root:

- `npm ci`: installs from the committed `package-lock.json`.
- `npm run gate`: typecheck, then lint (ESLint), then the tests, each over every workspace.

**The first issue is the skeleton**, and every other issue waits for it, directly or through another issue: the
workspaces above, each starting and with one real test, so that both commands pass, and a `CLAUDE.md` with the commands and
these conventions. Every later issue adds its tests to what `npm run gate` runs, and none makes a check weaker.

## Where the tests go

- **Backend**: through its routes, with Fastify's `inject()` and an in-memory database (Vitest).
- **App**: through its screens, with `renderRouter` from `expo-router/testing-library` and a fake `fetch`
  (Jest with `jest-expo`). No test lives in `apps/mobile/src/app/`, where every file is a route.
- **Shared**: the schemas, with Vitest.
- A calculation, on either side, also has tests of its own, with the numbers at its limits.
- No test needs the network, a secret or Docker, or depends on the time of day.

## Testing the tests

Mutation testing (Stryker) puts small mistakes into the code and looks whether a test notices. The run does it
beside `npm run gate`, **only for the lines an issue changed, never for the whole app**: the root has no script for
it. The skeleton sets it up, and at least **80 %** of the mistakes have to be noticed, in each workspace.

- Each workspace's `mutation` script is `stryker run`.
- `@stryker-mutator/core` with `@stryker-mutator/vitest-runner`, and `@stryker-mutator/jest-runner` for the app.
- Each workspace has a `stryker.config.json`:

```json
{
  "testRunner": "vitest",
  "coverageAnalysis": "perTest",
  "reporters": ["clear-text", "json"],
  "tempDirName": "stryker-tmp",
  "incremental": true,
  "concurrency": 4,
  "thresholds": { "high": 90, "low": 80, "break": 80 },
  "mutate": ["src/**/*.ts", "!src/server.ts", "!src/environment.ts", "!src/**/*seed*.ts", "!src/database/**"]
}
```

Left out of the count is only what makes noise, and nothing is added to this list to reach the bar:

| Workspace | Left out |
| --- | --- |
| `apps/api` | starting it, its settings, the test data, and the tables, as above |
| `packages/shared` | `src/index.ts`; the wording of messages (`"mutator": { "excludedMutations": ["StringLiteral"] }`) |
| `apps/mobile` | every `.tsx`, which its screen tests cover; `src/theme.ts`; the wording of messages, as above |

The app needs two more things, or Stryker finds no tests: in its config `"testRunner": "jest"` and
`"jest": { "enableFindRelatedTests": false, "config": { "testEnvironment": "<rootDir>/stryker-environment.cjs" } }`,
and that file:

```js
const { mixinJestEnvironment } = require("@stryker-mutator/jest-runner");
module.exports = mixinJestEnvironment(require(require("jest-expo/ios/jest-preset.js").testEnvironment));
```
