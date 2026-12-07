import { basename, isAbsolute, join } from 'node:path'
import { FileExtension, listFiles, listJsonl, resolveFile } from '#sources/listing'
import { loadSqlite, type Sqlite } from '#sources/opencode-source'
import { FileKind, type ScanFile, type Source, type StoredMessage } from '#sources/source'
import { SourceName } from '#transcript/entry'

/** Goose's three folders. On Linux and macOS they are `~/.local/share/goose`,
 *  `~/.local/state/goose` and `~/.config/goose`; on Windows `data` and
 *  `config` under `%APPDATA%\Block\goose`, where the data folder holds the
 *  state too. */
export interface GooseDirs {
  data: string
  state: string
  config: string
}

/**
 * Goose keeps every session in one SQLite database, `sessions/sessions.db` in
 * its data folder: the `messages` table, and `thread_messages` for chats kept
 * as threads. Sessions from before that database stay beside it as
 * `<id>.jsonl` after Goose imports them.
 *
 * Every request sent to a model is also written whole to
 * `logs/llm_request.<n>.jsonl` in the state folder, the last ten kept, and
 * those outlive a deleted session.
 *
 * `.goosehints` and `AGENTS.md` in the config folder, and the global memories
 * in its `memory/` folder, go into every session's system prompt.
 *
 * The database also holds each session's settings and token counts, which were
 * never sent anywhere; only the two message tables are read.
 */
export class GooseSource implements Source {
  readonly name = SourceName.goose
  readonly #dirs: GooseDirs
  readonly #load: () => Promise<Sqlite | null>

  constructor(dirs: GooseDirs, load: () => Promise<Sqlite | null> = loadSqlite) {
    this.#dirs = dirs
    this.#load = load
  }

  async *discover(): AsyncIterable<ScanFile> {
    const { data, state, config } = this.#dirs

    const memory = join(config, 'memory')
    const instructions = [
      join(config, '.goosehints'),
      join(config, 'AGENTS.md'),
      ...(await listFiles(memory, FileExtension.text)).map((file) => join(memory, file)),
    ]
    for (const path of instructions) {
      const real = await resolveFile(path)
      if (real !== null) {
        yield { source: this.name, kind: FileKind.memory, path: real, project: this.name }
      }
    }

    const sessions = join(data, 'sessions')
    const database = await resolveFile(join(sessions, 'sessions.db'))
    if (database !== null) {
      const sqlite = await this.#load()
      yield {
        ...this.#transcript(database),
        messages: sqlite === null ? null : () => readMessages(sqlite, database, this.name),
      }
    }
    for (const file of await listJsonl(sessions)) yield this.#transcript(join(sessions, file))

    const logs = join(state, 'logs')
    for (const file of await listJsonl(logs)) {
      if (file.startsWith('llm_request.')) yield this.#transcript(join(logs, file))
    }
  }

  #transcript(path: string): ScanFile {
    return { source: this.name, kind: FileKind.transcript, path, project: this.name }
  }
}

/** Read-only, so a running Goose is never blocked or written to. */
async function* readMessages(
  sqlite: Sqlite,
  path: string,
  fallback: string,
): AsyncIterable<StoredMessage> {
  const db = new sqlite.DatabaseSync(path, { readOnly: true })
  try {
    const tables = new Set(
      db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name)),
    )

    const directories = new Map<string, string>()
    if (tables.has('sessions')) {
      for (const row of db.prepare('SELECT id, working_dir FROM sessions').iterate()) {
        if (typeof row.id === 'string' && typeof row.working_dir === 'string') {
          directories.set(row.id, row.working_dir)
        }
      }
    }

    for (const table of ['messages', 'thread_messages']) {
      if (!tables.has(table)) continue
      for (const row of db.prepare(`SELECT session_id, content_json FROM ${table}`).iterate()) {
        if (typeof row.content_json !== 'string') continue
        const directory =
          typeof row.session_id === 'string' ? directories.get(row.session_id) : undefined
        yield {
          project: directory ? basename(directory) : fallback,
          text: row.content_json,
        }
      }
    }
  } finally {
    db.close()
  }
}

/**
 * Goose's folders, by the rules it finds them with: the XDG folders on Linux
 * and macOS, honouring `XDG_DATA_HOME`, `XDG_STATE_HOME` and `XDG_CONFIG_HOME`;
 * `%APPDATA%\Block\goose` on Windows; and `GOOSE_PATH_ROOT`, which replaces
 * them all with its `data`, `state` and `config`. A folder that is not there is
 * simply not found, and the defaults are kept beside a moved one, since they
 * still hold every session from before the move.
 */
export function gooseDirs(home: string, env: NodeJS.ProcessEnv): GooseDirs[] {
  const xdg = (name: string, fallback: string[]): string => {
    const value = env[name]?.trim()
    return join(value && isAbsolute(value) ? value : join(home, ...fallback), 'goose')
  }
  const found: GooseDirs[] = [
    {
      data: join(home, '.local', 'share', 'goose'),
      state: join(home, '.local', 'state', 'goose'),
      config: join(home, '.config', 'goose'),
    },
    {
      data: xdg('XDG_DATA_HOME', ['.local', 'share']),
      state: xdg('XDG_STATE_HOME', ['.local', 'state']),
      config: xdg('XDG_CONFIG_HOME', ['.config']),
    },
  ]

  const appData = join(env.APPDATA?.trim() || join(home, 'AppData', 'Roaming'), 'Block', 'goose')
  found.push({
    data: join(appData, 'data'),
    state: join(appData, 'data'),
    config: join(appData, 'config'),
  })

  const root = env.GOOSE_PATH_ROOT?.trim()
  if (root && isAbsolute(root)) {
    found.push({
      data: join(root, 'data'),
      state: join(root, 'state'),
      config: join(root, 'config'),
    })
  }

  const seen = new Set<string>()
  return found.filter((dirs) => {
    const key = [dirs.data, dirs.state, dirs.config].join('\0')
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
