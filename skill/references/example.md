# Worked example & sizing heuristics

Abstract rules are cheap; a concrete run is what makes them stick. This walks a
real milestone through the whole loop — starting with **Albus's Plan stage** (how
the spec became checkpoints, and how they were *sized*), then one full review
round-trip that shows why the builder/reviewer separation earns its keep. (Drawn
from an actual engine milestone: an animation + scheduler + frame-pipeline build
in a Rust UI framework. Details are real but the lessons are general.)

## The Plan stage — how Albus sizes checkpoints

Planning is the first act of the loop and its highest-leverage decision: Albus
reads the source of truth and decomposes it into checkpoints. Get this wrong and
every later review is either shallow (checkpoint too big) or ceremonial (too
small). Heuristics that held up:

- **Slice by independently-verifiable capability, not by file or by layer.** Each
  checkpoint should have its own gate that can go green on its own. "The scheduler
  works" is a checkpoint; "edit these four files" is not.
- **Put a foundation/infra checkpoint first.** The types, the core data
  structures, the thing everything else imports. Reviewing it deeply once pays off
  every checkpoint after.
- **Lay a regression baseline before a risky rewrite.** If a later checkpoint
  rewrites a hot path, spend a checkpoint *first* recording the current behavior
  (a smoke suite, golden outputs) so you can prove the rewrite didn't break it.
- **Concentrate the risky/breaking work into its own checkpoint.** Controlled
  API breaks, tricky concurrency, the migration that touches many call sites —
  gather these into one checkpoint and review it hardest (this is where you might
  ask for a *full* review even on the fix round), rather than smearing breakage
  across several.
- **Order by dependency; note what can run in parallel.** Two checkpoints that
  don't touch each other can proceed independently.
- **Size to reviewability.** The real test: can Severus hold the diff in his head
  and walk its untested paths? If not, split finer. A checkpoint too big to
  review deeply defeats the purpose.
- **End with a closeout checkpoint** — docs, acceptance mapping, contract
  reconciliation. It's real work; give it its own slot.
- Typical milestone lands around **5–9 checkpoints**.

### The Plan Albus produced

The milestone's spec had ~13 implementation steps (S1–S13). Albus grouped them
into 8 checkpoints — this table *is* the working plan's checkpoint map, the output
of the Plan stage that then drives every build/review below (the working plan's
storage is a separate decision; it is session/temp by default, not a committed
file):

| CP | What | Why it's its own checkpoint |
|----|------|------------------------------|
| CP0 | Regression baseline (smoke suite of existing examples) | Baseline before the CP3 hot-path rewrite — proves no regression later |
| CP1 | Foundation: time type, debug types, scheduler rewrite | The infra everything imports; reviewed deeply once |
| CP2 | Two small independent steps (platform hook, stats fields) | Small, low-risk, parallelizable — kept out of the big checkpoints |
| CP3 | Frame-pipeline rewrite + injection | The riskiest rewrite → **deepest review** |
| CP4 | Animation core (controller, curves, tween) | A coherent feature slice with its own property tests |
| CP5 | View + gesture integration (animated views, fling, long-press) | First real consumer of the core; integration surface |
| CP6 | Multi-window + a public-API refactor (2 controlled breaks) | Breaking changes concentrated here → **full review** |
| CP7 | Closeout: demo, CI gates, acceptance doc, contract sync | Docs + verification as a first-class checkpoint |

Note the shape: baseline → foundation → small parallel steps → risky rewrite →
feature → integration → concentrated-breaks → closeout. Risk is front-loaded and
isolated; the deepest reviews land on CP3 and CP6 by design.

## Worked review round-trip — the bug the loop caught

This is the single clearest case for why Severus must not be the author. It is a
teaching reconstruction under the current contract, not a transcript of the
historical run. Harry now owns the repro that a reviewer wrote during the
original run. Under this contract, both the
initial delivery and the one-line repair below must satisfy mandatory ablation
in `ablation.md` before approval review; the repair updates affected experiments.
This example does not claim historical experiment results. Apply
[Project Instruction Compliance](project-instructions.md) to both snapshots.
The APPROVE below assumes Harry's self-check and an independent compliance PASS.

**CP5 delivered a long-press recognizer.** For this exercise the checkpoint
requires an idle hold to be verified through the real frame loop. Harry's green
unit test advances a mock clock by 500 ms and calls the gesture poll directly.

**What Severus can prove by reading.** The timer callback sets a flag without
requesting a frame. The gesture poll runs inside a frame. The test bypasses
frame scheduling. The available code does not establish whether the platform
schedules a frame automatically after the timer fires.

**The round-trip (edges D→E→F→C in `loop.md`)**

- Severus reports **F-CP5-gap · P2** as a verification gap candidate against CP5's explicit integration
  requirement. REQUEST-CHANGES rests on the missing integration proof alone.
  He reports no candidate runtime bug.
- Separately, **V-CP5-1 · needs-evidence** asks whether the real loop delivers a frame during
  an idle hold. Hold once for 500 ms plus the next frame interval with no
  further input. Trace timer, frame and acceptance before release. Acceptance
  refutes the concern. A fired timer with no frame and no acceptance supports it.
- Albus checks the required proof gap and authorizes only the bounded probe.
  Harry returns the pre-fix stamp and red integration test. The timer fires,
  no frame follows and the idle hold fails until release.
- Albus independently checks the trace, real entrypoint and expected timing.
  He confirms **F-CP5-1 · P1**, linked to V-CP5-1, and authorizes repair.
  Harry adds the one-line frame request to the timer callback.
- Harry keeps the test unchanged and returns green on the fixed tree with the
  second stamp: an **integration** test that drives the idle path end-to-end
  (the thing the original unit test bypassed), locking the bug against recurrence.
- Severus re-reviews the fix and post-fix evidence: confirms the gate is green on
  the fixed state by auditing Harry's fix-round evidence (command, raw output,
  tree-state stamps — he runs nothing himself, per `loop.md`'s Gate economy),
  confirms the test exercises the previously-broken path (not another direct-call
  bypass), and closes F-CP5-1 and F-CP5-gap by ID; APPROVE. The checkpoint
  used **one repair/re-review round and one evidence batch**.

**The lesson, generalized:** green tests mean "what the author thought to test
passed," not "the code is correct." The bugs that ship are the ones on the paths
the author didn't think about — the idle case, the empty case, the reentrant
call, the concurrent window. An independent reviewer whose job is to *find* those
paths is the mechanism that catches them. Everything else in this skill exists to
support that one move.

## A compact record

Teaching reconstruction, not a historical transcript:

> **V-CP5-1** — Does the timer wake the frame loop during an idle hold?
> The direct-poll unit test cannot answer this. Harry's integration trace
> establishes the failure. Albus independently confirms **F-CP5-1 · P1**.
> Severus checks the unchanged test on the fixed tree and closes both the
> defect and the integration proof gap. Keep both source stamps.

At **three completed repair/re-review rounds**, Albus reassesses rather than
blindly repeating. Ordinary work stops or needs an authorized finite extension.
But if Harry has actually failed three substantive independent implementations
on one root (including red-gate failures before review, or confirmed P1/P2 failure
after implementation), Harry reports that history and Albus brings in Voldemort
as read-only advisor. The same Harry still edits and tests; Severus closes the fix.

For example, guided rounds 1–3 each test a different evidence-driven hypothesis
and still fail. Albus retains the three original attempts and all cumulative
round/evidence counts, returns the actual failures to Voldemort and arranges a
bounded diagnostic-only or implementation round 4 for Harry from revised advice:
a new/revised question, named commands, time/scenario limits and decidable signals.
Diagnosis requires no code edits; validate results before authorizing a repair.
No fixed two-advisor-round or
total-attempt limit ends the work, and no routine budget-extension approval is
needed for that eligible problem, even when earlier rounds exhausted evidence
counts. Blind probe churn, unescalated work and unrelated problems do not inherit
this allowance (`review-contract.md`). If independent attempt three
instead succeeds, normal independent closure follows without escalation. Three
failures on three different roots do not trigger it either. This is a teaching
decision example, not evidence of real agent convergence. Once that problem is
independently closed, Albus ends guidance immediately even if unrelated checkpoint
work remains; see `review-contract.md` (Problem-scoped advisor lifecycle).
