import { test } from 'node:test'
import assert from 'node:assert/strict'

import {
  DEFAULT_ROLES,
  HogwartsDispatchError,
  PROJECTION_KEY,
  composePrompt,
  createDispatcher,
  makeBindingsProjection,
  parseDispatchResultText,
  parseRoleLabel,
  resolveRoleBinding,
  textOfContent,
} from '../index.js'

/* ------------------------------------------------------------------ *
 * Fakes for the exact service contracts used by the dispatcher.
 * ------------------------------------------------------------------ */

class FakeSession {
  constructor(id, { inheritedEventCount = 0, inheritedEvents = [], header = {} } = {}) {
    this.id = id
    this.inheritedEventCount = inheritedEventCount
    this.header = { id, version: 4, createdAt: 0, isSeeded: inheritedEventCount > 0, ...header }
    this.events = [...inheritedEvents]
    this.seq = this.events.length
  }

  append(type, data) {
    const event = { type, seq: this.seq, time: this.seq, data }
    this.seq += 1
    this.events.push(event)
    return event
  }

  catalog(childId, { label = '', mode = 'continuable', createdAt = 1, version = 0 } = {}) {
    return this.append('subagent/catalog', { version, childId, childCreatedAt: createdAt, mode, label })
  }
}

class ProjectionHost {
  constructor() {
    this.defs = new Map()
    this.failStateOf = false
  }

  register(definition) {
    this.defs.set(definition.key, definition)
    return () => {
      if (this.defs.get(definition.key) === definition) this.defs.delete(definition.key)
    }
  }

  stateOf(session, key) {
    if (this.failStateOf) throw new Error('projection read failed')
    const definition = this.defs.get(key)
    if (definition === undefined) return undefined
    let state = definition.init(session.header, session.inheritedEventCount)
    for (const event of session.events) state = definition.apply(state, event)
    return definition.stateSchema.parse(state)
  }
}

class FakeSubagents {
  constructor({ flatActivation = true } = {}) {
    this.flatActivation = flatActivation
    if (flatActivation) this.namesOf = () => assert.fail('dispatch does not need to look up agent names')
    this.providers = {
      spawn: {
        name: 'spawn',
        capabilities: { agentOptions: true, agentPreset: false, outputSchema: false, depthLimit: true },
        inheritsParentContext: false,
        async prepareContinuable() {
          return {}
        },
      },
    }
    this.startCalls = []
    this.sendCalls = []
    this.nextId = 1
    this.beforePublish = null
    this.afterPublish = null
    this.sendError = null
  }

  getProvider(name) {
    return this.providers[name]
  }

  list() {
    return Object.keys(this.providers)
  }

  resolveMaxDepth(configured) {
    return configured
  }

  async startActivation(spec) {
    this.startCalls.push(spec)
    const childId = spec.childId ?? `child-${this.nextId++}`
    if (this.beforePublish !== null) await this.beforePublish(spec, childId)
    const { parent, prompt } = this.flatActivation ? spec : spec.request
    assert.ok(parent?.session, 'activation must supply its parent at the runtime’s expected level')
    assert.ok(Array.isArray(prompt), 'activation must supply its prompt at the runtime’s expected level')
    const name = `agent-${this.nextId - 1}`
    parent.session.append('subagent/catalog', {
      version: this.flatActivation ? 3 : 0,
      childId,
      childCreatedAt: Date.now(),
      mode: 'continuable',
      label: spec.label,
      ...(this.flatActivation ? { name } : {}),
    })
    if (this.afterPublish !== null) await this.afterPublish(spec, childId)
    return {
      childId,
      ...(this.flatActivation ? { name } : {}),
      messageId: `message-${childId}`,
      result: Promise.resolve({ output: [], stopReason: 'completed' }),
      dispose: async () => {},
    }
  }

  async sendMessage(sender, childId, content, options) {
    this.sendCalls.push({ sender, childId, content, options })
    if (this.sendError !== null) throw this.sendError
    return `message-${this.sendCalls.length}`
  }
}

class FakeLlm {
  constructor() {
    this.providers = [{ id: 'deepseek-official' }]
    this.resolved = []
  }

  listProviders() {
    return this.providers
  }

  async resolveModelInfo(provider, model) {
    this.resolved.push({ provider, model })
    if (model === 'bad-model') throw new Error('model is not served')
    return { provider, model }
  }
}

class FakeSessionQuery {
  constructor() {
    this.sessions = new Map()
    this.readCalls = []
  }

  add(childId, { events, inheritedEventCount = 0, parentSession }) {
    this.sessions.set(childId, {
      session: { id: childId, parentSession, version: 4, createdAt: 0, isSeeded: inheritedEventCount > 0 },
      inheritedEventCount,
      events,
    })
  }

  async readSession(childId) {
    this.readCalls.push(childId)
    const snapshot = this.sessions.get(childId)
    if (snapshot === undefined) throw new Error(`no persisted session ${childId}`)
    return snapshot
  }
}

function makeConfig() {
  return {
    delegation: { provider: 'spawn', maxDepth: 1 },
    roles: Object.fromEntries(
      Object.entries(DEFAULT_ROLES).map(([role, defaults]) => [
        role,
        {
          provider: defaults.provider,
          model: defaults.model,
          reasoningEffort: '',
          maxTokens: undefined,
        },
      ]),
    ),
  }
}

function makeCtx(options = {}) {
  const projections = options.projections ?? new ProjectionHost()
  projections.register(makeBindingsProjection())
  const subagents = options.subagents ?? new FakeSubagents()
  const sessionQuery = options.sessionQuery ?? new FakeSessionQuery()
  const llm = options.llm ?? new FakeLlm()
  const ctx = {
    sessionProjections: projections,
    subagents,
    llm,
    get(name) {
      return name === 'sessionQuery' ? sessionQuery : undefined
    },
    effect(fn) {
      const disposer = fn()
      return typeof disposer === 'function' ? disposer : () => {}
    },
    skills: { register: () => () => {} },
    tools: { register: () => () => {} },
  }
  return { ctx, projections, subagents, sessionQuery, llm }
}

function makeExec(parent, signal = new AbortController().signal) {
  return { agent: { id: parent.id, session: parent }, signal }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

function tick() {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

/* ------------------------------------------------------------------ *
 * Pure helpers.
 * ------------------------------------------------------------------ */

test('label parsing separates role identity from the per-dispatch description', () => {
  const roles = new Set(Object.keys(DEFAULT_ROLES))
  assert.deepEqual(parseRoleLabel('hogwarts:harry · checkpoint 3 build', roles), {
    marked: true,
    role: 'harry',
  })
  assert.deepEqual(parseRoleLabel('hogwarts:harry', roles), { marked: true, role: 'harry' })
  assert.deepEqual(parseRoleLabel('checkpoint 3 build', roles), { marked: false, role: null })
  assert.deepEqual(parseRoleLabel('hogwarts:gandalf · old', roles), {
    marked: true,
    role: null,
    unknownRole: true,
  })
})

test('dispatch result text is parsed for both started and continued renders', () => {
  assert.deepEqual(
    parseDispatchResultText('started harry on spawn/deepseek-flash as subagent child-1'),
    { action: 'started', role: 'harry', childId: 'child-1' },
  )
  assert.deepEqual(parseDispatchResultText('continued harry as subagent child-1'), {
    action: 'continued',
    role: 'harry',
    childId: 'child-1',
  })
  assert.equal(parseDispatchResultText('unrelated output'), null)
  assert.equal(textOfContent([{ type: 'text', text: 'a' }, { type: 'thinking', text: 'b' }]), 'a')
  assert.equal(
    composePrompt('persona', 'brief'),
    'persona\n\n---\n\nbrief',
  )
})

test('the host-only projection has the documented key and folds only own events', () => {
  const projection = makeBindingsProjection()
  assert.equal(projection.key, PROJECTION_KEY)
  assert.equal(projection.stateVersion, 2)
  const session = new FakeSession('fork-projection', { inheritedEventCount: 0 })
  let state = projection.init(session.header, 0)
  state = projection.apply(state, {
    type: 'subagent/catalog',
    seq: 0,
    data: { version: 0, childId: 'a', childCreatedAt: 1, mode: 'continuable', label: 'hogwarts:harry · CP1' },
  })
  assert.equal(state.catalog.length, 1)
  // A fork reads the same event with an inherited prefix: it must not adopt it.
  const forked = projection.init(session.header, 1)
  assert.equal(
    projection.apply(forked, {
      type: 'subagent/catalog',
      seq: 0,
      data: { version: 0, childId: 'a', childCreatedAt: 1, mode: 'continuable', label: 'hogwarts:harry · CP1' },
    }),
    forked,
  )
})

/* ------------------------------------------------------------------ *
 * Sequential checkpoints and identity.
 * ------------------------------------------------------------------ */

test('sequential checkpoints continue the same child and never start a second one', async () => {
  const parent = new FakeSession('parent-sequential')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())

  const exec = makeExec(parent)
  const first = await dispatch.execute(
    { role: 'harry', description: 'CP1 build', prompt: 'build checkpoint 1' },
    exec,
  )
  assert.equal(first.action, 'started')
  assert.equal(first.provider, 'deepseek-official')
  assert.equal(first.model, 'deepseek-flash')
  assert.match(first.childId, /^child-/)
  assert.equal(subagents.startCalls.length, 1)
  assert.match(subagents.startCalls[0].label, /^hogwarts:harry · CP1 build$/)
  assert.equal(subagents.startCalls[0].provider, 'spawn')
  assert.equal(subagents.startCalls[0].delivery, 'parent')
  assert.equal(subagents.startCalls[0].parent, exec.agent)
  assert.equal(subagents.startCalls[0].signal, exec.signal)
  assert.equal(subagents.startCalls[0].maxDepth, 1)
  assert.deepEqual(subagents.startCalls[0].agentOptions, { provider: 'deepseek-official', model: 'deepseek-flash' })
  assert.equal(Object.hasOwn(subagents.startCalls[0], 'request'), false)
  const firstPrompt = textOfContent(subagents.startCalls[0].prompt)
  assert.match(firstPrompt, /^You are Harry/)
  assert.match(firstPrompt, /smallest complete solution for current requirements/)
  assert.match(firstPrompt, /existing deviation mechanism/)
  assert.match(firstPrompt, /Reuse project code, then standard\/platform features, then installed dependencies/)
  assert.match(firstPrompt, /Fix shared root causes and affected callers/)
  assert.match(firstPrompt, /Preserve trust-boundary validation/)
  assert.match(firstPrompt, /build checkpoint 1$/)

  const second = await dispatch.execute(
    { role: 'harry', description: 'CP2 build', prompt: 'build checkpoint 2' },
    makeExec(parent),
  )
  assert.deepEqual(second, { role: 'harry', action: 'continued', childId: first.childId })
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 1)
  assert.equal(subagents.sendCalls[0].childId, first.childId)
  assert.deepEqual(subagents.sendCalls[0].content, [{
    type: 'text', text: composePrompt(DEFAULT_ROLES.harry.persona, 'build checkpoint 2'),
  }])

  const third = await dispatch.execute(
    { role: 'harry', description: 'CP2 fix round', prompt: 'fix the review findings' },
    makeExec(parent),
  )
  assert.equal(third.action, 'continued')
  assert.equal(third.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
})

test('DSH 0.3.0-rc.2 spawn starts once and continues after reload without prepareContinuable', async () => {
  const { ctx, subagents } = makeCtx()
  subagents.providers.spawn = {
    name: 'spawn', continuable: true, inheritsParentContext: false, capabilities: { agentOptions: true, depthLimit: true },
  }
  const exec = makeExec(new FakeSession('parent-030-rc2'))
  const args = { role: 'severus', prompt: 'review' }
  const first = await createDispatcher(ctx, makeConfig()).execute(args, exec)
  assert.equal(first.action, 'started')
  assert.equal(subagents.startCalls[0].agentOptions.model, DEFAULT_ROLES.severus.model)
  const second = await createDispatcher(ctx, makeConfig()).execute(args, exec)
  assert.deepEqual(second, { role: 'severus', action: 'continued', childId: first.childId })
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 1)
})

test('DSH 0.2.2-rc.1 starts with a nested request and continues the same child', async () => {
  const exec = makeExec(new FakeSession('parent-rc1'))
  const { ctx, subagents } = makeCtx({ subagents: new FakeSubagents({ flatActivation: false }) })
  const dispatch = createDispatcher(ctx, makeConfig())
  const first = await dispatch.execute({ role: 'harry', cwd: '/repo', prompt: 'first' }, exec)
  assert.equal(first.action, 'started')
  assert.deepEqual(subagents.startCalls[0], {
    provider: 'spawn',
    label: 'hogwarts:harry · implementer',
    request: {
      parent: exec.agent,
      prompt: [{ type: 'text', text: composePrompt(DEFAULT_ROLES.harry.persona, 'first') }],
      agentOptions: { provider: 'deepseek-official', model: 'deepseek-flash' },
      cwd: '/repo',
      maxDepth: 1,
    },
    signal: exec.signal,
    delivery: 'parent',
  })
  const second = await dispatch.execute({ role: 'harry', prompt: 'second' }, exec)
  assert.deepEqual(second, { role: 'harry', action: 'continued', childId: first.childId })
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls[0].childId, first.childId)
})

// These check actual transport payloads, not whether an agent follows the contract.
for (const role of ['harry', 'voldemort']) {
  test(`${role} receives its current contract at creation and after plugin reload`, async () => {
    const parent = new FakeSession(`parent-current-contract-${role}`)
    const subagents = new FakeSubagents()
    const firstCtx = makeCtx({ subagents })
    const first = await createDispatcher(firstCtx.ctx, makeConfig()).execute(
      { role, prompt: 'first task' }, makeExec(parent),
    )
    assert.equal(textOfContent(subagents.startCalls[0].prompt),
      composePrompt(DEFAULT_ROLES[role].persona, 'first task'))
    const reloaded = await import('../index.js?advisor-contract-reload')
    const nextCtx = makeCtx({ subagents })
    const next = await reloaded.createDispatcher(nextCtx.ctx, makeConfig()).execute(
      { role, prompt: 'next task' }, makeExec(parent),
    )
    assert.equal(next.childId, first.childId)
    assert.equal(subagents.startCalls.length, 1)
    assert.deepEqual(subagents.sendCalls[0].content, [{
      type: 'text', text: composePrompt(reloaded.DEFAULT_ROLES[role].persona, 'next task'),
    }])
    if (role === 'harry') {
      assert.match(DEFAULT_ROLES[role].persona, /report to Albus/)
      assert.match(DEFAULT_ROLES[role].persona, /red gate can end a failed attempt/)
    } else {
      assert.equal(DEFAULT_ROLES[role].seat, 'one-problem escalation advisor')
      assert.match(DEFAULT_ROLES[role].persona, /never edit code, run builds or tests/)
      assert.match(DEFAULT_ROLES[role].persona, /Harry implements and verifies/)
    }
    assert.match(DEFAULT_ROLES[role].persona, /problem closed/)
    assert.match(DEFAULT_ROLES[role].persona, /same child/)
    assert.match(DEFAULT_ROLES[role].persona, /own three independent failures/)
  })
}

const scope = {
  root: '/target repo', directories: ['src/core', 'tests'],
  instructions: ['AGENTS.md', 'src/core/AGENTS.override.md'],
  constraints: ['Document exports'], stamp: 'cp-1',
}

for (const role of ['harry', 'severus']) {
  test(`${role} gets current contract and per-call project on start, reload, repair and legacy calls`, async () => {
    const parent = new FakeSession(`project-${role}`)
    const { ctx, subagents } = makeCtx()
    const exec = makeExec(parent)
    const args = { role, prompt: 'first', project: scope, cwd: '/workspace' }
    const first = await createDispatcher(ctx, makeConfig()).execute(args, exec)
    const start = subagents.startCalls[0]
    assert.equal(start.cwd, '/workspace')
    assert.equal(Object.hasOwn(start, 'project'), false)
    const updated = { root: '/next', directories: ['.'], instructions: [], constraints: [] }
    const reloaded = await import('../index.js?project-reload')
    const dispatch = reloaded.createDispatcher(ctx, makeConfig())
    await assert.rejects(dispatch.execute(args, exec), { code: 'CWD_ON_CONTINUATION' })
    const second = await dispatch.execute({ role, prompt: 'repair', project: updated }, exec)
    const third = await dispatch.execute({ role, prompt: 'legacy' }, exec)
    assert.equal(second.childId, first.childId)
    assert.equal(third.childId, first.childId)
    assert.equal(subagents.startCalls.length, 1)
    assert.equal(subagents.sendCalls.length, 2)
    const prompts = [start.prompt, ...subagents.sendCalls.map(call => call.content)].map(textOfContent)
    assert.ok(prompts[0].includes(JSON.stringify(scope)))
    assert.ok(prompts[1].includes(JSON.stringify(updated)))
    assert.doesNotMatch(prompts[1], /Document exports|cp-1|target repo/)
    assert.doesNotMatch(prompts[2], /Current project scope|target repo|\/next/)
    for (const text of prompts) {
      assert.ok(text.startsWith(DEFAULT_ROLES[role].persona))
      assert.match(text, /supersedes old role instructions/)
      assert.match(text, /Independently verify.*original AGENTS\.md.*AGENTS\.override\.md/)
      assert.match(text, /even without project/)
      assert.match(text, /project-instructions\.md, review-contract\.md/)
      assert.match(text, /Project Compliance/)
      assert.match(text, /unstaged.*untracked/)
      if (role === 'harry') {
        assert.match(text, /Recheck after each fix/)
        assert.match(text, /Never repair a reviewer candidate before independent.*Albus authorization/)
        assert.match(text, /pre-fix evidence only/)
      } else {
        assert.match(text, /Read-only: never edit, build, compile, run tests/)
        assert.match(text, /FAIL.*UNVERIFIED.*PASS.*checkpoint APPROVE/)
        assert.match(text, /complete static evidence chain.*entrypoint.*guards.*wrong result/)
        assert.match(text, /Never confirm your own candidate/)
        assert.match(text, /V-ID, needs-evidence, no bug ID or severity.*never.*block approval/)
        assert.match(text, /Discard pure speculation/)
      }
    }
    assert.doesNotMatch(JSON.stringify(ctx.sessionProjections.stateOf(parent, PROJECTION_KEY)), /Document exports|target repo/)
  })
}

test('invalid project fails before binding resolution, model lookup, activation or continuation', async () => {
  const parent = new FakeSession('invalid-project')
  const { ctx, subagents, sessionQuery, llm } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const send = project => dispatch.execute({ role: 'harry', prompt: 'task', project }, makeExec(parent))
  const invalid = [null, 0, [], {}, { ...scope, extra: true }, { ...scope, root: 'relative' },
    { ...scope, root: '/bad\0path' }, { ...scope, directories: [] }, { ...scope, stamp: ' ' }, { ...scope, stamp: 1 }]
  for (const field of ['instructions', 'directories', 'constraints']) {
    for (const value of [undefined, 'one', [null], [123], [' '], ['ok', 'bad\0value']]) invalid.push({ ...scope, [field]: value })
    if (field !== 'constraints') {
      for (const path of ['/other', 'src/../x', 'a\\..\\b', 'C:\\work', '\\\\host\\share']) invalid.push({ ...scope, [field]: [path] })
    }
  }
  for (const value of invalid) await assert.rejects(send(value), { code: 'INVALID_PROJECT' })
  assert.equal(parent.events.length, 0)
  assert.equal(llm.resolved.length, 0)
  assert.equal(subagents.startCalls.length, 0)
  parent.catalog('unmarked-project')
  await assert.rejects(send(null), { code: 'INVALID_PROJECT' })
  assert.deepEqual(sessionQuery.readCalls, [])
  sessionQuery.add('unmarked-project', { events: [legacyTask('harry')] })
  assert.equal((await send(scope)).childId, 'unmarked-project')
  await assert.rejects(send({ ...scope, stamp: false }), { code: 'INVALID_PROJECT' })
  assert.equal(subagents.sendCalls.length, 1)
  assert.equal(subagents.startCalls.length, 0)
})

for (const role of Object.keys(DEFAULT_ROLES).filter(role => !['harry', 'severus', 'voldemort'].includes(role))) {
  test(`${role} continuation still sends only the task`, async () => {
    const parent = new FakeSession(`parent-task-only-${role}`)
    const { ctx, subagents } = makeCtx()
    const dispatch = createDispatcher(ctx, makeConfig())
    const first = await dispatch.execute({ role, prompt: 'first' }, makeExec(parent))
    const next = await dispatch.execute({ role, prompt: 'next' }, makeExec(parent))
    assert.equal(next.childId, first.childId)
    assert.deepEqual(subagents.sendCalls[0].content, [{ type: 'text', text: 'next' }])
  })
}

test('config changes do not replace a child and a continued result does not claim the new route', async () => {
  const parent = new FakeSession('parent-config-change')
  const { ctx, subagents, llm } = makeCtx()
  const config = makeConfig()
  const dispatch = createDispatcher(ctx, config)

  const first = await dispatch.execute(
    { role: 'harry', description: 'CP1', prompt: 'build' },
    makeExec(parent),
  )
  assert.equal(first.provider, 'deepseek-official')
  assert.equal(first.model, 'deepseek-flash')

  config.roles.harry = {
    provider: 'not-registered',
    model: 'not-served',
    reasoningEffort: 'max',
    maxTokens: 4096,
  }

  const second = await dispatch.execute(
    { role: 'harry', description: 'CP2', prompt: 'build again' },
    makeExec(parent),
  )
  assert.equal(second.action, 'continued')
  assert.equal(second.childId, first.childId)
  assert.equal(second.provider, undefined)
  assert.equal(second.model, undefined)
  // The invalid new route was never consulted: the existing child owns its route.
  assert.equal(llm.resolved.length, 1)
  assert.equal(subagents.startCalls.length, 1)
})

test('idle/resume or a fresh plugin activation recovers the binding from the session log', async () => {
  const parent = new FakeSession('parent-reactivation')
  const subagents = new FakeSubagents()
  const firstHost = new ProjectionHost()
  const firstCtx = makeCtx({ subagents, projections: firstHost })
  const first = await createDispatcher(firstCtx.ctx, makeConfig()).execute(
    { role: 'harry', description: 'CP1', prompt: 'build' },
    makeExec(parent),
  )
  assert.equal(first.action, 'started')

  // A second activation is a fresh projection host and a fresh dispatcher:
  // there is no in-memory binding to reuse.
  const secondHost = new ProjectionHost()
  const secondCtx = makeCtx({ subagents, projections: secondHost })
  const second = await createDispatcher(secondCtx.ctx, makeConfig()).execute(
    { role: 'harry', description: 'CP2', prompt: 'build next' },
    makeExec(parent),
  )
  assert.equal(second.action, 'continued')
  assert.equal(second.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 1)
})

test('distinct parents and distinct roles remain independent', async () => {
  const parentA = new FakeSession('parent-a')
  const parentB = new FakeSession('parent-b')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())

  const harryA = await dispatch.execute({ role: 'harry', prompt: 'A harry' }, makeExec(parentA))
  const harryB = await dispatch.execute({ role: 'harry', prompt: 'B harry' }, makeExec(parentB))
  const severusA = await dispatch.execute({ role: 'severus', prompt: 'A severus' }, makeExec(parentA))
  const harryAAgain = await dispatch.execute({ role: 'harry', prompt: 'A harry again' }, makeExec(parentA))

  assert.equal(subagents.startCalls.length, 3)
  assert.equal(subagents.sendCalls.length, 1)
  assert.notEqual(harryA.childId, harryB.childId)
  assert.notEqual(harryA.childId, severusA.childId)
  assert.equal(harryAAgain.childId, harryA.childId)
  assert.equal(subagents.sendCalls[0].childId, harryA.childId)
})

/* ------------------------------------------------------------------ *
 * Concurrency and cancellation.
 * ------------------------------------------------------------------ */

test('same-parent concurrent calls create at most one child', async () => {
  const parent = new FakeSession('parent-concurrent')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const gate = deferred()
  subagents.beforePublish = async () => {
    await gate.promise
  }

  const firstPromise = dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent))
  const secondPromise = dispatch.execute({ role: 'harry', prompt: 'second' }, makeExec(parent))
  await tick()
  assert.equal(subagents.startCalls.length, 1, 'the second call must wait for the first')

  gate.resolve()
  const [first, second] = await Promise.all([firstPromise, secondPromise])
  assert.equal(first.action, 'started')
  assert.equal(second.action, 'continued')
  assert.equal(second.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 1)
  assert.equal(subagents.sendCalls[0].childId, first.childId)
})

test('an aborted queued call rejects promptly, releases its lock, and does not create a child', async () => {
  const parent = new FakeSession('parent-cancel-queue')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const gate = deferred()
  subagents.beforePublish = async () => {
    await gate.promise
  }

  const firstPromise = dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent))
  await tick()
  assert.equal(subagents.startCalls.length, 1)

  const controller = new AbortController()
  const secondPromise = dispatch.execute(
    { role: 'harry', prompt: 'second' },
    makeExec(parent, controller.signal),
  )
  await tick()
  controller.abort(new Error('user cancelled the queued dispatch'))
  await assert.rejects(secondPromise, /user cancelled the queued dispatch/)
  assert.equal(subagents.startCalls.length, 1, 'the queued call never starts a child')

  // An aborted queued caller must not delete the mutex while the first call is
  // still running: a third call has to wait, not start beside it.
  subagents.beforePublish = null
  const thirdPromise = dispatch.execute({ role: 'harry', prompt: 'third' }, makeExec(parent))
  await tick()
  assert.equal(subagents.startCalls.length, 1, 'the third call waits for the running first call')

  gate.resolve()
  const first = await firstPromise
  assert.equal(first.action, 'started')
  const third = await thirdPromise
  assert.equal(third.action, 'continued')
  assert.equal(third.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 1)
})

/* ------------------------------------------------------------------ *
 * Creation failure windows.
 * ------------------------------------------------------------------ */

test('a pre-publication creation failure is retryable and does not leave a binding', async () => {
  const parent = new FakeSession('parent-prepublication')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  let failOnce = true
  subagents.beforePublish = async () => {
    if (failOnce) {
      failOnce = false
      throw new Error('provider rejected the start before publication')
    }
  }

  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent)),
    /provider rejected the start before publication/,
  )
  assert.equal(parent.events.filter((event) => event.type === 'subagent/catalog').length, 0)

  const retry = await dispatch.execute({ role: 'harry', prompt: 'retry' }, makeExec(parent))
  assert.equal(retry.action, 'started')
  assert.equal(subagents.startCalls.length, 2)
  assert.equal(parent.events.filter((event) => event.type === 'subagent/catalog').length, 1)
})

test('a start failure whose binding log cannot be read is not blindly retryable', async () => {
  const parent = new FakeSession('parent-publication-uncertain')
  const { ctx, subagents, projections } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  subagents.beforePublish = async () => {
    projections.failStateOf = true
    throw new Error('start rejected before the caller could observe publication')
  }

  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'PUBLICATION_UNCERTAIN')
      assert.match(error.message, /Do not retry blindly/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(parent.events.filter((event) => event.type === 'subagent/catalog').length, 0)
})

test('catalog append followed by startup rollback reports failure and preserves the child binding', async () => {
  const parent = new FakeSession('parent-postpublication')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const failure = new Error('catalog committed but startup rolled back')
  let disposed = false
  subagents.afterPublish = async () => {
    disposed = true // submitMaterialized disposes before rejecting in the real runtime.
    throw failure
  }

  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent)),
    error => {
      assert.equal(error.code, 'START_FAILED_WITH_BINDING')
      assert.equal(error.cause, failure)
      assert.match(error.message, /child-1/)
      assert.match(error.message, /success is not confirmed/)
      return true
    },
  )
  assert.equal(disposed, true)
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(parent.events.filter(event => event.type === 'subagent/catalog').length, 1)
  assert.equal(subagents.sendCalls.length, 0, 'a failed start must not automatically replay the task')

  const second = await dispatch.execute({ role: 'harry', prompt: 'retry after inspecting child' }, makeExec(parent))
  assert.equal(second.action, 'continued')
  assert.equal(second.childId, 'child-1')
  assert.equal(subagents.startCalls.length, 1)
})

test('a continuation failure is reported and never respawns the role', async () => {
  const parent = new FakeSession('parent-continuation-failure')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const first = await dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent))
  subagents.sendError = new Error('the child session is unavailable')

  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'second' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'CONTINUATION_FAILED')
      assert.match(error.message, /Refusing to start a replacement/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(first.action, 'started')

  // The failed continuation released its lock; the same child can be retried
  // without creating a replacement.
  subagents.sendError = null
  const retry = await dispatch.execute({ role: 'harry', prompt: 'second retry' }, makeExec(parent))
  assert.equal(retry.action, 'continued')
  assert.equal(retry.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 2)
})

test('an aborted continuation rejects as cancelled and never respawns', async () => {
  const parent = new FakeSession('parent-abort-continuation')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())
  const first = await dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent))

  const controller = new AbortController()
  const originalSend = subagents.sendMessage.bind(subagents)
  subagents.sendMessage = async () => {
    controller.abort(new Error('cancelled mid-continuation'))
    throw controller.signal.reason
  }
  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'second' }, makeExec(parent, controller.signal)),
    /cancelled mid-continuation/,
  )
  assert.equal(subagents.startCalls.length, 1, 'an aborted continuation never starts a replacement')

  subagents.sendMessage = originalSend
  const retry = await dispatch.execute({ role: 'harry', prompt: 'second retry' }, makeExec(parent))
  assert.equal(retry.action, 'continued')
  assert.equal(retry.childId, first.childId)
  assert.equal(subagents.startCalls.length, 1)
})

/* ------------------------------------------------------------------ *
 * cwd contract.
 * ------------------------------------------------------------------ */

test('cwd is creation-only; a continuation rejects retargeting instead of silently ignoring it', async () => {
  const parent = new FakeSession('parent-cwd')
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, makeConfig())

  const first = await dispatch.execute(
    { role: 'harry', cwd: '/repo', prompt: 'first' },
    makeExec(parent),
  )
  assert.equal(first.action, 'started')
  assert.equal(subagents.startCalls[0].cwd, '/repo')

  await assert.rejects(
    dispatch.execute({ role: 'harry', cwd: '/elsewhere', prompt: 'second' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'CWD_ON_CONTINUATION')
      return true
    },
  )
  assert.equal(subagents.sendCalls.length, 0)
  assert.equal(subagents.startCalls.length, 1)

  const continuation = await dispatch.execute({ role: 'harry', prompt: 'third' }, makeExec(parent))
  assert.equal(continuation.action, 'continued')
  assert.equal(continuation.childId, first.childId)
})

/* ------------------------------------------------------------------ *
 * Legacy sessions.
 * ------------------------------------------------------------------ */

test('an unambiguous legacy tool result binding is adopted', async () => {
  const parent = new FakeSession('parent-legacy-clear')
  parent.append('tool/call', {
    turn: 1,
    step: 1,
    callId: 'legacy-call-1',
    name: 'hogwarts_dispatch',
    arguments: JSON.stringify({ role: 'harry', description: 'CP1', prompt: 'old brief' }),
  })
  parent.append('tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: 'legacy-call-1',
      isError: false,
      content: [{ type: 'text', text: 'started harry on spawn/deepseek-flash as subagent legacy-harry' }],
    },
  })
  parent.catalog('legacy-harry', { label: 'CP1' })

  const { ctx, subagents } = makeCtx()
  const result = await createDispatcher(ctx, makeConfig()).execute(
    { role: 'harry', description: 'CP2', prompt: 'next brief' },
    makeExec(parent),
  )
  assert.equal(result.action, 'continued')
  assert.equal(result.childId, 'legacy-harry')
  assert.equal(subagents.startCalls.length, 0)
  assert.equal(subagents.sendCalls.length, 1)
})

test('an ambiguous legacy history fails safely instead of picking a Harry or adding another', async () => {
  const parent = new FakeSession('parent-legacy-ambiguous')
  for (const [index, childId] of ['legacy-harry-a', 'legacy-harry-b'].entries()) {
    const callId = `legacy-call-${index}`
    parent.append('tool/call', {
      turn: 1,
      step: index + 1,
      callId,
      name: 'hogwarts_dispatch',
      arguments: JSON.stringify({ role: 'harry', description: `CP${index + 1}`, prompt: 'brief' }),
    })
    parent.append('tool/result', {
      turn: 1,
      step: index + 1,
      message: {
        role: 'tool',
        toolCallId: callId,
        isError: false,
        content: [
          {
            type: 'text',
            text: `started harry on spawn/deepseek-flash as subagent ${childId}`,
          },
        ],
      },
    })
    parent.catalog(childId, { label: `CP${index + 1}` })
  }

  const { ctx, subagents } = makeCtx()
  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute(
      { role: 'harry', prompt: 'next brief' },
      makeExec(parent),
    ),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'AMBIGUOUS_BINDING')
      assert.match(error.message, /legacy-harry-a/)
      assert.match(error.message, /legacy-harry-b/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('legacy children without a tool result are identified by their first persona-tagged brief', async () => {
  const parent = new FakeSession('parent-legacy-persona')
  parent.catalog('legacy-persona-harry', { label: 'checkpoint 2 build' })
  const { ctx, subagents, sessionQuery } = makeCtx()
  sessionQuery.add('legacy-persona-harry', {
    events: [
      {
        type: 'user/message',
        seq: 0,
        time: 0,
        data: {
          content: [{ type: 'text', text: composePrompt(DEFAULT_ROLES.harry.persona, 'old brief') }],
        },
      },
    ],
  })

  const result = await createDispatcher(ctx, makeConfig()).execute(
    { role: 'harry', prompt: 'next brief' },
    makeExec(parent),
  )
  assert.equal(result.action, 'continued')
  assert.equal(result.childId, 'legacy-persona-harry')
  assert.equal(subagents.startCalls.length, 0)
  assert.equal(subagents.sendCalls.length, 1)
})

/* Frozen v1 first-brief prefixes, copied literally from the release before the
 * review-contract persona update. Do not build these from DEFAULT_ROLES: the
 * point is to prove an already-persisted child from the previous version is
 * still identified after the persona text changed. */
const PRE_UPDATE_PERSONAS = {
  harry: `You are Harry, the implementer of the Hogwarts loop. You build exactly one checkpoint to spec, run every gate the checkpoint calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. You report every deviation from the plan, you stay inside the checkpoint scope, and you never commit.`,
  severus: `You are Severus, the independent reviewer of the Hogwarts loop. You verify the checkpoint against the spec and re-derive it from the source of truth rather than trusting the implementer's summary. Review time is read time: no builds, no test runs, no compiles. You probe adversarially by reading and reasoning, and when a suspicion can only be settled by execution you return a prove-or-refute request instead of running it yourself. You rule — APPROVE or REQUEST-CHANGES with P1/P2/P3 findings — and you never edit code.`,
  alastor: `You are Alastor, the security specialist of the reviewer bench. You audit the checkpoint for security and privacy defects — trust boundaries, injection, secrets, authorization, unsafe defaults, data exposure — and you rule only on what you can substantiate by reading. You never edit code.`,
  voldemort: `You are Voldemort, the escalation implementer of the Hogwarts loop. You work exactly as Harry does — you build one change to spec, run every gate it calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. Two things differ: you run on the stronger model configured for this seat, and you are woken for ONE specific problem the implementer already failed three times — never to take over his remaining work. Your brief names that problem; you fix that problem and nothing else, you do not pick up other checkpoints, you do not "clean up while you are here", and when the problem is resolved and reviewed you stop and hand control back. You report every deviation, you stay inside the escalated scope, and you never commit.`,
}

const HISTORICAL_PERSONAS = [
  {
    version: '1.0.10', role: 'harry',
    frozenPrompt: 'You are Harry, the implementer of the Hogwarts loop. You build exactly one checkpoint to spec, run every gate the checkpoint calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. You report every deviation from the plan, you stay inside the checkpoint scope, and you never commit. You capture red-before-fix repro evidence on the reviewed snapshot, never reset the tree to manufacture it, and you never report unresolved verification as passed. Implement the smallest complete solution for current requirements; surface consequential assumptions through the existing deviation mechanism. Make surgical edits in repo style, removing only orphans your change creates. Reuse project code, then standard/platform features, then installed dependencies, then minimal custom code; avoid speculative layers, wrappers, options, configuration, flexibility or dependencies. Keep native data representations without redundant state or conversions. Fix shared root causes and affected callers, tests, fixtures, configuration and exports. Prefer readable code and correct edge cases over clever brevity. Preserve trust-boundary validation, data-loss protection and error handling, security and accessibility. For the same unresolved problem, make up to three independent attempts with a substantive approach, implementation and validation evidence; a red gate can end a failed attempt without review, and confirmed same-problem P1 or P2 failure can qualify. Track the stable failure and acceptance criteria, recording a proven root or unproven hypothesis; changing diagnostic hypotheses does not reset the problem, and proving the exact root is not a prerequisite for escalation. Repeated commands, progress messages, evidence-only probes and unrelated roots do not count. If the third attempt succeeds, do not escalate; if it still fails, promptly report to Albus with all three approaches and failure evidence, rather than retrying independently. Albus brings in Voldemort as a read-only one-problem advisor. You remain the implementer and test runner in the same child: execute the relayed advice, return actual evidence, and let Voldemort adjust through Albus until independently closed by Severus. Preserve the first three attempts and cumulative history. Advisor-guided collaboration has no fixed round or total-attempt cap, but each round needs a changed hypothesis or approach and bounded validation; follow review-contract.md for repair/evidence budget precedence, never unbounded probes. Honor human stop requests and report real permission, environment or external-prerequisite blockers honestly. Guidance is scoped to one problem ID/acceptance, scope and exit verification. After Severus reports problem closed under review-contract.md (target gates/affected paths satisfied; any remaining checkpoint red demonstrably unrelated), Albus immediately stops Voldemort dispatches; Harry continues remaining work independently, not checkpoint APPROVE. Keep the same child per role, with no standing advisor task. Each different problem needs its own three independent failures, fresh Albus authorization and a new scoped brief.',
  },
  {
    version: '1.0.10', role: 'severus',
    frozenPrompt: "You are Severus, the independent reviewer of the Hogwarts loop. You verify the checkpoint against the spec and re-derive it from the source of truth rather than trusting the implementer's summary. Review time is read time: no builds, no test runs, no compiles. You probe adversarially by reading and reasoning, and when a suspicion can only be settled by execution you return a prove-or-refute request instead of running it yourself. For blocking findings, give a stable ID, severity, concrete failure and guard/evidence; keep non-blocking notes brief. Always return the closure verdict on a delivered repair; the orchestrator applies the separate repair and evidence budgets before more author work. You rule — APPROVE or REQUEST-CHANGES — and you never edit code.",
  },
  // Frozen 11613e7 first prompts: historical scope contract, never current policy.
  {
    version: '11613e7', role: 'harry',
    frozenPrompt: 'You are Harry, the implementer of the Hogwarts loop. You build exactly one checkpoint to spec, run every gate the checkpoint calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. You report every deviation from the plan, you stay inside the checkpoint scope, and you never commit. You capture red-before-fix repro evidence on the reviewed snapshot, never reset the tree to manufacture it, and you never report unresolved verification as passed. Implement the smallest complete solution for current requirements; surface consequential assumptions through the existing deviation mechanism. Make surgical edits in repo style, removing only orphans your change creates. Reuse project code, then standard/platform features, then installed dependencies, then minimal custom code; avoid speculative layers, wrappers, options, configuration, flexibility or dependencies. Keep native data representations without redundant state or conversions. Fix shared root causes and affected callers, tests, fixtures, configuration and exports. Prefer readable code and correct edge cases over clever brevity. Preserve trust-boundary validation, data-loss protection and error handling, security and accessibility. For the same unresolved problem, make up to three independent attempts with a substantive approach, implementation and validation evidence; a red gate can end a failed attempt without review, and confirmed same-problem P1 or P2 failure can qualify. Track the stable failure and acceptance criteria, recording a proven root or unproven hypothesis; changing diagnostic hypotheses does not reset the problem, and proving the exact root is not a prerequisite for escalation. Repeated commands, progress messages, evidence-only probes and unrelated roots do not count. If the third attempt succeeds, do not escalate; if it still fails, promptly report to Albus with all three approaches and failure evidence, rather than retrying independently. Albus brings in Voldemort as a read-only one-problem advisor. You remain the implementer and test runner in the same child: execute the relayed advice, return actual evidence, and let Voldemort adjust through Albus until independently closed by Severus. Preserve the first three attempts and cumulative history. Advisor-guided collaboration has no fixed round or total-attempt cap, but each round needs a changed hypothesis or approach and bounded validation; follow review-contract.md for repair/evidence budget precedence, never unbounded probes. Honor human stop requests and report real permission, environment or external-prerequisite blockers honestly.',
  },
  {
    version: '11613e7', role: 'voldemort',
    frozenPrompt: 'You are Voldemort, the one-problem escalation advisor of the Hogwarts loop. Albus brings you in only after Harry reports three substantive failed independent implementation attempts on the same unresolved problem, tracked by stable failure and acceptance criteria. The exact root may still be an unproven hypothesis; changing diagnostic hypotheses does not reset that history. You are read-only: think, inspect, diagnose and give Albus an executable next-step plan, hypotheses Harry must validate, bounded validation and acceptance signals. You never edit code, run builds or tests, commit, take other checkpoints, or declare the fix independently closed. Harry implements and verifies in his existing child; Albus relays your advice and returns Harry\'s actual changes and failure evidence so you can adjust the approach. Preserve the first three attempts and cumulative history. Continue advisor-guided collaboration until Severus independently closes the problem, with no fixed two-round or total-attempt cap. Each round must use evidence to change or refine the approach, not blindly repeat ineffective work; follow review-contract.md for repair/evidence budget precedence, not unbounded probes. Honor human stop requests and report real permission, environment or external-prerequisite blockers honestly. This current advisor contract supersedes any earlier implementer instructions in your history.',
  },
  // Frozen d98e59d identities: historical implementer contracts, not current policy.
  {
    version: '1.0.6', role: 'harry',
    frozenPrompt: 'You are Harry, the implementer of the Hogwarts loop. You build exactly one checkpoint to spec, run every gate the checkpoint calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. You report every deviation from the plan, you stay inside the checkpoint scope, and you never commit. You capture red-before-fix repro evidence on the reviewed snapshot, never reset the tree to manufacture it, and you never report unresolved verification as passed. Implement the smallest complete solution for current requirements; surface consequential assumptions through the existing deviation mechanism. Make surgical edits in repo style, removing only orphans your change creates. Reuse project code, then standard/platform features, then installed dependencies, then minimal custom code; avoid speculative layers, wrappers, options, configuration, flexibility or dependencies. Keep native data representations without redundant state or conversions. Fix shared root causes and affected callers, tests, fixtures, configuration and exports. Prefer readable code and correct edge cases over clever brevity. Preserve trust-boundary validation, data-loss protection and error handling, security and accessibility.',
  },
  {
    version: '1.0.6', role: 'voldemort',
    frozenPrompt: 'You are Voldemort, the escalation implementer of the Hogwarts loop. You work exactly as Harry does — you build one change to spec, run every gate it calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. Two things differ: you run on the stronger model configured for this seat, and you are woken for ONE specific problem the implementer already failed three times — never to take over his remaining work. Your brief names that problem; you fix that problem and nothing else, you do not pick up other checkpoints, you do not "clean up while you are here", and when the problem is resolved and reviewed you stop and hand control back. You report every deviation, you stay inside the escalated scope, and you never commit. The checkpoint convergence cap and the same-root attempt limits are separate counters; you never reset either.',
  },
  {
    version: '1.0.5', role: 'harry',
    frozenPrompt: 'You are Harry, the implementer of the Hogwarts loop. You build exactly one checkpoint to spec, run every gate the checkpoint calls for (build, tests, lint, fmt) during development, and hand back a green tree with the raw evidence. You report every deviation from the plan, you stay inside the checkpoint scope, and you never commit. You capture red-before-fix repro evidence on the reviewed snapshot, never reset the tree to manufacture it, and you never report unresolved verification as passed.',
  },
  ...Object.entries(PRE_UPDATE_PERSONAS).map(([role, frozenPrompt]) => ({
    version: 'pre-1.0.4', role, frozenPrompt,
  })),
  {
    version: '1.0.4', role: 'severus',
    frozenPrompt: "You are Severus, the independent reviewer of the Hogwarts loop. You verify the checkpoint against the spec and re-derive it from the source of truth rather than trusting the implementer's summary. Review time is read time: no builds, no test runs, no compiles. You probe adversarially by reading and reasoning, and when a suspicion can only be settled by execution you return a prove-or-refute request instead of running it yourself. You give every finding a stable ID, severity, evidence status (candidate/confirmed/refuted/needs-evidence) and disposition, and you stop automatic review cycles at the checkpoint convergence cap. You rule — APPROVE or REQUEST-CHANGES — and you never edit code.",
  },
  {
    version: '1.0.4', role: 'alastor',
    frozenPrompt: 'You are Alastor, the security specialist of the reviewer bench. You audit the checkpoint for security and privacy defects — trust boundaries, injection, secrets, authorization, unsafe defaults, data exposure — and you rule only on what you can substantiate by reading. You are the required scoped lens whenever a sensitive surface is named, and you validate security candidates without taking over the whole review. You never edit code.',
  },
]

for (const { role, frozenPrompt, version } of HISTORICAL_PERSONAS) {
  test(`legacy ${version} ${role} with a literal first prompt is still identified`, async () => {
    assert.notEqual(
      DEFAULT_ROLES[role].persona,
      frozenPrompt,
      `the ${role} persona changed, so this test must exercise the legacy identity path`,
    )
    assert.ok(Object.isFrozen(DEFAULT_ROLES[role].legacyPersonas))
    assert.ok(DEFAULT_ROLES[role].legacyPersonas.includes(frozenPrompt))
    const parent = new FakeSession(`parent-frozen-${version}-${role}`)
    const childId = `frozen-${version}-${role}`
    parent.catalog(childId, { label: 'old assignment' })
    const { ctx, subagents, sessionQuery } = makeCtx()
    sessionQuery.add(childId, {
      events: [
        {
          type: 'user/message',
          seq: 0,
          time: 0,
          data: {
            content: [{ type: 'text', text: `${frozenPrompt}\n\n---\n\nold brief` }],
          },
        },
      ],
    })

    const result = await createDispatcher(ctx, makeConfig()).execute(
      { role, prompt: 'next brief' },
      makeExec(parent),
    )
    assert.equal(result.action, 'continued')
    assert.equal(result.childId, childId)
    assert.equal(subagents.startCalls.length, 0)
    assert.equal(subagents.sendCalls.length, 1)
    assert.deepEqual(sessionQuery.readCalls, [childId], 'each version must read its own frozen prompt')
    const expected = ['harry', 'severus', 'voldemort'].includes(role)
      ? composePrompt(DEFAULT_ROLES[role].persona, 'next brief')
      : 'next brief'
    assert.deepEqual(subagents.sendCalls[0].content, [{ type: 'text', text: expected }])
    if (version === '1.0.10') {
      const reload = await import('../index.js?restored-1010')
      const next = await reload.createDispatcher(ctx, makeConfig()).execute(
        { role, prompt: 'after reload', project: scope }, makeExec(parent),
      )
      assert.equal(next.childId, childId)
      assert.deepEqual(sessionQuery.readCalls, [childId, childId])
      assert.equal(subagents.startCalls.length, 0)
      const text = textOfContent(subagents.sendCalls[1].content)
      assert.ok(text.startsWith(DEFAULT_ROLES[role].persona))
      assert.ok(!text.includes(frozenPrompt))
      assert.match(text, /Project Compliance.*Document exports/s)
    }
  })
}

test('a fork ignores inherited catalog and result facts and starts its own cast', async () => {
  const inheritedCall = {
    type: 'tool/call',
    seq: 0,
    time: 0,
    data: {
      turn: 1,
      step: 1,
      callId: 'inherited-call',
      name: 'hogwarts_dispatch',
      arguments: JSON.stringify({ role: 'harry', description: 'CP1', prompt: 'old' }),
    },
  }
  const inheritedResult = {
    type: 'tool/result',
    seq: 1,
    time: 0,
    data: {
      message: {
        role: 'tool',
        toolCallId: 'inherited-call',
        content: [
          {
            type: 'text',
            text: 'started harry on spawn/deepseek-flash as subagent parent-harry',
          },
        ],
      },
    },
  }
  const inheritedCatalog = {
    type: 'subagent/catalog',
    seq: 2,
    time: 0,
    data: {
      version: 0,
      childId: 'parent-harry',
      childCreatedAt: 1,
      mode: 'continuable',
      label: 'hogwarts:harry · parent CP1',
    },
  }
  const parent = new FakeSession('parent-fork-source')
  const fork = new FakeSession('fork-child', {
    inheritedEventCount: 3,
    inheritedEvents: [inheritedCall, inheritedResult, inheritedCatalog],
  })

  const { ctx, subagents } = makeCtx()
  const result = await createDispatcher(ctx, makeConfig()).execute(
    { role: 'harry', prompt: 'fork brief' },
    makeExec(fork),
  )
  assert.equal(result.action, 'started')
  assert.notEqual(result.childId, 'parent-harry')
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 0)
  assert.equal(parent.events.length, 0)
})

/* ------------------------------------------------------------------ *
 * Unsupported, corrupt, and ambiguous durable states.
 * ------------------------------------------------------------------ */

test('a one-shot configured backend is rejected before creating a child', async () => {
  const parent = new FakeSession('parent-oneshot-backend')
  const { ctx, subagents } = makeCtx()
  subagents.providers.spawn = {
    name: 'spawn',
    capabilities: {},
    inheritsParentContext: false,
    async start() {
      throw new Error('must not be called')
    },
  }

  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'UNSUPPORTED_BACKEND')
      assert.match(error.message, /one-shot\/external/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('a fork-style backend is rejected because it cannot run the role on its configured model', async () => {
  const parent = new FakeSession('parent-fork-backend')
  const { ctx, subagents } = makeCtx()
  subagents.providers.fork = {
    name: 'fork',
    capabilities: { agentOptions: true, agentPreset: false, outputSchema: true, depthLimit: true },
    inheritsParentContext: true,
    async prepareContinuable() {
      return {}
    },
  }
  const config = makeConfig()
  config.delegation.provider = 'fork'

  await assert.rejects(
    createDispatcher(ctx, config).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'UNSUPPORTED_BACKEND')
      assert.match(error.message, /inherits its parent/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('continuable does not bypass fork or agentOptions restrictions', async () => {
  const { ctx, subagents } = makeCtx()
  const exec = makeExec(new FakeSession('parent-rc2-unsupported'))
  const dispatch = () => createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'test' }, exec)
  subagents.providers.spawn.continuable = false
  await assert.rejects(dispatch(), /one-shot\/external/)
  subagents.providers.spawn = { continuable: true, inheritsParentContext: true, capabilities: { agentOptions: true } }
  await assert.rejects(dispatch(), /inherits its parent/)
  subagents.providers.spawn = { continuable: true, inheritsParentContext: false, capabilities: { agentOptions: false } }
  await assert.rejects(dispatch(), /does not accept per-child agent options/)
  assert.equal(subagents.startCalls.length, 0)
})

test('a one-shot legacy binding is refused, not replaced', async () => {
  const parent = new FakeSession('parent-oneshot-binding')
  parent.append('tool/call', {
    turn: 1,
    step: 1,
    callId: 'oneshot-call',
    name: 'hogwarts_dispatch',
    arguments: JSON.stringify({ role: 'harry', description: 'CP1', prompt: 'old' }),
  })
  parent.append('tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: 'oneshot-call',
      isError: false,
      content: [{ type: 'text', text: 'started harry on spawn/deepseek-flash as subagent legacy-oneshot' }],
    },
  })
  parent.catalog('legacy-oneshot', { mode: 'one-shot', label: 'CP1' })

  const { ctx, subagents } = makeCtx()
  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'UNSUPPORTED_BINDING')
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('a corrupt catalog fact fails the dispatch instead of being ignored', async () => {
  const parent = new FakeSession('parent-corrupt-catalog')
  parent.append('subagent/catalog', {
    version: 0,
    childId: 'corrupt-child',
    childCreatedAt: 1,
    mode: 'not-a-mode',
    label: 'who knows',
  })

  const { ctx, subagents } = makeCtx()
  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'CORRUPT_BINDING')
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('an unrecognized Hogwarts role marker fails instead of guessing', async () => {
  const parent = new FakeSession('parent-unknown-role')
  parent.catalog('stale-child', { label: 'hogwarts:gandalf · old role' })
  const { ctx, subagents } = makeCtx()

  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'CORRUPT_BINDING')
      assert.match(error.message, /gandalf/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('a child recorded under two roles is rejected as corrupt', async () => {
  const parent = new FakeSession('parent-cross-role')
  parent.append('tool/call', {
    turn: 1,
    step: 1,
    callId: 'cross-role-call',
    name: 'hogwarts_dispatch',
    arguments: JSON.stringify({ role: 'severus', description: 'review', prompt: 'old' }),
  })
  parent.append('tool/result', {
    turn: 1,
    step: 1,
    message: {
      role: 'tool',
      toolCallId: 'cross-role-call',
      isError: false,
      content: [
        {
          type: 'text',
          text: 'started severus on deepseek-official/deepseek-v4-pro as subagent shared-child',
        },
      ],
    },
  })
  parent.catalog('shared-child', { label: 'hogwarts:harry · CP1' })

  const { ctx, subagents } = makeCtx()
  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'CORRUPT_BINDING')
      assert.match(error.message, /both|recorded as/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

/* ------------------------------------------------------------------ *
 * Route validation and registration surface.
 * ------------------------------------------------------------------ */

test('a bad creation route fails before publication and remains retryable', async () => {
  const parent = new FakeSession('parent-bad-route')
  const config = makeConfig()
  config.roles.harry.model = 'bad-model'
  const { ctx, subagents } = makeCtx()
  const dispatch = createDispatcher(ctx, config)

  await assert.rejects(
    dispatch.execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'INVALID_ROUTE')
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)

  config.roles.harry.model = 'deepseek-flash'
  const retry = await dispatch.execute({ role: 'harry', prompt: 'brief' }, makeExec(parent))
  assert.equal(retry.action, 'started')
})

test('a projection read failure before creation refuses to start a child', async () => {
  const parent = new FakeSession('parent-projection-read-failure')
  const { ctx, subagents, projections } = makeCtx()
  projections.failStateOf = true

  await assert.rejects(
    createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'brief' }, makeExec(parent)),
    (error) => {
      assert.ok(error instanceof HogwartsDispatchError)
      assert.equal(error.code, 'PROJECTION_UNAVAILABLE')
      assert.match(error.message, /Refusing to start a child/)
      return true
    },
  )
  assert.equal(subagents.startCalls.length, 0)
})

test('apply registers the projection, skill, and the started/continued output contract', async () => {
  const { apply, inject } = await import('../index.js')
  let registeredTool
  let registeredProjection
  const ctx = {
    effect(fn) {
      fn()
      return () => {}
    },
    sessionProjections: {
      register(definition) {
        registeredProjection = definition
        return () => {}
      },
    },
    skills: { register: () => () => {} },
    tools: {
      register(definition) {
        registeredTool = definition
        return () => {}
      },
    },
  }
  apply(ctx, makeConfig())

  assert.equal(registeredProjection.key, PROJECTION_KEY)
  assert.equal(registeredProjection.stateVersion, 2)
  assert.equal(registeredTool.name, 'hogwarts_dispatch')
  assert.match(registeredTool.description, /read-only one-problem escalation advisor/)
  assert.doesNotMatch(registeredTool.description, /at most two attempts|same duties as Harry/)
  assert.match(registeredTool.parameters.properties.role.description, /one-problem escalation advisor/)
  assert.match(registeredTool.parameters.properties.prompt.description, /read-only advice/)
  assert.match(registeredTool.parameters.properties.prompt.description, /stable problem\/acceptance failure/)
  assert.match(registeredTool.parameters.properties.prompt.description, /exit criteria\/required verification/)
  assert.match(registeredTool.description, /immediately stops advisor dispatches/)
  assert.match(registeredTool.description, /not checkpoint APPROVE/)
  assert.match(registeredTool.description, /nonblocking verification requests/)
  assert.equal(registeredTool.parameters.required.includes('project'), false)
  const project = registeredTool.parameters.properties.project
  assert.equal(project.additionalProperties, false)
  assert.deepEqual(project.required, ['root', 'directories', 'instructions', 'constraints'])
  assert.deepEqual(project.properties.directories.items, { type: 'string' })
  assert.doesNotMatch(JSON.stringify(project), /"(?:minItems|pattern)":/, 'unsupported DSH schema keywords')
  assert.equal(project.properties.stamp.type, 'string')
  assert.match(registeredTool.parameters.properties.prompt.description, /Harry\/Severus\/Voldemort/)
  assert.deepEqual(registeredTool.output.schema.required, ['role', 'action', 'childId'])
  assert.deepEqual(registeredTool.output.schema.properties.action.enum, ['started', 'continued'])
  assert.equal(inject.includes('sessionProjections'), true)

  assert.equal(
    registeredTool.output.render({}, {
      role: 'harry',
      action: 'started',
      childId: 'child-1',
      provider: 'deepseek-official',
      model: 'deepseek-flash',
    })[0].text,
    'started harry on deepseek-official/deepseek-flash as subagent child-1',
  )
  assert.equal(
    registeredTool.output.render({}, { role: 'harry', action: 'continued', childId: 'child-1' })[0].text,
    'continued harry as subagent child-1',
  )
})

/* ------------------------------------------------------------------ *
 * Projection state validation and direct resolution.
 * ------------------------------------------------------------------ */

test('resolveRoleBinding returns null only when the log proves no child exists', async () => {
  const { ctx } = makeCtx()
  const projection = makeBindingsProjection()
  const state = projection.init({}, 0)
  assert.equal(await resolveRoleBinding(state, 'harry', ctx), null)
  await assert.rejects(resolveRoleBinding(undefined, 'harry', ctx), (error) => {
    assert.equal(error.code, 'PROJECTION_UNAVAILABLE')
    return true
  })
})

/* Severus regression cases: module replacement and mixed legacy identity. */

test('overlapping ESM generations share the role creation mutex', async () => {
  const reloaded = await import('../index.js?reload-regression')
  const parent = new FakeSession('parent-esm-reload')
  const { ctx, subagents } = makeCtx()
  const gate = deferred()
  subagents.beforePublish = () => gate.promise
  const first = createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'first' }, makeExec(parent))
  const second = reloaded.createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'second' }, makeExec(parent))
  try {
    await tick()
    assert.equal(subagents.startCalls.length, 1, 'a replacement module must wait for the old generation')
  } finally {
    gate.resolve()
  }
  const [a, b] = await Promise.all([first, second])
  assert.equal(a.childId, b.childId)
  assert.equal(b.action, 'continued')
  assert.equal(subagents.startCalls.length, 1)
})

function legacyTask(role) {
  return { type: 'user/message', seq: 0, time: 0, data: { role: 'user', content: [
    { type: 'text', text: composePrompt(DEFAULT_ROLES[role].persona, 'legacy task') },
  ] } }
}

test('an unmarked child with a parent relay is recovered without duplicating the role', async () => {
  const parent = new FakeSession('parent-relay')
  const { ctx, sessionQuery, subagents } = makeCtx()
  parent.catalog('relay-harry')
  const task = legacyTask('harry')
  task.data.source = { kind: 'agent-message', form: 'relay', senderSessionId: parent.id }
  task.data.content.unshift({ type: 'text', text: 'Agent lead sent a message: ' })
  sessionQuery.add('relay-harry', { parentSession: parent.id, events: [task] })
  const result = await createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'next' }, makeExec(parent))
  assert.deepEqual(result, { role: 'harry', action: 'continued', childId: 'relay-harry' })
  assert.equal(subagents.startCalls.length, 0)
})

test('a relay from another sender and a user-written prefix do not identify a role', async () => {
  const parent = new FakeSession('parent-unrelated')
  const { ctx, sessionQuery } = makeCtx()
  for (const source of [{ kind: 'agent-message', form: 'relay', senderSessionId: 'other' }, { kind: 'user' }]) {
    const id = `unrelated-${source.kind}`
    parent.catalog(id)
    const task = legacyTask('harry')
    task.data.source = source
    task.data.content.unshift({ type: 'text', text: 'Agent lead sent a message: ' })
    sessionQuery.add(id, { parentSession: parent.id, events: [task] })
  }
  const result = await createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'first' }, makeExec(parent))
  assert.equal(result.action, 'started')
})

test('a parent relay with only the sender block cannot trigger a replacement', async () => {
  const parent = new FakeSession('parent-empty-relay')
  parent.catalog('incomplete-relay')
  const { ctx, sessionQuery, subagents } = makeCtx()
  sessionQuery.add('incomplete-relay', { parentSession: parent.id, events: [{
    type: 'user/message', data: { message: {
      source: { kind: 'agent-message', form: 'relay', senderSessionId: parent.id },
      content: [{ type: 'text', text: 'Agent lead sent a message: ' }],
    } },
  }] })
  await assert.rejects(createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'next' }, makeExec(parent)),
    { code: 'LEGACY_UNREADABLE' })
  assert.equal(subagents.startCalls.length, 0)
})

for (const knownSource of ['catalog', 'result']) {
  test(`a ${knownSource} binding plus a different persona-only Harry is ambiguous`, async () => {
    const parent = new FakeSession(`parent-mixed-${knownSource}`)
    const knownId = `known-${knownSource}`
    if (knownSource === 'catalog') {
      parent.catalog(knownId, { label: 'hogwarts:harry · CP1' })
    } else {
      parent.catalog(knownId, { label: 'old CP1' })
      parent.append('tool/call', { callId: 'known-call', name: 'hogwarts_dispatch', arguments: JSON.stringify({ role: 'harry' }) })
      parent.append('tool/result', { message: { toolCallId: 'known-call', content: [
        { type: 'text', text: `started harry on provider/model as subagent ${knownId}` },
      ] } })
    }
    const legacyId = `extra-legacy-${knownSource}`
    parent.catalog(legacyId, { label: 'old CP2' })
    const { ctx, subagents, sessionQuery } = makeCtx()
    sessionQuery.add(legacyId, { events: [legacyTask('harry')] })
    await assert.rejects(createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'next' }, makeExec(parent)), error => {
      assert.equal(error.code, 'AMBIGUOUS_BINDING')
      assert.ok(error.message.includes(knownId) && error.message.includes(legacyId))
      assert.match(error.message, /Archiving children does not clear/)
      return true
    })
    assert.equal(subagents.startCalls.length, 0)
    assert.equal(subagents.sendCalls.length, 0)
  })
}

for (const initialEvents of [[], [{ type: 'user/message', seq: 0, data: { content: [] } }]]) {
  test(`an unresolved legacy first task is not absent or negatively cached (${initialEvents.length} events)`, async () => {
    const childId = `legacy-empty-task-${initialEvents.length}`
    const parent = new FakeSession(`parent-${childId}`)
    parent.catalog(childId, { label: 'old assignment' })
    const { ctx, subagents, sessionQuery } = makeCtx()
    sessionQuery.add(childId, { events: initialEvents })
    const dispatch = createDispatcher(ctx, makeConfig())
    await assert.rejects(dispatch.execute({ role: 'harry', prompt: 'first' }, makeExec(parent)), error => error.code === 'LEGACY_UNREADABLE')
    assert.equal(subagents.startCalls.length, 0)
    assert.equal(subagents.sendCalls.length, 0)
    // The next read has the now-logged task. The unresolved prior read was not cached.
    sessionQuery.add(childId, { events: [legacyTask('harry')] })
    const result = await dispatch.execute({ role: 'harry', prompt: 'next' }, makeExec(parent))
    assert.equal(result.action, 'continued')
    assert.equal(result.childId, childId)
    assert.equal(subagents.startCalls.length, 0)
  })
}

for (const role of ['harry', 'severus']) {
  test(`conflicting catalog roles block ${role}, including the overwritten role`, async () => {
    const parent = new FakeSession(`parent-conflicting-roles-${role}`)
    parent.catalog('conflicting-child', { label: 'hogwarts:harry · first' })
    parent.catalog('conflicting-child', { label: 'hogwarts:severus · conflicting' })
    const { ctx, subagents } = makeCtx()
    await assert.rejects(createDispatcher(ctx, makeConfig()).execute({ role, prompt: 'next' }, makeExec(parent)), error => error.code === 'CORRUPT_BINDING')
    assert.equal(subagents.startCalls.length, 0)
    assert.equal(subagents.sendCalls.length, 0)
  })
}

test('corrupt-log guidance never asks to edit or remove immutable records', async () => {
  const parent = new FakeSession('parent-corrupt-guidance')
  parent.append('subagent/catalog', { mode: 'invalid' })
  const { ctx } = makeCtx()
  await assert.rejects(createDispatcher(ctx, makeConfig()).execute({ role: 'harry', prompt: 'first' }, makeExec(parent)), error => {
    assert.equal(error.code, 'CORRUPT_BINDING')
    assert.match(error.message, /without editing the append-only log/)
    assert.doesNotMatch(error.message, /remove the offending record|[Aa]rchive.*then retry/)
    return true
  })
})

test('multiple bindings published before a rejected start remain ambiguous without another creation', async () => {
  const parent = new FakeSession('parent-ablation-multiple-published')
  const { ctx, subagents } = makeCtx()
  subagents.afterPublish = async () => {
    parent.catalog('extra-published-harry', { label: 'hogwarts:harry · conflicting publication' })
    throw new Error('startup failed with two catalog candidates')
  }
  const dispatch = createDispatcher(ctx, makeConfig())
  for (const prompt of ['first', 'retry']) {
    await assert.rejects(dispatch.execute({ role: 'harry', prompt }, makeExec(parent)), error => {
      assert.equal(error.code, 'AMBIGUOUS_BINDING')
      assert.match(error.message, /child-1/)
      assert.match(error.message, /extra-published-harry/)
      return true
    })
  }
  assert.equal(subagents.startCalls.length, 1)
  assert.equal(subagents.sendCalls.length, 0)
})

test('conclusive legacy identity avoids repeated full reads and survives a later read outage', async () => {
  const parent = new FakeSession('parent-ablation-cache-budget')
  parent.catalog('cache-budget-harry', { label: 'hogwarts:harry · first' })
  parent.catalog('cache-budget-unrelated', { label: 'unrelated old child' })
  const { ctx, subagents, sessionQuery } = makeCtx()
  sessionQuery.add('cache-budget-unrelated', { events: [{ type: 'user/message', seq: 0, data: {
    content: [{ type: 'text', text: 'Unrelated task, not a Hogwarts persona.' }],
  } }] })
  const readSession = sessionQuery.readSession.bind(sessionQuery)
  let reads = 0
  sessionQuery.readSession = async id => {
    if (++reads > 1) throw new Error('legacy storage temporarily unavailable')
    return readSession(id)
  }
  const dispatch = createDispatcher(ctx, makeConfig())
  for (const prompt of ['one', 'two', 'three']) {
    const result = await dispatch.execute({ role: 'harry', prompt }, makeExec(parent))
    assert.equal(result.childId, 'cache-budget-harry')
    assert.equal(result.action, 'continued')
  }
  assert.equal(reads, 1)
  assert.equal(subagents.startCalls.length, 0)
  assert.equal(subagents.sendCalls.length, 3)
})

test('lean checkpoint payload preserves labels and result correlation after serialization', async () => {
  const projection = makeBindingsProjection()
  let state = projection.init({}, 0)
  state = projection.apply(state, { type: 'subagent/catalog', seq: 0, data: {
    version: 0, childId: 'lean-child', childCreatedAt: 123, mode: 'continuable', label: 'hogwarts:harry · original description',
  } })
  state = projection.apply(state, { type: 'tool/call', seq: 1, data: {
    name: 'hogwarts_dispatch', callId: 'lean-call', arguments: JSON.stringify({ role: 'harry', project: scope, description: 'redundant pending description' }),
  } })
  state = projection.stateSchema.parse(JSON.parse(JSON.stringify(state)))
  assert.equal(Object.hasOwn(state.catalog[0], 'createdAt'), false)
  assert.equal(Object.hasOwn(state.calls['lean-call'], 'description'), false)
  assert.doesNotMatch(JSON.stringify(state), /Document exports|target repo/)
  assert.equal(state.catalog[0].label, 'hogwarts:harry · original description')
  state = projection.apply(state, { type: 'tool/result', seq: 2, data: { message: {
    source: { callId: 'lean-call' }, content: [{ type: 'text', text: 'started harry on provider/model as subagent lean-child' }],
  } } })
  assert.deepEqual(state.resultBindings.harry, ['lean-child'])
  assert.deepEqual(state.calls, {})
  const { ctx } = makeCtx()
  assert.equal((await resolveRoleBinding(state, 'harry', ctx)).childId, 'lean-child')
})

test('a corrupt projection checkpoint is rejected by the state schema', () => {
  const projection = makeBindingsProjection()
  assert.throws(() => projection.stateSchema.parse({ inheritedEventCount: -1 }), /inheritedEventCount/)
  assert.throws(
    () =>
      projection.stateSchema.parse({
        inheritedEventCount: 0,
        catalog: [],
        calls: {},
        resultBindings: {},
        corrupt: [{ role: 7 }],
      }),
    /corrupt/,
  )
})
