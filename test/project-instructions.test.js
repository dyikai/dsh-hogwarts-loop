import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const script = fileURLToPath(new URL('../skill/scripts/project-instructions.mjs', import.meta.url))

function fixture(t) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'hogwarts-scope-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  const root = join(parent, 'test repo')
  const child = join(root, 'src', 'core')
  mkdirSync(child, { recursive: true })
  function put(path, text) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, text)
  }
  function run(...args) {
    return spawnSync(process.execPath, [script, ...args], { cwd: parent, encoding: 'utf8' })
  }
  function discover(paths, cwd = parent) {
    const result = spawnSync(process.execPath, [script, root, ...paths], { cwd, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  return { parent, root, child, put, run, discover }
}

test('explicit target works above and below it; no rules creates nothing; root only includes planned paths', t => {
  const { root, child, put, discover } = fixture(t)
  put('../AGENTS.md', 'unrelated parent')
  put('../sibling/AGENTS.md', 'unrelated sibling')
  const dirs = ['src/core/new', '.']
  const empty = discover(dirs)
  assert.deepEqual(empty.instructions, [])
  assert.deepEqual(readdirSync(root), ['src'])
  assert.deepEqual(readdirSync(child), [])
  put('AGENTS.md', 'document every exported function')
  const found = discover(dirs)
  assert.deepEqual(found, discover(['.', './src/core/new', '.'], child))
  assert.equal(found.root, root)
  assert.deepEqual(found.directories, ['.', join('src', 'core', 'new')])
  assert.deepEqual(found.instructions, ['AGENTS.md'])
  assert.notEqual(found.stamp, empty.stamp)
  assert.doesNotMatch(JSON.stringify(found), /document every/)
})

test('DSH candidates are additive, deduplicated per directory; override never masks base or siblings', t => {
  const { put, discover } = fixture(t)
  put('AGENTS.md', 'comments')
  put('CLAUDE.md', ' comments\n')
  put('AGENTS.local.md', 'tests')
  put('CLAUDE.local.md', 'build')
  put('src/AGENTS.md', 'names')
  put('src/core/AGENTS.md', 'comments')
  put('src/core/AGENTS.override.md', 'layering')
  put('docs/AGENTS.md', 'unrelated')
  const core = discover(['src/core'])
  assert.deepEqual(core.instructions, ['AGENTS.md', 'AGENTS.local.md', 'CLAUDE.local.md',
    join('src', 'AGENTS.md'), join('src', 'core', 'AGENTS.md'), join('src', 'core', 'AGENTS.override.md')])
  assert.deepEqual(discover(['src/ui']).instructions, core.instructions.slice(0, 4))
  put('docs/AGENTS.md', 'unrelated edit')
  assert.deepEqual(discover(['src/core']), core)
  assert.notEqual(discover(['src/core', 'src/ui']).stamp, core.stamp)
})

test('stamp tracks rule additions, edits of equal length, removal and override changes', t => {
  const { root, put, discover } = fixture(t)
  const lookup = () => discover(['src/core'])
  put('AGENTS.md', 'docs')
  const baseline = lookup()
  put('src/AGENTS.override.md', ' \n')
  assert.deepEqual(lookup().instructions, ['AGENTS.md'])
  put('src/AGENTS.override.md', 'rule A')
  const first = lookup()
  put('src/AGENTS.override.md', 'rule B')
  const second = lookup()
  assert.equal(new Set([baseline.stamp, first.stamp, second.stamp]).size, 3)
  unlinkSync(join(root, 'src', 'AGENTS.override.md'))
  assert.deepEqual(lookup(), baseline)
})

test('invalid roots, traversal, unreadable sources and symlinks fail without a partial manifest', t => {
  const { parent, root, child, put, run } = fixture(t)
  function fails(...args) {
    const result = run(...args)
    assert.equal(result.status, 1, args.join(' '))
    assert.equal(result.stdout, '')
    assert.ok(result.stderr.trim())
  }
  fails('relative', '.')
  fails(root)
  for (const dir of ['', '  ', '../sibling', 'src\\..\\sibling', child, 'C:\\outside']) fails(root, dir)
  put('AGENTS.md', 'base')
  mkdirSync(join(child, 'AGENTS.md'))
  fails(root, 'src/core')
  symlinkSync(parent, join(root, 'linked'), 'junction')
  fails(root, 'linked/sub')
  put('src/AGENTS.md', Buffer.from([0xff]))
  fails(root, 'src')
  put('src/AGENTS.md', 'x'.repeat(1_048_577))
  fails(root, 'src')
})
