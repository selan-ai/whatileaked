import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { QwenCodeSource, qwenDirs } from '#sources/qwen-code-source'
import { FileKind, type ScanFile } from '#sources/source'

const home = async (): Promise<string> => await mkdtemp(join(tmpdir(), 'whatileaked-home-'))

async function discover(root: string): Promise<ScanFile[]> {
  const found: ScanFile[] = []
  for await (const file of new QwenCodeSource(root).discover()) found.push(file)
  return found
}

const record = (cwd: string): string =>
  `${JSON.stringify({ uuid: 'u1', parentUuid: null, sessionId: 's1', type: 'user', cwd, message: { parts: [{ text: 'hi' }] } })}\n`

test('finds session and subagent chats, labelled by the session cwd', async () => {
  const root = await home()
  const project = join(root, '.qwen', 'projects', '-work-billing-api')
  await mkdir(join(project, 'chats'), { recursive: true })
  await mkdir(join(project, 'subagents', 's1'), { recursive: true })
  await writeFile(join(project, 'chats', 's1.jsonl'), record('/work/billing-api'))
  await writeFile(join(project, 'subagents', 's1', 'agent-a1.jsonl'), record('/work/billing-api'))

  const found = await discover(root)
  assert.deepEqual(found.map((file) => [file.kind, file.project, file.path]).sort(), [
    [FileKind.transcript, 'billing-api', join(project, 'chats', 's1.jsonl')],
    [FileKind.transcript, 'billing-api', join(project, 'subagents', 's1', 'agent-a1.jsonl')],
  ])
  for (const file of found) assert.equal(file.source, 'qwen-code')
})

test('finds QWEN.md, cross-project memories and project memory as memory files', async () => {
  const root = await home()
  const qwen = join(root, '.qwen')
  const project = join(qwen, 'projects', '-work-alpha')
  await mkdir(join(project, 'chats'), { recursive: true })
  await mkdir(join(project, 'memory'), { recursive: true })
  await mkdir(join(qwen, 'memories'), { recursive: true })
  await writeFile(join(qwen, 'QWEN.md'), '# instructions\n')
  await writeFile(join(qwen, 'memories', 'MEMORY.md'), '# user\n')
  await writeFile(join(project, 'chats', 's1.jsonl'), record('/work/alpha'))
  await writeFile(join(project, 'memory', 'MEMORY.md'), '# project\n')

  const memory = (await discover(root)).filter((file) => file.kind === FileKind.memory)
  assert.deepEqual(
    memory.map((file) => file.project),
    ['qwen-code', 'qwen-code', 'alpha'],
  )
})

test('ignores settings, credentials and other project folders', async () => {
  const root = await home()
  const qwen = join(root, '.qwen')
  await mkdir(join(qwen, 'projects', '-work-alpha', 'workflows'), { recursive: true })
  await writeFile(join(qwen, 'settings.json'), '{}')
  await writeFile(join(qwen, 'oauth_creds.json'), '{}')
  await writeFile(join(qwen, 'projects', '-work-alpha', 'workflows', 'w.jsonl'), '{}\n')

  assert.deepEqual(await discover(root), [])
})

test('reads the default folder and the ones QWEN_HOME and QWEN_RUNTIME_DIR name', () => {
  assert.deepEqual(qwenDirs('/h', {}), [join('/h', '.qwen')])
  assert.deepEqual(qwenDirs('/h', { QWEN_HOME: '~/q', QWEN_RUNTIME_DIR: '/r' }), [
    join('/h', '.qwen'),
    resolve('/h', 'q'),
    resolve('/r'),
  ])
  assert.deepEqual(qwenDirs('/h', { QWEN_HOME: '', QWEN_RUNTIME_DIR: '/h/.qwen' }), [
    join('/h', '.qwen'),
  ])
})
