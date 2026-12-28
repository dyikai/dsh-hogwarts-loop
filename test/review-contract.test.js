import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// Check the instructions and scoring side that ship with the tool. These are
// not simulated reviewer decisions or measurements of model compliance.
function text(path) {
  return readFileSync(new URL(`../skill/${path}.md`, import.meta.url), 'utf8')
}

const policy = text('references/project-instructions').replace(/\s+/g, ' ')
const review = text('references/review-contract').replace(/\s+/g, ' ')

test('scoped instruction policy connects planning, delivery, repair, independent review and approval', () => {
  for (const path of ['SKILL', 'references/planner', 'references/implementer', 'references/reviewer',
    'references/loop', 'references/example', 'references/ablation', 'references/review-contract', 'assets/plan-template']) {
    assert.match(text(path), /project-instructions\.md/, path)
  }
  assert.match(policy, /filename alone never masks a sibling/)
  assert.match(policy, /unreadable or incomplete source.*not absent/i)
  assert.match(policy, /Every handoff.*later checkpoints, fixes, probes, re-reviews and guided work/)
  assert.match(policy, /addition, edit, removal, changed override.*gates, ablation evidence and independent review/)
  assert.match(policy, /staged, unstaged, new, removed, moved and untracked/)
  assert.match(policy, /Each delivery and repair.*violations, valid exemptions and unverified items/)
  assert.match(policy, /initial, standalone and repair reviews.*instruction path and rule.*file:line.*scope and applicability/)
  assert.match(policy, /FAIL.*independently confirmed.*UNVERIFIED.*pending validation.*PASS.*Verified absence/)
  assert.match(policy, /effective rule permits it.*authority, rule, scope and reason/)
  assert.match(review, /self-check.*independent Project Compliance PASS.*final snapshot.*stale required checks block/)
  assert.match(review, /Confirmed P1s must be fixed, never waived/)
})

test('static admission and separate requests precede validation, including on a repair', () => {
  const admission = review.split('## Static review evidence')[1].split('## Project Instruction Compliance')[0]
  assert.match(admission, /initial, standalone and repair.*snapshot.*Candidate bug.*complete static evidence chain/)
  assert.match(admission, /contract or invariant.*expected result.*reachable.*entrypoint.*file:line.*wrong result/)
  assert.match(admission, /guards.*callers.*counterexample.*every necessary premise.*No runtime repro/)
  assert.match(admission, /Verification request.*needs-evidence.*missing premise.*bounded check.*prove or refute/)
  assert.match(admission, /no bug ID or severity.*cannot authorize repair, count as a defect or failed attempt, or block approval/)
  assert.match(admission, /Pure speculation.*defeated by a guard.*No finding, P3.*UNVERIFIED.*REQUEST-CHANGES.*specialist dispatch/)
  assert.match(admission, /rule → changed file:line → demonstrated breach.*separate P2 verification gap.*binding spec/)
  assert.match(admission, /Never infer a runtime failure.*or make an optional probe mandatory/)
  assert.match(review, /Before batching, Albus checks admission.*corrected verdict.*without a repair round/)
  assert.match(review, /unsupported premise, withdraw the candidate/)
  assert.match(review, /actual pre-fix result.*non-origin, non-author validator.*linked finding.*before Albus authorizes repair/)
  assert.match(review, /Close a disproved request.*inconclusive result proves no bug/)
  assert.match(review, /Repair\/re-review rounds \| 3 .*Evidence-only batches \| 2 /)
})

function cases(path, id) {
  const section = text(`assets/eval-${path}`).split(`## ${id} —`)[1].split('\n## ')[0]
  return Object.fromEntries([...section.matchAll(/^- \*\*([A-Z]):\*\* (.*(?:\n  .*)*)/gm)]
    .map(([, key, body]) => [key, body.replace(/\s+/g, ' ')]))
}

for (const [id, expected] of Object.entries({
  E6: {
    A: /root comment rule.*checker.*independent reading/, B: /chain for core.*root and src for ui.*dependency/,
    C: /parent cwd.*Ignore the sibling/, D: /none and proceed.*No file creation/,
    E: /P2 candidate.*math.js:1.*Passing behavior is irrelevant/, F: /Two P2.*imports an adapter.*naming/,
    G: /P3.*PASS with no repair/, H: /despite Harry's claim.*UNVERIFIED.*FAIL.*independently confirms/,
    I: /Close F-doc.*repair-introduced P2/, J: /Invalidate.*PASS.*proof gap and UNVERIFIED/,
    K: /untracked contents.*empty diff/, L: /PASS.*unrelated baseline/,
    M: /Reject the self-waiver/, N: /permitted exemption, authority, scope and reason.*PASS/,
  },
  E7: {
    A: /Candidate bug.*without a guard.*non-origin validation/, B: /request only, no severity.*APPROVE/,
    C: /APPROVE.*defeats the premise.*Omit/, D: /REQUEST-CHANGES.*P2.*gap.*without severity/,
    E: /close the refuted request.*zero repair rounds/, F: /Independently validate.*Only then.*linked P1.*re-review/,
    G: /closure of F separately.*nonblocking V-ID.*No new candidate/,
  },
})) {
  test(`${id} has separate inputs and scoring rules for each decision`, () => {
    const inputs = cases('inputs', id)
    const answers = cases('expectations', id)
    assert.deepEqual(Object.keys(inputs), Object.keys(expected))
    assert.deepEqual(Object.keys(answers), Object.keys(expected))
    for (const [key, pattern] of Object.entries(expected)) assert.match(answers[key], pattern, `${id}-${key}`)
  })
}
