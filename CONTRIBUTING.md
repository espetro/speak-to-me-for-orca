# Contributing

Use invented conversations in issues, screenshots and test fixtures. For a playback change, describe the voice, platform, expected result and what you heard.

From the repository root, use Node 22.18+ or 24 and run:

```sh
npm ci
orca plugin types .
npm test
npm run typecheck
orca plugin validate .
orca plugin check .
```
