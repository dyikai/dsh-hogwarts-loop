import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { setImmediate } from 'node:timers/promises'

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

// Observe only the shared form's catalog effect, not the rendered UI.
async function loadCatalog(services) {
  let entry, configure, catalog
  const loader = { load(value) { entry = value } }
  runInNewContext(source, { window: { __ModuleLoader__: loader } })
  const plugin = entry.factory(() => ({
    createElement: (type, props, ...children) => ({ type, props, children }),
    useState: (initial) => [initial, (next) => { catalog = typeof next === 'function' ? next(initial) : next }],
    useEffect: (effect) => effect(),
  }))
  const ctx = {
    get: (key) => services[key],
    remote: { $on: () => () => {} },
    slots: {
      inject: (_, register) => register(),
      register: ({ name }, component) => { if (name === 'plugins.row.config') configure = component },
    },
  }
  for (const name of plugin.inject) {
    if (name.startsWith('remote.')) assert.ok(services[name], `missing required service ${name}`)
  }
  plugin.apply(ctx)
  const form = configure({ form: { state: { status: 'ready' } } }).children.find(Boolean)
  form.type(form.props)
  await setImmediate()
  return catalog
}

test('the settings form uses models.catalog on RC2 and session.modelCatalog on older hosts', async () => {
  const groups = [{ id: 'provider', models: [{ id: 'model' }] }]
  const catalog = async () => ({ ok: true, value: { groups } })
  const modern = await loadCatalog({ 'remote.models': { catalog } })
  assert.equal(modern.groups, groups)
  const legacy = await loadCatalog({ 'remote.session': { modelCatalog: catalog } })
  assert.equal(legacy.groups, groups)
})

test('a failed modern catalog request does not retry a different API', async () => {
  let retries = 0
  const catalog = await loadCatalog({
    'remote.models': { catalog: async () => ({ ok: false }) },
    'remote.session': { modelCatalog: () => { retries++ } },
  })
  assert.equal(retries, 0)
  assert.equal(catalog.status, 'error')
})
