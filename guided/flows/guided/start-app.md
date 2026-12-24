Read the test setup of this repo, `.project-flow/test-setup.md`, and say how to start the app of
`{{run.branch}}` on this Mac, so that a tester can walk its test paths on an iOS simulator.

This worktree is the run branch as it is, fresh from git: nothing is installed in it, so the build
command installs the dependencies first, such as `npm ci` and `pod install`. Read the test setup and
the repo, and write down, as commands run from the repo root:

- **The git-ignored files** the test setup names, such as `.env`: they are copied in from the
  developer's checkout before anything runs.
- **The backend**, as the test setup starts it, on this Mac only (`localhost`). Never one on the
  internet, and never production. A command that stays in the foreground: it is stopped once the last
  test path is walked.
- **Ready**: a command that succeeds once the backend answers, such as `curl -sf http://localhost:3000/health`.
- **The test data**, as the test setup fills it in.
- **A Release build** for the iOS simulator, which needs no development server: for an Expo app,
  `npx expo prebuild --platform ios` and then `xcodebuild` with `-configuration Release -sdk
  iphonesimulator -derivedDataPath build`; for a native app, `xcodebuild` the same way. And where the
  `.app` ends up, and its bundle id.

When the repo has no test setup, or it lacks something the app needs to start, such as a test login
or a value for a git-ignored file, say what in `missing`: the test paths are then not tested, with that
reason.
