import { basename, join, resolve } from 'node:path'
import { firstCwd } from '#sources/claude-code-source'
import {
  FileExtension,
  listDirectories,
  listFiles,
  listJsonl,
  resolveFile,
  walkDirectories,
} from '#sources/listing'
import { FileKind, type ScanFile, type Source } from '#sources/source'
import { stateDirs } from '#sources/state-dirs'
import { SourceName } from '#transcript/entry'

/**
 * Qwen Code, a Gemini CLI fork, keeps one folder per project under
 * `~/.qwen/projects/`, named by the path-mangled working directory. Each holds
 * `chats/<session>.jsonl` and `subagents/<session>/agent-<id>.jsonl`, whose
 * entries carry the session's `cwd`, and `memory/`, the notes it saves for the
 * project and loads into later sessions. `memories/` holds the notes kept
 * across projects, and `QWEN.md` the global instructions sent with every
 * session.
 */
export class QwenCodeSource implements Source {
  readonly name = SourceName['qwen-code']
  readonly #dir: string

  /** `dir` is `~/.qwen`, or where `QWEN_HOME` or `QWEN_RUNTIME_DIR` moved it. */
  constructor(home: string, dir: string = join(home, '.qwen')) {
    this.#dir = dir
  }

  async *discover(): AsyncIterable<ScanFile> {
    const instructions = await resolveFile(join(this.#dir, 'QWEN.md'))
    if (instructions !== null) {
      yield { source: this.name, kind: FileKind.memory, path: instructions, project: this.name }
    }

    for (const dir of await walkDirectories(join(this.#dir, 'memories'))) {
      for (const file of await listFiles(dir, FileExtension.markdown)) {
        yield {
          source: this.name,
          kind: FileKind.memory,
          path: join(dir, file),
          project: this.name,
        }
      }
    }

    const root = join(this.#dir, 'projects')
    for (const slug of await listDirectories(root)) {
      let project = slug
      for (const folder of ['chats', 'subagents']) {
        for (const dir of await walkDirectories(join(root, slug, folder))) {
          for (const file of await listJsonl(dir)) {
            const path = join(dir, file)
            const cwd = await firstCwd(path)
            if (cwd !== null) project = basename(cwd)
            yield {
              source: this.name,
              kind: FileKind.transcript,
              path,
              project: cwd === null ? slug : basename(cwd),
            }
          }
        }
      }

      for (const dir of await walkDirectories(join(root, slug, 'memory'))) {
        for (const file of await listFiles(dir, FileExtension.markdown)) {
          yield { source: this.name, kind: FileKind.memory, path: join(dir, file), project }
        }
      }
    }
  }
}

/**
 * `QWEN_HOME` moves the whole folder; `QWEN_RUNTIME_DIR` moves only the
 * sessions and memory, keeping `QWEN.md` where `QWEN_HOME` put it. The default
 * folder is always read, since sessions written before a move stay there.
 */
export function qwenDirs(home: string, env: NodeJS.ProcessEnv): string[] {
  const dirs = stateDirs(home, '.qwen', expandHome(home, env.QWEN_HOME?.trim()))
  const runtime = expandHome(home, env.QWEN_RUNTIME_DIR?.trim())
  if (runtime) {
    const dir = resolve(runtime)
    if (!dirs.includes(dir)) dirs.push(dir)
  }
  return dirs
}

/** Qwen Code expands a leading `~` in both variables itself. */
function expandHome(home: string, dir: string | undefined): string | undefined {
  if (!dir) return undefined
  if (dir === '~') return home
  if (dir.startsWith('~/') || dir.startsWith('~\\')) return join(home, dir.slice(2))
  return dir
}
