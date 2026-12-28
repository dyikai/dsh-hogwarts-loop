// Run in the role's authorized shell, never in the dispatch service. The caller
// verifies the target boundary and resolves custom candidates and precedence.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, sep, win32 } from 'node:path'

const defaults = ['AGENTS.md', 'CLAUDE.md', 'AGENTS.local.md', 'CLAUDE.local.md']
const supplemental = 'AGENTS.override.md'

function discover(target, paths) {
  if (!target || !isAbsolute(target) || !paths.length) {
    throw new Error('Supply the absolute repository root and relative directories (use . for root).')
  }
  const root = realpathSync(target)
  const ancestors = new Set([''])
  const directories = new Set()
  for (const path of paths) {
    if (!path.trim() || win32.parse(path).root || path.split(/[\\/]/).includes('..')) {
      throw new Error(`Invalid project directory: ${path}`)
    }
    let dir = '.'
    for (const part of path.split(sep === '/' ? '/' : /[\\/]/)) {
      if (!part || part === '.') continue
      dir = join(dir, part)
      ancestors.add(dir)
    }
    directories.add(dir)
  }

  const scope = [...directories].sort()
  const hash = createHash('sha256').update(JSON.stringify([root, scope]))
  const instructions = []
  // Parents precede children, so a symlink fails before probing below it.
  for (const dir of [...ancestors].sort()) {
    const stat = lstatSync(join(root, dir), { throwIfNoEntry: false })
    if (!stat) continue // Planned directory; its existing ancestors still apply.
    if (!stat.isDirectory()) throw new Error(`Check non-directory or symlink scope directly: ${dir || root}`)
    const seen = new Set()
    for (const name of [...defaults, supplemental]) {
      const path = join(dir, name)
      const file = join(root, path)
      const info = lstatSync(file, { throwIfNoEntry: false })
      if (!info) continue
      if (!info.isFile() || info.size > 1_048_576) {
        throw new Error(`Check non-regular or oversized instruction file directly: ${path}`)
      }
      const bytes = readFileSync(file)
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()
      if (!text) continue
      hash.update(JSON.stringify([path, bytes.length])).update(bytes)
      // DSH collapses identical trimmed defaults within one directory. An
      // override is a separate lead, never a reason to drop a DSH source.
      if (name !== supplemental && seen.has(text)) continue
      seen.add(text)
      instructions.push(path)
    }
  }
  return { root, directories: scope, instructions, stamp: hash.digest('hex') }
}

try {
  console.log(JSON.stringify(discover(process.argv[2], process.argv.slice(3))))
} catch (error) {
  console.error(error.message)
  process.exitCode = 1
}
