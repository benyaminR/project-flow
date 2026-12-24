# The stack of a new app

What an app is built with when the repo has no code yet. It is **settled: never ask the user about it**,
and never offer another one. In a repo that has code, the code decides instead, and this file does not count.

If what the user starts from names something else for a part, such as another database, that wins for
that part, without a question. The two commands of the gates below have to work either way.

## The parts

One repo, with npm workspaces, on Node 22 (`.nvmrc`), in strict TypeScript everywhere:

| Folder | What it is | Built with |
| --- | --- | --- |
| `apps/mobile` | The app, for iPhone | Expo with Expo Router |
| `apps/api` | The backend | Fastify, started with `tsx`; SQLite through `better-sqlite3` when something has to be stored |
| `packages/shared` | Every request and response, as schemas both sides use | zod |

- Leave out `apps/api` and `packages/shared` when nothing in the plan needs a backend, such as an account,
  data shared between devices, or a service whose key must stay secret.
- Use the current stable versions. Take the Expo ones from `npx expo install`, so that they fit together.
- `apps/mobile/app.json` has an `ios.bundleIdentifier`, so that the tester can build the app unattended.
- The app finds the backend through `EXPO_PUBLIC_API_URL`, by default `http://localhost:3000`.
- A secret, such as the key of an outside service, is only ever read by the backend, from a git-ignored
  `.env`. `.env.example` is committed, and names each one without its value.
- `.gitignore` has at least `node_modules`, `.env`, `.expo`, `dist`, `coverage`, the database file, and
  `apps/mobile/ios` and `apps/mobile/android`, which Expo generates.

## The gates

The repo's gates run two commands from the repo root, and the agents make them work:

- `npm ci`: installs from the committed `package-lock.json`.
- `npm run gate`: typecheck, then lint (ESLint), then the tests, each over every workspace.

**The first issue is the skeleton**, and every other issue waits for it, directly or through another
issue: the workspaces above, each starting and with one real test, both commands green, and a `CLAUDE.md`
with the commands and these conventions. Every later issue adds its own tests to what `npm run gate` runs.
No issue takes a check out of it, or makes one weaker, to get it green.

## Where the tests go

- **Backend**: through its routes, with Fastify's `inject()` and an in-memory database (Vitest).
- **App**: through its screens, with `renderRouter` from `expo-router/testing-library` and a fake `fetch`
  (Jest with `jest-expo`). No test lives in `apps/mobile/app/`, where every file is a route.
- **Shared**: the schemas, with Vitest.
- No test needs the network, a secret or Docker, or depends on the time of day.
