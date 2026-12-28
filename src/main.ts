import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { Command, parseCommand } from '#commands'
import { UnknownCommandError } from '#errors'
import { home } from '#report/home'
import { plural, shorten } from '#report/paths'
import { Progress } from '#report/progress'
import { bold, cyan, dim, green, red, yellow } from '#report/style'
import { TerminalReporter, WHERE_IT_LOOKS } from '#report/terminal-reporter'
import { KeywordIndex } from '#scan/keyword-index'
import { compileRules } from '#scan/rule'
import { Scanner } from '#scan/scanner'
import { SECRET_RULE_SOURCES } from '#scan/secret-rules'
import { ScanRun } from '#scan-run'
import { ClaudeCodeSource } from '#sources/claude-code-source'
import { ClineSource, clineExtensionDirs, clineRulePaths } from '#sources/cline-source'
import { CodexSource } from '#sources/codex-source'
import { CursorSource } from '#sources/cursor-source'
import { GeminiCliSource } from '#sources/gemini-cli-source'
import { GooseSource, gooseDirs } from '#sources/goose-source'
import { KiloCodeSource, OpencodeSource } from '#sources/opencode-source'
import { QwenCodeSource, qwenDirs } from '#sources/qwen-code-source'
import type { Source } from '#sources/source'
import { stateDirs } from '#sources/state-dirs'
import { TerminalPrompt } from '#wipe/confirm'
import { WipeRun } from '#wipe/wipe-run'

/**
 * The composition root. Every collaborator is built here and passed in by
 * constructor; nothing below constructs its own dependencies.
 *
 * Adding a source is one class and one entry in this array.
 */
export async function main(argv: readonly string[]): Promise<number> {
  const command = parseCommand(argv)
  if (command === null) throw new UnknownCommandError(argv[0] ?? '')

  const write = (line: string): void => {
    process.stdout.write(`${line}\n`)
  }

  if (command === Command.home) {
    for (const line of home()) write(line)
    return 0
  }

  const sources: readonly Source[] = [
    ...stateDirs(homedir(), '.claude', process.env.CLAUDE_CONFIG_DIR).map(
      (dir) => new ClaudeCodeSource(homedir(), dir),
    ),
    ...stateDirs(homedir(), '.codex', process.env.CODEX_HOME).map(
      (dir) => new CodexSource(homedir(), dir),
    ),
    new CursorSource(homedir()),
    // GEMINI_CLI_HOME stands in for the home directory, not for `.gemini`.
    ...stateDirs(
      homedir(),
      '.gemini',
      process.env.GEMINI_CLI_HOME ? join(process.env.GEMINI_CLI_HOME, '.gemini') : undefined,
    ).map((dir) => new GeminiCliSource(homedir(), dir)),
    ...opencodeSources(homedir(), 'opencode', process.env.OPENCODE_DB, OpencodeSource),
    ...opencodeSources(homedir(), 'kilo', process.env.KILO_DB, KiloCodeSource),
    ...clineSources(homedir()),
    ...gooseDirs(homedir(), process.env).map((dirs) => new GooseSource(dirs)),
    ...qwenDirs(homedir(), process.env).map((dir) => new QwenCodeSource(homedir(), dir)),
  ]
  const scanner = new Scanner(new KeywordIndex(compileRules(SECRET_RULE_SOURCES)))

  return command === Command.wipe
    ? await wipe(sources, scanner, write)
    : await scan(sources, scanner, write)
}

/**
 * opencode's data folder, and its fork Kilo Code's, moves with `XDG_DATA_HOME`.
 * `OPENCODE_DB` (`KILO_DB`) names the database outright: a relative name
 * resolves under the data folder in use, the moved one when set, and `:memory:`
 * is never written to disk.
 */
function opencodeSources(
  home: string,
  app: string,
  named: string | undefined,
  Kind: new (home: string, dir: string, database?: string) => OpencodeSource,
): OpencodeSource[] {
  const xdg = process.env.XDG_DATA_HOME
  const dirs = stateDirs(home, join('.local', 'share', app), xdg ? join(xdg, app) : undefined)
  const active = dirs[dirs.length - 1] as string
  const database = named && named !== ':memory:' ? resolve(active, named) : undefined
  return dirs.map((dir) => new Kind(home, dir, dir === active ? database : undefined))
}

/**
 * Cline's data folder is `~/.cline/data`. `CLINE_DIR` replaces `~/.cline` and
 * `CLINE_DATA_DIR`, which wins, replaces the data folder itself;
 * `CLINE_SESSION_DATA_DIR` moves only the sessions, under the folder in use.
 * Tasks the VS Code extension kept in the editor's folder, and global rules,
 * are read once.
 */
function clineSources(home: string): ClineSource[] {
  const env = process.env
  const moved =
    env.CLINE_DATA_DIR?.trim() ||
    (env.CLINE_DIR?.trim() ? join(env.CLINE_DIR.trim(), 'data') : undefined)
  const dirs = stateDirs(home, join('.cline', 'data'), moved)
  const active = dirs[dirs.length - 1] as string
  const sessions = env.CLINE_SESSION_DATA_DIR?.trim()
    ? resolve(env.CLINE_SESSION_DATA_DIR.trim())
    : undefined
  const extensions = clineExtensionDirs(home, env.APPDATA?.trim(), env.XDG_CONFIG_HOME?.trim())
  const rules = clineRulePaths(
    home,
    env.CLINE_DIR?.trim() ? resolve(env.CLINE_DIR.trim()) : undefined,
    [env.OneDrive, env.OneDriveConsumer, env.OneDriveCommercial].map((dir) => dir?.trim()),
  )
  return dirs.map((dir, i) =>
    i === 0
      ? new ClineSource(home, dir, dir === active ? sessions : undefined, extensions, rules)
      : new ClineSource(home, dir, dir === active ? sessions : undefined),
  )
}

/** The planet needs 24-bit colour and a terminal; everywhere else gets text. */
function colorful(): boolean {
  return process.stdout.isTTY === true && process.env.NO_COLOR === undefined
}

async function scan(
  sources: readonly Source[],
  scanner: Scanner,
  write: (line: string) => void,
): Promise<number> {
  // `scan` is reachable directly, so this is the only place a reader who never
  // saw the home screen learns who wrote the thing they are running. `wipe`
  // already opens the same way.
  write(`  ${dim('Welcome to whatileaked — built by Selan')} ${cyan('(selan.ai)')}`)
  write(dim('  checking what you have already sent to a model provider'))
  write('')

  // Progress goes to stderr so the report on stdout stays pipeable, and the
  // class no-ops when that is not a terminal.
  const progress = new Progress((text: string) => process.stderr.write(text), colorful())

  return await new ScanRun(sources, scanner, new TerminalReporter(write), progress).run()
}

async function wipe(
  sources: readonly Source[],
  scanner: Scanner,
  write: (line: string) => void,
): Promise<number> {
  write(dim('  replacing credentials in your local transcripts with a placeholder'))
  write('')

  const outcome = await new WipeRun(sources, scanner, new TerminalPrompt(), write).run()

  for (const path of outcome.untouched) {
    write(yellow(`  Not rewritten: ${shorten(path)} is a database, and wipe only rewrites text.`))
    write(dim('  Delete those sessions in the agent itself, and rotate what they held.'))
    write('')
  }

  if (outcome.planned.length === 0) {
    if (outcome.untouched.length > 0) return 1
    if (outcome.filesRead === 0) {
      // Same overclaim scan avoids: a green verdict over zero files read.
      write(yellow('  Nothing was scanned, so this is not a clean result.'))
      write(dim(`  ${WHERE_IT_LOOKS}`))
      return 0
    }
    write(green('  No credentials found. Nothing to wipe.'))
    return 0
  }

  if (!outcome.confirmed) {
    write('')
    write(yellow('  Not confirmed. Nothing was changed.'))
    return 1
  }

  write('')
  write(
    green(
      `  Replaced ${plural(outcome.secretsRedacted, 'secret')} across ` +
        `${plural(outcome.filesRewritten, 'file')}.`,
    ),
  )
  write(bold(red('  Rotate every one of them — wiping your disk does not un-send them.')))
  return 0
}
