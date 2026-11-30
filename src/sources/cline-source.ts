import { readdir } from 'node:fs/promises'
import { extname, join } from 'node:path'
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
 *
 * Global rules are put in every session's system prompt: each Markdown or
 * text file at the top of a rules folder, and `~/.agents/AGENTS.md`.
 */
export class ClineSource implements Source {
  readonly name = SourceName.cline
  readonly #sessions: readonly string[]
  readonly #tasks: readonly string[]
  readonly #rules: readonly string[]

  /** `data` is `~/.cline/data`, or the folder `CLINE_DIR` or `CLINE_DATA_DIR`
   *  moved it to. `sessions` adds a folder `CLINE_SESSION_DATA_DIR` named.
   *  `extensions` are the VS Code extension folders holding older tasks.
   *  `rules` are global rule files and folders, from `clineRulePaths`. */
  constructor(
    home: string,
    data: string = join(home, '.cline', 'data'),
    sessions?: string,
    extensions: readonly string[] = [],
    rules: readonly string[] = [],
  ) {
    this.#rules = rules
    this.#tasks = [data, ...extensions].map((dir) => join(dir, 'tasks'))
    const dirs = [join(data, 'sessions')]
    if (sessions !== undefined && !dirs.includes(sessions)) dirs.push(sessions)
    this.#sessions = dirs
  }

  async *discover(): AsyncIterable<ScanFile> {
    for (const path of this.#rules) {
      const file = await resolveFile(path)
      const names = file === null ? await listRuleFiles(path) : []
      for (const rule of file === null ? names.map((name) => join(path, name)) : [path]) {
        const real = await resolveFile(rule)
        if (real !== null) {
          yield { source: this.name, kind: FileKind.memory, path: real, project: this.name }
        }
      }
    }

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

/** The extensions Cline reads a rule from. */
const ruleExtensions = new Set(['.md', '.markdown', '.txt'])

/** The rule files at the top of a folder, links included: Cline follows them. */
async function listRuleFiles(dir: string): Promise<readonly string[]> {
  try {
    const entries = await readdir(dir)
    return entries.filter((name) => ruleExtensions.has(extname(name).toLowerCase()))
  } catch {
    return []
  }
}

/**
 * Where Cline looks for global rules: `rules` in its folder (`~/.cline`, or
 * `CLINE_DIR`), `Cline/Rules` in Documents (OneDrive's Documents on Windows
 * when it is redirected) or in the home folder, where the VS Code Rules tab
 * puts it when Linux names no Documents folder, and `~/.agents/AGENTS.md`.
 */
export function clineRulePaths(
  home: string,
  clineDir?: string,
  oneDrive: readonly (string | undefined)[] = [],
): string[] {
  const paths = [
    join(home, '.agents', 'AGENTS.md'),
    join(home, '.cline', 'rules'),
    ...(clineDir ? [join(clineDir, 'rules')] : []),
    join(home, 'Cline', 'Rules'),
    join(home, 'Documents', 'Cline', 'Rules'),
    ...oneDrive.flatMap((dir) => (dir ? [join(dir, 'Documents', 'Cline', 'Rules')] : [])),
  ]
  return [...new Set(paths)]
}
