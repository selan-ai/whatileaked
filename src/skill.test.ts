import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { parseCommand } from '#commands'
import { FINGERPRINT_CHARS } from '#report/terminal-reporter'

// The skill is what an agent reads instead of the README, so it drifts
// silently: it once told agents to run `whatileaked --version`, which the CLI
// refuses with exit 2, and to run a `dist/` build no checkout contains.
const root = join(import.meta.dirname, '..')
const skill = readFileSync(join(root, 'skills', 'whatileaked', 'SKILL.md'), 'utf8')
const invocations = [...skill.matchAll(/^ {4}(?:whatileaked|node (\S+))(?: (\S+))?$/gm)]

test('the skill runs the CLI the ways it actually works', () => {
  assert.ok(invocations.length > 0)
  for (const [line, script, argument] of invocations) {
    assert.notEqual(parseCommand(argument === undefined ? [] : [argument]), null, line)
    if (script !== undefined) assert.ok(existsSync(join(root, script)), line)
  }
})

test('the skill names the fingerprint length the output prints', () => {
  assert.equal(skill.match(/(\d+) character code/)?.[1], String(FINGERPRINT_CHARS))
})
