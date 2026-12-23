# 0029 Release check script

- Date: 2026-12-23
- Status: accepted

## Context

The footer commit stamp and the tray icon repair were checked by hand after
each build: launch the exe, read the footer, delete the tray icon and run the
helper. A build from a dirty tree also shows a label that does not describe
released code. A small repeatable check should catch a wrong stamp or a broken
tray helper before a release.

## Decision

Add `scripts/release-check.mjs` behind `npm run release-check` (Windows only).
It stops when `git status --porcelain` is not empty, builds with
`scripts/build.mjs --clean`, keeps `dist/doremon/.storage` across the build,
and checks `resources/js/build-info.json` for the current commit with
`dirty: false`.

It copies the exe to a temp folder so saved preferences stay untouched, starts
it visible, and reads the footer text through Windows UI Automation. The label
must equal `v<version> · <short commit>`. Then it hides the window and deletes
icon ID 1000 on Doremon's window with `NIM_DELETE`, runs
`resources/native/tray.ps1` with the tray PNG, and expects
`Shell_NotifyIconGetRect` to find the icon again. When a tray mod or shell
cache keeps reporting the deleted icon, the check runs the helper on a fresh
`Neutralinojs_webview` window with no icon instead.

## Consequences

- The release check needs a clean commit and a quit Doremon from `dist/`,
  because the build replaces that executable. A window opens briefly while
  the footer is read.
- `dist/` keeps the new build and the saved preferences; test files and the
  test app go away at the end.
- Tray mods that cache icons hide the missing state after delete. The fallback
  still exercises the helper's add path, but it does not prove the real app
  icon was restored in that environment.
- `docs/how-it-works.md` describes this under "Release check".
