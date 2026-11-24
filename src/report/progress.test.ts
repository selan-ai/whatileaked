import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Progress } from '#report/progress'

function paint(files: number): string {
  const writes: string[] = []
  new Progress((text) => writes.push(text), true).advance(files, 'billing-api')
  return writes.join('')
}

test('the file count is grouped like every other count', () => {
  assert.match(paint(1000), /reading 1,000 files — billing-api/)
})

test('nothing is painted when progress is off', () => {
  const writes: string[] = []
  new Progress((text) => writes.push(text), false).advance(8, 'billing-api')
  assert.deepEqual(writes, [])
})
