Read the test setup of this repo, `.project-flow/test-setup.md`, and say how to start the app of
`{{run.branch}}` on this Mac, so that a tester can walk its test paths on an iOS simulator.

This worktree is fresh from git, with nothing installed. Write down, as commands run from the repo root:

- **The git-ignored files** the test setup names, such as `.env`: they are copied in from the developer's checkout
  first.
- **A Release build** for the iOS simulator, which needs no development server. It installs the dependencies first,
  such as `npm ci` and `pod install`; then, for an Expo app, `npx expo prebuild --platform ios` and `xcodebuild` with
  `-configuration Release -sdk iphonesimulator -derivedDataPath build`; for a native app, `xcodebuild` the same way.
  Say where the `.app` ends up, and its bundle id.
- **The backend**, as a command that stays in the foreground. On this Mac only (`localhost`), never on the internet,
  and never production.
- **Ready**: a command that succeeds once the backend answers, such as `curl -sf http://localhost:3000/health`.
- **The test data**, as the test setup fills it in.
- **The lanes**: test paths are walked side by side, each lane with a backend and test data of its own. Find out in the
  code how the backend takes its port and where its data is, and how the app takes the backend's address when it opens.
  Then use the lane's port, database and folder in the commands, also where the test setup names a fixed port or file.

When there is no test setup, or it lacks something the app needs to start, such as a test login or a value for a
git-ignored file, say what in `missing`: no test path is then tested, with that reason. What only some paths need, such
as a camera, goes in `limits`: the others are still tested. The microphone is no limit: the simulator hears the sounds the
Mac plays.
