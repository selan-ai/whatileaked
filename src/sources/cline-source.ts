import { join } from 'node:path'
import {
  FileExtension,
  listDirectories,
  listFiles,
  resolveFile,
  walkDirectories,
} from '#sources/listing'
import { FileKind, type ScanFile, type Source } from '#sources/source'
import { SourceName } from '#transcript/entry'

/**
 * Cline — its CLI, its JetBrains plugin and, from v4, its VS Code extension —
 * keeps each session under `~/.cline/data/sessions/<id>/` as
 * `<id>.messages.json`, the messages sent to the model, with each subagent's
 * beside it as `<agent>.messages.json`. The `<id>.json` manifest next to
 * them holds no conversation and is left alone.
 *
 * Tasks from before v4 stay in `~/.cline/data/tasks/<id>/` as
 * `api_conversation_history.json`, the same record in the older shape. The
 * VS Code extension kept them in the editor's own folder,
 * `<editor>/User/globalStorage/saoudrizwan.claude-dev/tasks/<id>/`, and v4
 * still reads them from there without moving them.
 */
export class ClineSource implements Source {
  readonly name = SourceName.cline
  readonly #sessions: readonly string[]
  readonly #tasks: readonly string[]

  /** `data` is `~/.cline/data`, or the folder `CLINE_DIR` or `CLINE_DATA_DIR`
   *  moved it to. `sessions` adds a folder `CLINE_SESSION_DATA_DIR` named.
   *  `extensions` are the VS Code extension folders holding older tasks. */
  constructor(
    home: string,
    data: string = join(home, '.cline', 'data'),
    sessions?: string,
    extensions: readonly string[] = [],
  ) {
    this.#tasks = [data, ...extensions].map((dir) => join(dir, 'tasks'))
    const dirs = [join(data, 'sessions')]
    if (sessions !== undefined && !dirs.includes(sessions)) dirs.push(sessions)
    this.#sessions = dirs
  }

  async *discover(): AsyncIterable<ScanFile> {
    for (const root of this.#sessions) {
      for (const dir of await walkDirectories(root)) {
        for (const file of await listFiles(dir, FileExtension.json)) {
          if (file.endsWith(messages)) yield this.#transcript(join(dir, file))
        }
      }
    }

    for (const tasks of this.#tasks) {
      for (const id of await listDirectories(tasks)) {
        const history = await resolveFile(join(tasks, id, 'api_conversation_history.json'))
        if (history !== null) yield this.#transcript(history)
      }
    }
  }

  #transcript(path: string): ScanFile {
    return { source: this.name, kind: FileKind.transcript, path, project: this.name }
  }
}

const messages = `.messages${FileExtension.json}`

/** Editors the Cline extension installs into, by their user-data folder name. */
const editors = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf']

/**
 * The Cline extension's folder in each editor, on every platform: the one
 * that is not there is simply not found. `appData` is Windows' `APPDATA` and
 * `xdgConfig` Linux's `XDG_CONFIG_HOME`, which VS Code honours.
 */
export function clineExtensionDirs(home: string, appData?: string, xdgConfig?: string): string[] {
  const roots = [
    xdgConfig || join(home, '.config'),
    join(home, 'Library', 'Application Support'),
    appData || join(home, 'AppData', 'Roaming'),
  ]
  return roots.flatMap((root) =>
    editors.map((editor) => join(root, editor, 'User', 'globalStorage', 'saoudrizwan.claude-dev')),
  )
}
