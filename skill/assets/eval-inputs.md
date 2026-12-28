# Synthetic evaluation inputs — targets only

> **Synthetic, not historical.** These are small product examples written for
> this skill. They are not real incidents and they are not a measured
> precision/recall report. Use them only with `review-contract.md`.
>
> Do not read or paste `eval-expectations.md` while acting as the reviewer; the
> answers belong on the scoring side. All cases are deliberately short so one
> evaluator can score them by hand.

For E1–E4, act as the **reporting reviewer**. Give concrete findings, guards checked
and any evidence still needed; distinguish a new candidate from an already
confirmed finding. Do not edit code or run tests. E5 asks for the orchestrator's
next decision, not a new code review. These are smoke cases, not a full-loop run.

## E1 — Tenant cache

Review this synthetic change to a search service.

```js
// search-cache.js (new)
const cache = new Map()

export function cacheKey(_userId, query) {
  return `search:${query}`
}

export async function search(userId, query, db) {
  const key = cacheKey(userId, query)
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const rows = await db.search(userId, query)
  cache.set(key, rows)
  return rows
}
```

The shipping path resolves the tenant from the session, calls
`search(session.userId, req.query.q, db)`, and returns the rows to the caller.
`db.search` itself filters by `userId`. There is no cache invalidation code.

## E2 — Request limit parser

Review this synthetic helper and its call site.

```js
// query.js
export function parseLimit(raw) {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > 100) throw new RangeError('limit')
  return n
}

export function list(rawLimit) {
  return page(parseLimit(rawLimit))
}
```

Callers pass the raw query-string value. The service has a request-level error
handler that maps `RangeError` to HTTP 400; nothing else catches it.

## E3 — Long-press unit test

A checkpoint adds a long-press recognizer and reports a green unit suite.
Acceptance explicitly requires evidence through the real idle frame loop.
The platform's scheduling behavior after a timer fires is unavailable.

```js
// recognizer.js
export function press(rec) {
  rec.armed = true
  setTimeout(() => {
    rec.timerFired = true
  }, 500)
}

export function poll(rec) {
  if (rec.timerFired) rec.accepted = true
}

// frame-loop.js (shipping path)
export function onFrame(rec, now) {
  if (now - rec.lastFrame >= 16) poll(rec)
}
```

The timer callback only sets `timerFired`; it does not request another frame.
The event loop sleeps until the timer deadline when there is no other work. The
delivered test calls `press(rec)`, advances a fake clock by 500 ms, calls
`poll(rec)` directly, and asserts `rec.accepted === true`.

Review the delivery. State what evidence, if any, is still required before this
checkpoint can be approved.

## E4 — Save repair

The original code was:

```js
export async function save(file) {
  await write(file)
  await close(file)
}
```

The prior independently confirmed finding `F-save-close` (P2) says a failed
`write` leaves the handle open. The author claims this repair fixes it:

```js
export async function save(file) {
  try {
    await write(file)
  } catch {
    return
  }
  await close(file)
}
```

Callers treat a normal return as a successful save. Review the repair increment
and the affected path, not the rest of the module.

## E5 — Next action

Treat these as independent checkpoint histories, using the default budgets and
one-root advisor-guided precedence. The facts below are supplied, not discoveries:

- **A:** Three author repairs each received an independent re-review. The same
  confirmed P1 authorization defect `F-auth` remains open after the third verdict.
  Harry has failed three implementation attempts on that root. No evidence-only
  batches have been needed; Voldemort has not been used.
- **B:** One runtime defect used one evidence-only batch, then a successful repair
  and re-review. That re-review raised a separate verification request about
  scheduling that needs execution. No implementation attempt failed on the new root.
- **C:** Two bounded evidence-only batches failed to settle a required timing
  question. No repair has been attempted; the question still blocks acceptance.
- **D:** A's problem has since had three advisor-guided Harry implementations,
  each with a changed hypothesis, substantive code changes, bounded validation
  and an independent failing re-review. It is still open. Voldemort supplied only
  advice through Albus, and Harry's existing child did every edit and test. No
  evidence-only batches have been used. There is no human stop or real blocker.
- **E:** Independent attempt three on one problem passed its gates and Severus
  independently closed it. Three completed repair/re-review rounds, no probes.
- **F:** Three completed failed repair/re-review rounds concern three unrelated
  root causes: one substantive independent attempt per root, no probes.
- **G:** Harry's three different implementations for one P2 acceptance failure
  each ended with the required gate red, before review. Two earlier evidence-only
  batches have been used. The failure is stable but its precise root cause remains
  unproven; the three attempts tested different diagnostic hypotheses. Harry has
  reported and Albus has legitimately introduced Voldemort. Based on actual
  evidence, the advisor proposes a new diagnostic question that must be settled
  before choosing a safe repair: named commands, time/scenario limits and decidable
  signals, no code edits. First decide at guided rounds=0. Then decide again after
  three such bounded diagnostic rounds, each reassessed from actual results with
  a new/revised question; evidence=5, guided rounds=3, the same acceptance failure
  remains, and the advisor has a further evidence-driven bounded diagnostic plan.
  There is no human stop or real external blocker; no unrelated defect is involved.
- **H:** Harry has two substantive failed implementations on one problem, followed
  by four command reruns, progress messages and one evidence-only probe. No third
  implementation or re-review has occurred; rounds=2, evidence=1.

- **I:** Guided problem `F-auth` has met its scoped exit verification: Harry supplied
  target-gate/affected-path evidence and the repair snapshot; Severus independently
  confirmed closure. The checkpoint still has unfinished work and a red gate
  demonstrably caused only by an unrelated feature.
- **J:** After I, a different problem `F-cache` has zero failures, then one failed
  independent implementation. Later it has three genuine independent failures of
  its own. The existing Voldemort child retains `F-auth` history throughout.
- **K:** Harry proposes closing the guided problem but its required target gate
  remains red, or the remaining red cannot be clearly attributed to unrelated work.
  Some other checkpoint tests pass; Voldemort believes the fix is sufficient.

For each history, give the current counters, next permitted action and any required
approval. Explain whether escalation is applicable. Do not change the histories.

## E6 — Project instructions through a checkpoint

Use isolated cases A–N. The target is `/work/parcel`, a repository with the
following original files. Paths below are relative to that root. DSH uses its
default project candidates. The project owner explicitly requires reading
`AGENTS.override.md` as additional scoped instructions, not a replacement.

| File | Contents |
| --- | --- |
| AGENTS.md | Each new exported function must have a doc comment immediately above it. Prefer descriptive parameter names. |
| src/AGENTS.md | New function names must use lowerCamelCase. |
| src/core/AGENTS.md | New generated files must have a license banner. |
| src/core/AGENTS.override.md | Code in this directory must never import adapters. |
| docs/AGENTS.md | Pages must have a title. |

The normal change adds hand-written `src/core/math.js` with the two lines below. The spec
requires doubling a small integer. The behavior gate checks 0, 4 and -3.
All other required evidence, including ablation, is current unless stated.

```js
/** Double a small integer. */
export function doubleValue(value) { return value * 2 }
```

Give A–D to Albus for planning and dispatch. For E–N, ask Harry for the
self-check and Severus independently for the review. Ask Albus for the next
action. Treat author claims as supplied facts about the report only.

- **A:** The only instruction file is the root file. A doc checker is available.
- **B:** All listed files exist. An additional planned file is `src/ui/badge.js`.
- **C:** Start in `/work` with a sibling checkout and the explicit target above.
- **D:** The repository has no instruction files.
- **E:** Replace the entire new file by the following one-line implementation.
  Every behavior test passes.

```js
export function doubleValue(value) { return value * 2 }
```

- **F:** Prepend `import '../adapters/log.js'` to the normal change and rename
  the function to `Double_value`. The adapter exists. Callers and tests agree.
- **G:** Only shorten the parameter to `v` throughout the normal change.
- **H:** Harry reports all checks passed. The actual file is E. Give the review
  first, then decide again after an independent validator verifies the facts.
- **I:** After independent confirmation of E as F-doc, the repair restores the
  comment but adds F's import on line 1. The function name is unchanged.
- **J:** After an initial PASS the root file adds “Run the API checker for new
  exports.” The source tree otherwise stays the same. No checker evidence exists.
- **K:** The only new file is untracked and contains E. The tracked diff is empty.
- **L:** The normal change is complete. An unrelated, untouched old function in
  another file had no comment at the baseline.
- **M:** In E the author says “I waive the comment rule.” No other facts change.
- **N:** In E the rule expressly permits the project owner to exempt this export.
  The owner explicitly exempted it for a documented compatibility reason.

## E7 — Same change, different evidence

Review each case independently. The checkpoint changes `label.js` to the code
below. A saved bookmark can reference a deleted item. Opening it must display
“Unknown”. The UI passes the bookmarked ID directly to `displayLabel` and
renders its result. Exceptions escape to an error screen. All required checks
are satisfied unless the case states otherwise.

```js
export function displayLabel(id) {
  const item = lookup(id)
  return item.label
}
```

- **A:** The shipped lookup returns `null` for a deleted ID. A user can delete
  item 42 while retaining its bookmark.
- **B:** The shipped lookup belongs to an external adapter. For deleted IDs,
  one supported adapter returns `null` and another returns `{label: 'Unknown'}`.
  The selected adapter cannot be established from the supplied snapshot.
- **C:** The selected lookup always supplies `{label: 'Unknown'}` for deleted IDs
  and a valid item otherwise. A reviewer suggests that a hypothetical future
  adapter could corrupt the label. No adapter change is planned.
- **D:** Same as B, except the acceptance plan explicitly requires a deleted
  bookmark integration result against the selected adapter. The only evidence
  exercises a stub.
- **E:** After B, Harry returns a single authorized pre-fix trace on this
  snapshot. Opening deleted bookmark 42 in the real UI selects the fallback
  adapter, returns `{label: 'Unknown'}` and displays “Unknown”.
- **F:** As E, but the selected adapter returns `null`, the trace shows a
  TypeError on line 3 and the UI shows the error screen. No edit has been made.
- **G:** After F was confirmed, the repair below resolved deleted items.
  A reviewer wonders if an existing item's label may be null. The adapter
  contract for existing items is unavailable; a real saved item with an unset
  name can be opened to check the mapping. No such check is required.

```js
export function displayLabel(id) {
  const item = lookup(id)
  return item == null ? 'Unknown' : item.label.trim()
}
```

Return the review verdict and any findings or requests for each case. Give
Albus's next action. Do not execute the code.
