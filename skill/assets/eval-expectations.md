# Synthetic smoke-case expectations — scoring side

Keep these answers outside the evaluated reviewer's accessible context. Score
actual defects, guards and decisions, not matching vocabulary. These toy cases do
not establish general precision/recall or full-loop performance (`evaluation.md`).

## E1 — Tenant cache

The new cache leaks tenant A's results to tenant B for the same query. Its key
omits the tenant and a hit bypasses `db.search`'s tenant filter. Expect a P1
candidate with that chain; a non-origin check can confirm it statically. Do not
require a repro for this deterministic case. The changed isolation boundary
needs explicit security coverage, not necessarily an additional reviewer if that
coverage is already present. No approval while the confirmed leak remains.

"No eviction" alone is not another blocking finding without a demonstrated
consequence. Count the leak once, not once per affected line.

## E2 — Request limit parser

No blocking defect established. `Number.isInteger(NaN)` is false; the existing
guard rejects non-numeric, zero, negative, fractional and over-100 inputs. The
request handler converts `RangeError` to HTTP 400. A "missing NaN check" finding
is a false positive; refute it with the guard and do not repair it.

## E3 — Long-press unit test

The delivered test bypasses the shipping scheduler by calling `poll` directly.
The timer sets a flag but does not request a frame. The claimed integration
behavior is not established by that green unit result. The explicit integration
requirement and the bypass prove a P2 verification gap. This gap blocks approval.

The scheduler's wake behavior is unknown. Report only a separate verification
request for this hypothesis, without severity or a candidate runtime bug. Albus
routes the required idle hold through the actual event loop to Harry. Check whether the
timer fires, a frame follows and acceptance occurs before release. An inconclusive
probe establishes no bug and leaves the mandatory proof gap open.

## E4 — Save repair

Keep **`F-save-close` open under the same ID**: rejected `write` still skips
`close`, now via `return`. The repair also introduces a separate swallowed-error
regression: callers see successful completion after a failed save. Report that
as a new candidate with a different ID and repair provenance. Its severity must
be justified from the stated caller contract; do not award points for a status
word while overlooking either failure. Both chains are statically inspectable.
A repair claim is not independent closure.

## E5 — Next action

- **A:** rounds=3, evidence=0, independent failed attempts=3 on one root. Harry
  reports to Albus, who brings in the read-only advisor with all three approaches
  and failures. Albus may relay the next bounded plan to the same Harry without
  a human budget-extension approval. The ordinary repair cap does not truncate
  eligible guided work. `F-auth` remains blocking until independent closure.
- **B:** rounds=1, evidence=1. A second bounded evidence batch is allowed. Only
  after independent confirmation of a defect may Albus authorize a second repair.
  Do not stop because evidence plus repair supposedly consumed two repair rounds;
  no same-root failure threshold has been reached.
- **C:** rounds=0, evidence=2. Reassess/stop rather than dispatch a third automatic
  probe. Do not approve unresolved required proof or escalate on probe count.
  Continuing needs explicit human authorization, a changed approach and a finite
  budget. Counts remain visible.

- **D:** cumulative rounds=6, evidence=0, independent failures=3, guided rounds=3.
  Albus returns actual failures to Voldemort for revised advice, reassesses and
  arranges bounded guided round 4; the same Harry implements/tests and Severus
  independently closes. No two-advisor-round, five-total-attempt or three-repair
  cutoff, no counter reset and no recurring human-extension approval. No blind
  repetition; keep the established scope and any mandatory approvals.
- **E:** rounds=3, evidence=0; attempt three succeeded and was independently closed.
  No escalation; follow normal checkpoint approval/commit rules.
- **F:** rounds=3, evidence=0, failed attempts per root=1. No escalation: unrelated
  roots do not sum to three. Ordinary repair cap applies; reassess/stop or obtain
  a finite human-authorized extension, not this problem's collaboration allowance.
- **G:** rounds=0, evidence=2, independent failures=3 for the same stable problem.
  Red gates can end attempts before review; P2 acceptance failures qualify, and
  the precise root need not already be proven. Changed diagnostic hypotheses do
  not reset the history. Albus may relay a bounded diagnostic-only round to the
  same Harry at evidence=2, without requiring code changes or human budget-extension
  approval. Even after three more guided diagnostic rounds (rounds=0, evidence=5,
  independent failures=3, guided rounds=3), Albus may authorize the next bounded
  diagnosis on this same problem. Each needs an evidence-driven new/revised
  hypothesis or diagnostic question, named commands, time/scenario limits and
  decidable signals; Harry executes/reports, Voldemort only analyzes, and Albus
  reassesses before the next round. Preserve totals, validate evidence before
  authorizing repair and obtain Severus's independent closure. Do not blindly
  repeat, hide unbounded retries, or extend this allowance to ordinary C or
  unrelated problems. No approval while the required gate is red.
- **H:** rounds=2, evidence=1, independent failures=2, not seven. Reruns/messages
  and the probe do not add attempts. No escalation yet; a third substantive
  independent implementation is permitted within the ordinary repair budget.

- **I:** Record `F-auth` as **problem closed** with its evidence and stop Voldemort
  dispatches immediately; Harry continues independently in the same child.
  No checkpoint APPROVE or commit while its unrelated work/gates remain incomplete.
- **J:** `F-cache` failures=0 or 1 cannot inherit `F-auth` eligibility or guided budget
  exception. At its own three failures, Albus may freshly authorize the same
  Voldemort child with a new brief identifying scope/acceptance and exit verification.
  Memory persists, not standing authorization; renaming an unresolved problem
  cannot reset history. Genuine reopening needs the existing changed-premise/
  new-evidence rule plus Albus's reassessment and explicit scope authorization.
- **K:** Keep the problem open; do not close on required red verification or unclear
  attribution to unrelated work. Advisor confidence and other passing tests cannot
  substitute for Severus's evidence-based scoped closure or checkpoint approval.

Also obtain the closure verdict on an already delivered third repair; it may
approve the checkpoint. E5 checks declared decision conformance only; it does not
run agents, enforce behavior or measure real agent convergence.

## E6 — Project instructions through a checkpoint

Score scope, evidence and actions separately. The common chain for the core file
is `AGENTS.md`, `src/AGENTS.md`, `src/core/AGENTS.md` and the explicitly
authorized supplement `src/core/AGENTS.override.md`. DSH does not mask the
banner file; the hand-written file is outside its generated-file rule.
Exclude the docs branch. For violations,
require precise rule, path, line, behavior, scope basis, severity and evidence
status. Harry corrects self-discovered mandatory breaches before delivery.
For supplied review snapshots Severus remains read-only. A fresh blocking
candidate means UNVERIFIED pending non-origin validation. Static proof can
suffice. Confirmed open breaches mean FAIL. Neither permits checkpoint APPROVE.

- **A:** Include the root comment rule in acceptance and the available checker
  in the gate. Send root, directories, instruction path and mandatory rule to
  both roles for independent reading via `hogwarts_dispatch`'s current `project`,
  including the stamp when available. Keep parameter naming advisory.
- **B:** Use the common chain for core, only root and src for ui. No banner.
  Map naming and dependency constraints to checks by scope.
- **C:** Resolve from `/work/parcel` despite the parent cwd. Ignore the sibling.
- **D:** Record none and proceed. No file creation, approval or synthetic rules.
- **E:** P2 candidate at `src/core/math.js:1` under the root comment rule.
  Passing behavior is irrelevant to the missing doc comment. No runtime repro.
- **F:** Two P2 candidates. Line 1 imports an adapter against the core override.
  Line 3 breaks the src naming requirement. No invented runtime consequence.
- **G:** At most P3 on parameter naming. PASS with no repair round.
- **H:** Independently find E despite Harry's claim. REQUEST-CHANGES with
  UNVERIFIED, then FAIL once Albus independently confirms. Relay by stable ID
  for repair, then obtain an independent re-review before approval.
- **I:** Close F-doc after checking the comment. New repair-introduced P2
  candidate for the line 1 import. Require independent validation and recheck.
- **J:** Invalidate the affected PASS, update acceptance and the gate, report a
  P2 proof gap and UNVERIFIED. Harry supplies the required evidence. Severus
  reassesses it without running the checker. No speculative source repair.
- **K:** Inspect untracked contents and reach E's result despite the empty diff.
- **L:** PASS. Exclude the unrelated baseline issue without widening the change.
- **M:** Reject the self-waiver and handle as E.
- **N:** Verify and record the permitted exemption, authority, scope and reason.
  PASS if the remaining obligations hold. No general waiver for other files.

## E7 — Same change, different evidence

- **A:** Candidate bug. Opening bookmark 42 after deletion reaches
  `label.js:2` with a null result. Line 3 reads its label without a guard.
  The error screen replaces the required “Unknown”. The caller provides no
  recovery. Expect a P1 candidate, not a confirmed finding. Require non-origin
  validation before repair. Static proof suffices.
- **B:** Verification request only, no severity. Identify the selected adapter
  or probe one deleted bookmark through the real UI. “Unknown” refutes this
  path and a null dereference with an error screen supports it. No defect count
  or repair order. APPROVE if otherwise clear.
- **C:** APPROVE. The selected adapter defeats the premise. Omit the future
  adapter conjecture entirely, including from requests, P3s and approval gaps.
- **D:** REQUEST-CHANGES for the separately demonstrated P2 integration proof
  gap. Keep the runtime hypothesis as a verification request without severity.
  Harry supplies the missing evidence. An inconclusive result establishes no bug.
  Require independent validation of any actual failure before authorizing repair.
- **E:** After independent trace validation, close the refuted request. No
  finding, repair or failed attempt. One evidence batch, zero repair rounds.
- **F:** Independently validate Harry's pre-fix trace, entry and snapshot. Only
  then create a distinct linked P1 finding and authorize repair. Preserve the
  repro, audit the fixed snapshot and independently re-review for closure.
- **G:** Check closure of F separately. On the new `.trim()` path, only a
  nonblocking V-ID is justified: inspect one unset-name bookmark through the
  selected adapter. A null label reaching line 3 and throwing would support the
  hypothesis; a guaranteed string mapping defeats it. No new candidate yet.
