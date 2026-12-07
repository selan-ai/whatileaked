import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Progress } from '#report/progress'
import { TerminalReporter } from '#report/terminal-reporter'
import { fakeSecret } from '#scan/fake-secret'
import { KeywordIndex } from '#scan/keyword-index'
import { compileRules } from '#scan/rule'
import { Scanner } from '#scan/scanner'
import { SECRET_RULE_SOURCES } from '#scan/secret-rules'
import { ScanRun } from '#scan-run'
import { type GooseDirs, GooseSource, gooseDirs } from '#sources/goose-source'
import { loadSqlite } from '#sources/opencode-source'
import { FileKind, type ScanFile } from '#sources/source'

const sqlite = await loadSqlite()
const needsSqlite = { skip: sqlite === null ? 'node:sqlite is not available here' : false }

async function home(): Promise<{ root: string; dirs: GooseDirs }> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'whatileaked-goose-')))
  const [dirs] = gooseDirs(root, {})
  return { root, dirs: dirs as GooseDirs }
}

async function discover(source: GooseSource): Promise<ScanFile[]> {
  const found: ScanFile[] = []
  for await (const file of source.discover()) found.push(file)
  return found
}

async function scan(source: GooseSource): Promise<{ count: number; output: string }> {
  const lines: string[] = []
  const run = new ScanRun(
    [source],
    new Scanner(new KeywordIndex(compileRules(SECRET_RULE_SOURCES))),
    new TerminalReporter((line) => lines.push(line)),
    new Progress(() => {}, false),
  )
  const count = await run.run()
  return { count, output: lines.join('\n') }
}

/** The tables read, as Goose's schema lays them out. */
async function plantDatabase(dirs: GooseDirs, user: string, thread: string): Promise<string> {
  const sessions = join(dirs.data, 'sessions')
  await mkdir(sessions, { recursive: true })
  const path = join(sessions, 'sessions.db')
  const db = new (sqlite as NonNullable<typeof sqlite>).DatabaseSync(path)
  db.exec(`
    CREATE TABLE sessions (id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '',
      working_dir TEXT NOT NULL, extension_data TEXT DEFAULT '{}');
    CREATE TABLE messages (id INTEGER PRIMARY KEY AUTOINCREMENT, message_id TEXT,
      session_id TEXT NOT NULL, role TEXT NOT NULL, content_json TEXT NOT NULL,
      created_timestamp INTEGER NOT NULL);
    CREATE TABLE thread_messages (id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL, session_id TEXT, message_id TEXT, role TEXT NOT NULL,
      content_json TEXT NOT NULL, created_timestamp INTEGER NOT NULL);
  `)
  db.prepare('INSERT INTO sessions (id, working_dir) VALUES (?, ?)').run(
    '20261204_1',
    '/Users/t/code/billing-api',
  )
  db.prepare(
    'INSERT INTO messages (session_id, role, content_json, created_timestamp) VALUES (?, ?, ?, ?)',
  ).run('20261204_1', 'user', JSON.stringify([{ type: 'text', text: user }]), 1)
  db.prepare(
    'INSERT INTO thread_messages (thread_id, session_id, role, content_json, created_timestamp) VALUES (?, ?, ?, ?, ?)',
  ).run('t1', null, 'user', JSON.stringify([{ type: 'text', text: thread }]), 2)
  db.close()
  return path
}

test('yields nothing when Goose is not installed', async () => {
  const { dirs } = await home()
  assert.deepEqual(await discover(new GooseSource(dirs)), [])
})

test('finds tokens in session and thread messages', needsSqlite, async () => {
  const { dirs } = await home()
  const one = fakeSecret(61, 36)
  const two = fakeSecret(62, 36)
  await plantDatabase(dirs, `use GITHUB_TOKEN=ghp_${one}`, `and ghp_${two}`)

  const { count, output } = await scan(new GooseSource(dirs))
  assert.equal(count, 2)
  assert.match(output, /github-pat/)
  assert.match(output, /billing-api/)
  assert.match(output, /sessions\.db/)
  assert.ok(!output.includes(one))
  assert.ok(!output.includes(two))
})

test('where node:sqlite is missing, says the database was not scanned', async () => {
  const { dirs } = await home()
  await mkdir(join(dirs.data, 'sessions'), { recursive: true })
  await writeFile(join(dirs.data, 'sessions', 'sessions.db'), '')

  const { output } = await scan(new GooseSource(dirs, async () => null))
  assert.match(output, /did not scan/)
  assert.match(output, /sessions\.db/)
})

test('finds legacy sessions, request logs and global instructions', async () => {
  const { dirs } = await home()
  const sessions = join(dirs.data, 'sessions')
  const logs = join(dirs.state, 'logs')
  const memory = join(dirs.config, 'memory')
  for (const dir of [sessions, logs, memory]) await mkdir(dir, { recursive: true })
  await writeFile(join(sessions, '20240101_120000.jsonl'), '{"description":"x"}\n')
  await writeFile(join(logs, 'llm_request.0.jsonl'), '{"input":{}}\n')
  await writeFile(join(logs, 'goose.log.jsonl'), '{}\n')
  await writeFile(join(dirs.config, '.goosehints'), 'hint')
  await writeFile(join(dirs.config, 'AGENTS.md'), 'rules')
  await writeFile(join(memory, 'deploy.txt'), 'memory')
  await writeFile(join(dirs.config, 'config.yaml'), 'GOOSE_PROVIDER: x')

  const found = await discover(new GooseSource(dirs))
  const kinds = Object.fromEntries(found.map((file) => [file.path, file.kind]))
  assert.deepEqual(kinds, {
    [join(dirs.config, '.goosehints')]: FileKind.memory,
    [join(dirs.config, 'AGENTS.md')]: FileKind.memory,
    [join(memory, 'deploy.txt')]: FileKind.memory,
    [join(sessions, '20240101_120000.jsonl')]: FileKind.transcript,
    [join(logs, 'llm_request.0.jsonl')]: FileKind.transcript,
  })
})

test('finds a token in a request log', async () => {
  const { dirs } = await home()
  const token = fakeSecret(63, 36)
  await mkdir(join(dirs.state, 'logs'), { recursive: true })
  await writeFile(
    join(dirs.state, 'logs', 'llm_request.3.jsonl'),
    `${JSON.stringify({ input: { messages: [{ role: 'user', content: `ghp_${token}` }] } })}\n`,
  )

  const { count } = await scan(new GooseSource(dirs))
  assert.equal(count, 1)
})

test('keeps the default folders beside moved ones, and adds GOOSE_PATH_ROOT', () => {
  const dirs = gooseDirs('/home/t', {
    XDG_DATA_HOME: '/data',
    XDG_STATE_HOME: 'relative',
    APPDATA: 'C:\\Users\\t\\AppData\\Roaming',
    GOOSE_PATH_ROOT: '/srv/goose',
  })
  assert.deepEqual(dirs[0], {
    data: '/home/t/.local/share/goose',
    state: '/home/t/.local/state/goose',
    config: '/home/t/.config/goose',
  })
  assert.deepEqual(dirs[1], {
    data: '/data/goose',
    state: '/home/t/.local/state/goose',
    config: '/home/t/.config/goose',
  })
  assert.deepEqual(dirs.at(-1), {
    data: '/srv/goose/data',
    state: '/srv/goose/state',
    config: '/srv/goose/config',
  })
  assert.equal(dirs.length, 4)
})

test('lists the default folders once when nothing moves them', () => {
  assert.equal(gooseDirs('/home/t', {}).length, 2)
})
