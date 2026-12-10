# Project rules

## Commit messages

- No AI attribution, ever. Do not add `Co-Authored-By:` trailers for an
  assistant, "Generated with ..." lines, robot emoji signatures, or any similar
  footer to a commit message.
- A commit message describes the change and its motivation, nothing else.

## Knowledge base

- `README.md` is the short user page. Do not move internals back into it.
- Internals live in `docs/how-it-works.md`; design choices live in
  `docs/decisions/` as numbered records. Read the relevant record before you
  change a rule it describes.
- A behavior change updates the matching doc in the same commit. A new choice
  gets a new numbered record from `docs/decisions/TEMPLATE.md`; do not rewrite
  an old record, mark it `superseded by NNNN`.
- Keep each record short: context, decision, consequences, and the files or
  constants that carry the rule.
