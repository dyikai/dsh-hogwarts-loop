# Project Instruction Compliance

This is the shared policy for Albus, Harry and Severus, including manual tasks,
standalone reviews, repairs, guided work and closeout changes. It does not
grant filesystem access, add a role or create a new approval process.

## Resolve the target and read originals independently

1. Start with the user's target, spec and actual affected paths on the selected
   execution host, not the plugin directory or session `cwd`. From an existing
   directory **inside the target**, `git -C "<target-dir>" rev-parse --show-toplevel`
   can verify a Git root, even when working above or below it. For planned paths
   use an existing ancestor inside the target. Check the project's own boundary
   for non-Git projects, configured markers and nested repositories. Resolve each
   repository separately. Surface material ambiguity rather than guessing.
2. Map intended files (both sides of moves, including new directories) to the
   ancestor chains **from that root through each affected directory**. Inspect only
   those chains, not siblings or the whole repository. Each role verifies scope
   and reads the applicable original instructions itself. Automatic loading, old
   context, the `project` summary and another role's report are not substitutes.
3. Respect the effective DSH configuration and higher-priority instructions.
   Workspace guidance cannot override system, developer or direct user instructions.
   More specific rules take precedence over broader ones **within their scope**;
   retain compatible requirements. Resolve any explicit overrides at the effective
   priority. Report unresolved material conflicts with paths, rules and affected
   decisions; pause affected work until resolved. Do not invent precedence.

**Native DSH behavior.** With the standard agent-instructions plugin, the
user-global chain precedes the project chain (default marker `.git`), root to
working directory. Default project candidates are `AGENTS.md`, `CLAUDE.md`, then
additive local overlays `AGENTS.local.md`, `CLAUDE.local.md`. Identical trimmed
content in one directory is rendered once. Root markers and candidate lists
are configurable. Successful structured reads/writes/edits can expose deeper
rules; shell navigation is not discovery. Refresh is not a watcher. Budget limits
or read failures may leave instructions missing, truncated or stale. Check the
actual host, global and custom rules where applicable.

**Loop supplement.** Also look for `AGENTS.override.md`. It is **not** a default
DSH candidate. Read it to establish applicability under explicit project/user
policy or configured host candidates. Apply an authorized override only to the
rules and paths it covers. Its filename alone never masks a sibling `AGENTS.md`
or grants higher priority. Check custom candidates directly.

## Optional read-only lookup

From the role's authorized shell, quote the absolute script and verified target
paths. Supply root-relative directories (including planned ones, `.` for root).

```sh
node "<skill>/scripts/project-instructions.mjs" "/absolute/target" "src/core" "tests"
```

The Node 20+ helper emits `root`, `directories`, candidate `instructions` paths
and a `stamp` over root, scope and nonempty candidate sources. It does not infer
the target, parse policy, inspect global/custom settings or write state. Read
the originals and filter the list before dispatch. Track any additional sources
and changes in applicability separately; a matching stamp alone is not proof.
If the script or Node is unavailable, use authorized direct inspection. For
symlinks, oversized sources or lookup errors, verify directly within permissions;
never follow a path outside authorization. An unreadable or incomplete source
is not absent: report the gap and do not assume compliance. When absence is
verified, record “none” briefly and continue without creating AGENTS.md or
requiring extra approvals.

## Apply and refresh

- **Albus before decomposition:** extract applicable mandatory naming, comments,
  formatting/style, architecture/layering, dependency direction, directory layout,
  testing, build, documentation and security rules. Separate advice and personal
  preferences. Map requirements by scope to checkpoint acceptance, existing
  Fast/Full Gates where automatable and explicit code reading otherwise.
- **Every handoff:** send the current `project` via `hogwarts_dispatch` to Harry
  and Severus, including later checkpoints, fixes, probes, re-reviews and guided
  work. Include the relevant constraints in advisor briefs. Pass absolute `root`,
  affected `directories`, applicable `instructions` (both lists root-relative),
  scoped mandatory `constraints` and `stamp` when available. Use empty lists for
  verified absence of rules. Summarize, don't copy entire sources. `root` does
  not change `cwd` or permissions. For multiple targets provide each additional
  scope explicitly in the brief. Without `project`, rediscover; never inherit an
  old scope by default. If a reference is unavailable, have Albus relay it.
- **Refresh** before touching a new directory, on resumption, at delivery, review
  and before approval. Compare presence and reliable change metadata or fresh
  fingerprints with your own last read. Reuse unchanged originals only while
  available to that same role. If uncertain, reread. On scope expansion, addition,
  edit, removal, changed override, configuration or host change, read newly
  effective rules and notify Albus. Refresh the brief and reassess affected
  acceptance, implementation, gates, ablation evidence and independent review.
  Repeat affected checks before relying on them; keep unaffected evidence and
  all counters. Never reuse a stale PASS.
- **Harry and Severus separately:** check the actual final diff against the
  agreed baseline, including staged, unstaged, new, removed, moved and untracked
  deliverables. Inspect contents, not just names. In Git supplement scoped diffs
  with `git status --short --untracked-files=all -- <paths>`. Include related
  code and repair effects. Distinguish checkpoint-introduced, repair-introduced
  and pre-existing issues. Leave unrelated historical violations alone.
- Never edit, delete, bypass or weaken instructions to pass, even during ablation.
  Working behavior, convenience, green gates or completed experiments cannot excuse
  a breach. Accept an exception only if the effective rule permits it and an
  authorized party explicitly grants it. Record authority, rule, scope and reason.
  No self-waiver, waiver of a confirmed P1 or substitute for mandatory human approval.

## Decide and report

Keep **Project Compliance** concise, tied to the current code snapshot and rule
scope. Harry fixes self-discovered mandatory breaches before delivery unless
validly exempt; report blocked work honestly. Each delivery and repair names
paths read, key mandatory rules, checks/results, violations, valid exemptions
and unverified items. Reference unchanged details instead of repeating them.

Severus independently checks every applicable requirement on initial, standalone
and repair reviews. For each violation cite the **instruction path and rule,
affected file:line, actual behavior, scope and applicability, severity and
evidence status**. For missing checks cite the obligation and inadequate proof.
Use [review-contract.md](review-contract.md) for admission, independent validation
before any reviewer-requested repair, and independent re-review after it.

- **P1**: actual blocking correctness or security impact.
- **P2**: other mandatory violations (including naming, comments, formatting and
  style) or missing required compliance verification. Static comparison suffices.
- **P3**: advice only; no approval block or automatic repair.

Report one conclusion per review, in order:

- **FAIL**: an independently confirmed mandatory breach remains unresolved.
- **UNVERIFIED**: required compliance proof is missing, including unresolved scope,
  unreadable rules or pending validation of a blocking compliance candidate. An
  optional verification request or speculation cannot cause this status.
- **PASS**: all applicable mandatory rules are satisfied, including valid exceptions.
  Verified absence of applicable rules qualifies.

Update the conclusion after validation, refutation, exemption or closure. Albus
matches both reports to the **same final snapshot and effective instructions**.
Only a current PASS permits checkpoint APPROVE; missing or stale required evidence,
FAIL or UNVERIFIED requires REQUEST-CHANGES. A problem-scoped PASS is not
checkpoint approval.
