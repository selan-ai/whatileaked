import assert from 'node:assert/strict'
import { mkdir, mkdtemp, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ClineSource, clineExtensionDirs, clineRulePaths } from '#sources/cline-source'
import { FileKind, type ScanFile } from '#sources/source'

const home = async (): Promise<string> => await mkdtemp(join(tmpdir(), 'whatileaked-home-'))

async function discover(source: ClineSource): Promise<ScanFile[]> {
  const found: ScanFile[] = []
  for await (const file of source.discover()) found.push(file)
  return found
}

test('finds session and subagent messages, not the manifest', async () => {
  const root = await home()
  const session = join(root, '.cline', 'data', 'sessions', '1731744000000_abcde')
  await mkdir(session, { recursive: true })
  await writeFile(join(session, '1731744000000_abcde.json'), '{"cwd":"/work/app"}')
  await writeFile(join(session, '1731744000000_abcde.messages.json'), '{"messages":[]}')
  await writeFile(join(session, 'researcher.messages.json'), '{"messages":[]}')

  const found = await discover(new ClineSource(root))
  assert.deepEqual(found.map((file) => file.path).sort(), [
    join(session, '1731744000000_abcde.messages.json'),
    join(session, 'researcher.messages.json'),
  ])
  for (const file of found) {
    assert.equal(file.source, 'cline')
    assert.equal(file.kind, FileKind.transcript)
  }
})

test('finds tasks kept from before v4', async () => {
  const root = await home()
  const task = join(root, '.cline', 'data', 'tasks', '1700000000000')
  await mkdir(task, { recursive: true })
  await writeFile(join(task, 'api_conversation_history.json'), '[]')
  await writeFile(join(task, 'ui_messages.json'), '[]')

  const found = await discover(new ClineSource(root))
  assert.deepEqual(
    found.map((file) => file.path),
    [join(task, 'api_conversation_history.json')],
  )
})

test('reads a moved data folder and a separate sessions folder', async () => {
  const root = await home()
  const data = join(root, 'cline-data')
  const sessions = join(root, 'cline-sessions', 's1')
  await mkdir(join(data, 'sessions', 's0'), { recursive: true })
  await mkdir(sessions, { recursive: true })
  await writeFile(join(data, 'sessions', 's0', 's0.messages.json'), '{}')
  await writeFile(join(sessions, 's1.messages.json'), '{}')

  const found = await discover(new ClineSource(root, data, join(root, 'cline-sessions')))
  assert.deepEqual(found.map((file) => file.path).sort(), [
    join(data, 'sessions', 's0', 's0.messages.json'),
    join(sessions, 's1.messages.json'),
  ])
})

test('finds tasks the VS Code extension kept in the editor folder', async () => {
  const root = await home()
  const extension = join(root, '.config', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev')
  const task = join(extension, 'tasks', '1690000000000')
  await mkdir(task, { recursive: true })
  await writeFile(join(task, 'api_conversation_history.json'), '[]')
  await writeFile(join(task, 'ui_messages.json'), '[]')

  const dirs = clineExtensionDirs(root)
  assert.ok(dirs.includes(extension))
  const found = await discover(new ClineSource(root, undefined, undefined, dirs))
  assert.deepEqual(
    found.map((file) => file.path),
    [join(task, 'api_conversation_history.json')],
  )
})

test('looks for the extension where APPDATA and XDG_CONFIG_HOME point', () => {
  const dirs = clineExtensionDirs('/h', '/win/roaming', '/xdg')
  assert.ok(
    dirs.includes(join('/xdg', 'Cursor', 'User', 'globalStorage', 'saoudrizwan.claude-dev')),
  )
  assert.ok(
    dirs.includes(join('/win/roaming', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev')),
  )
  assert.ok(
    !dirs.includes(
      join('/h', '.config', 'Code', 'User', 'globalStorage', 'saoudrizwan.claude-dev'),
    ),
  )
})

test('finds global rules as instructions, not other files beside them', async () => {
  const root = await home()
  const documents = join(root, 'Documents', 'Cline', 'Rules')
  const cline = join(root, '.cline', 'rules')
  const agents = join(root, '.agents')
  await mkdir(documents, { recursive: true })
  await mkdir(cline, { recursive: true })
  await mkdir(agents, { recursive: true })
  await writeFile(join(documents, 'deploy.md'), 'use the token')
  await writeFile(join(documents, 'notes.txt'), 'more')
  await writeFile(join(documents, 'image.png'), '')
  await writeFile(join(root, 'shared.markdown'), 'linked')
  await symlink(join(root, 'shared.markdown'), join(cline, 'shared.markdown'))
  await writeFile(join(agents, 'AGENTS.md'), 'global')

  const found = await discover(
    new ClineSource(root, undefined, undefined, [], clineRulePaths(root)),
  )
  assert.deepEqual(found.map((file) => file.path).sort(), [
    join(agents, 'AGENTS.md'),
    join(documents, 'deploy.md'),
    join(documents, 'notes.txt'),
    join(root, 'shared.markdown'),
  ])
  for (const file of found) assert.equal(file.kind, FileKind.memory)
})

test('looks for rules where CLINE_DIR and OneDrive point', () => {
  const paths = clineRulePaths('/h', '/moved', ['/od', undefined])
  assert.ok(paths.includes(join('/moved', 'rules')))
  assert.ok(paths.includes(join('/h', '.cline', 'rules')))
  assert.ok(paths.includes(join('/h', 'Cline', 'Rules')))
  assert.ok(paths.includes(join('/od', 'Documents', 'Cline', 'Rules')))
})
