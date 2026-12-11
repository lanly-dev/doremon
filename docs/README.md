# Doremon docs

`README.md` is the short user page. This folder holds the technical record.

- [`how-it-works.md`](how-it-works.md) — scanner, snapshot protocol, Windows
  enumeration, single instance, notification setup, storage and build internals.
- [`decisions/`](decisions/) — one numbered record per design decision, with the
  context, the choice and its consequences.
- [`todo.md`](todo.md) — ideas kept for later; nothing there is planned or
  started.

## Adding a record

1. Copy [`decisions/TEMPLATE.md`](decisions/TEMPLATE.md).
2. Name it `NNNN-short-title.md`, using the next free number.
3. Fill in the context (what forced a choice), the decision and its
   consequences.
4. Link the code files and constants the record talks about.

A record is not rewritten when a later choice changes the rule. Add a new
record and mark the old one `superseded by NNNN`. The history is the point.

Update `how-it-works.md` in the same change that alters behavior it describes.
A behavior change is not finished while the matching doc still describes the
old behavior.
