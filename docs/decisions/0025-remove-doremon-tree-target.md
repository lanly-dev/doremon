# 0025 Remove the Doremon tree profile target

- Date: 2026-12-17
- Status: accepted

## Context

The Profile tab had a `Profile Doremon` button for Doremon's own process tree.
The Processes table already lists Doremon, so a user can pick its process or
group row there with the same menu as any other target. The tree added parent
PID data and a second selection path for a case the table already covers.

## Decision

Remove the `Profile Doremon` button and the tree target. Profile targets are a
process or a process group, chosen from the Processes context menu. The header
is only the target label: the process and PID or `<name> group · N processes`.
The Windows scanner no longer reports `ppid`, and drops the toolhelp parent map
and the fallback CIM parent query. The empty message, Help text and terminology
no longer mention the tree.

Carried by `resources/js/app.js` (`profileTargetProcesses`,
`profileTargetLabel`, `setProfileTarget`, `renderProfile`, `wireProfileUi`),
`resources/index.html`, `resources/styles.css`,
`resources/native/scanner.ps1`, `resources/native/scanner.sh`,
`resources/js/scanner.js`, `README.md` and `docs/how-it-works.md`.

## Consequences

- Doremon can still be profiled by picking its process or group row in
  Processes; the group target adds up its processes.
- The scanner P row ends at `user`; `ppid` is no longer sent or parsed.
- The Profile empty message no longer offers a target action.
- The tree-target rules of 0022 are superseded by this record.
