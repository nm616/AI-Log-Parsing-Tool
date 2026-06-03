import { spawn } from 'child_process'
import { tmpdir } from 'os'
import type { AnalysisDelta, AnalysisDone, SubscriptionStatus } from '@shared/types'

/**
 * Subscription auth provider: routes AI calls through the user's locally
 * installed, logged-in `claude` CLI (Claude Code) instead of the Anthropic API.
 *
 * We do NOT implement OAuth — that's ToS-prohibited for third-party apps and was
 * blocked by Anthropic in April 2026. Instead we invoke Anthropic's own CLI,
 * which manages the user's subscription credentials. The user logs in themselves
 * via `claude /login`. We strip ANTHROPIC_API_KEY from the child env so the CLI
 * uses subscription (login) creds rather than a key.
 */

// Native executable on every platform; using the explicit name lets spawn find
// it on PATH without a shell (so the multi-line system prompt passes safely as
// an argv element — no shell quoting or injection).
const CLI_BIN = process.platform === 'win32' ? 'claude.exe' : 'claude'

/** Map our full model ids to CLI aliases the binary reliably accepts. */
function modelAlias(model: string): string {
  if (model.includes('opus')) return 'opus'
  if (model.includes('haiku')) return 'haiku'
  return 'sonnet'
}

/** Detect whether the `claude` CLI is present and runnable. */
export function detectClaudeCli(): Promise<SubscriptionStatus> {
  return new Promise((resolve) => {
    let out = ''
    let settled = false
    const done = (s: SubscriptionStatus): void => {
      if (!settled) {
        settled = true
        resolve(s)
      }
    }
    try {
      const child = spawn(CLI_BIN, ['--version'], { cwd: tmpdir() })
      child.stdout?.on('data', (d) => (out += d.toString()))
      child.on('error', () =>
        done({
          available: false,
          detail: '`claude` CLI not found. Install Claude Code and run `claude /login`.'
        })
      )
      child.on('close', (code) => {
        const text = out.trim()
        if (code === 0 && /\d+\.\d+/.test(text)) {
          done({ available: true, detail: text })
        } else {
          done({ available: false, detail: text || '`claude` CLI not found.' })
        }
      })
    } catch {
      done({ available: false, detail: '`claude` CLI not found.' })
    }
  })
}

export interface CliStreamArgs {
  id: string
  model: string
  systemText: string
  /** Full prompt (context + conversation transcript), sent via stdin. */
  prompt: string
  /** Working dir for the CLI (e.g. the bundle extract dir so Grep/Read can see logs). */
  cwd?: string
  /** Built-in tools to allow (e.g. ['Read','Grep','Glob','WebSearch']); empty = none. */
  allowedTools?: string[]
}

interface CliCallbacks {
  onDelta: (d: AnalysisDelta) => void
  onDone: (d: AnalysisDone) => void
}

/**
 * Stream a completion through the `claude` CLI. Tools are disabled (pure text
 * answer), MCP servers skipped, and the run happens in a neutral temp cwd so the
 * CLI can't touch the project. Output is stream-json; we forward text deltas and
 * finish on the terminal `result` line.
 */
export function streamViaCli(args: CliStreamArgs, cb: CliCallbacks): void {
  const childEnv = { ...process.env }
  // Force subscription/login creds rather than a stray API key in the env.
  delete childEnv.ANTHROPIC_API_KEY

  const cliArgs = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--strict-mcp-config', // ignore the user's MCP servers
    // Tools: empty string disables all (analysis); chat passes Read/Grep/Glob/WebSearch.
    '--allowedTools',
    (args.allowedTools ?? []).join(' '),
    '--system-prompt',
    args.systemText,
    '--model',
    modelAlias(args.model)
  ]

  let child
  try {
    child = spawn(CLI_BIN, cliArgs, { cwd: args.cwd ?? tmpdir(), env: childEnv })
  } catch (err) {
    cb.onDone({ id: args.id, error: err instanceof Error ? err.message : String(err) })
    return
  }

  let settled = false
  const finish = (d: AnalysisDone): void => {
    if (!settled) {
      settled = true
      cb.onDone(d)
    }
  }

  child.on('error', (err) => {
    finish({
      id: args.id,
      error:
        (err as NodeJS.ErrnoException).code === 'ENOENT'
          ? '`claude` CLI not found. Install Claude Code and run `claude /login`.'
          : err.message
    })
  })

  // Feed the prompt via stdin (avoids arg-length limits and keeps argv small).
  child.stdin?.on('error', () => undefined)
  child.stdin?.write(args.prompt)
  child.stdin?.end()

  let buf = ''
  let stderr = ''
  let sawResult = false

  child.stdout?.on('data', (chunk: Buffer) => {
    buf += chunk.toString('utf8')
    let nl: number
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim()
      buf = buf.slice(nl + 1)
      if (!line) continue
      let evt: Record<string, unknown>
      try {
        evt = JSON.parse(line)
      } catch {
        continue // non-JSON noise
      }
      if (evt.type === 'stream_event') {
        const event = evt.event as
          | { type?: string; delta?: { type?: string; text?: string } }
          | undefined
        if (event?.type === 'content_block_delta' && event.delta?.type === 'text_delta') {
          cb.onDelta({ id: args.id, text: event.delta.text ?? '' })
        }
      } else if (evt.type === 'result') {
        sawResult = true
        if (evt.is_error) {
          const msg =
            (typeof evt.result === 'string' && evt.result) ||
            (typeof evt.api_error_status === 'string' && evt.api_error_status) ||
            'Claude CLI returned an error.'
          finish({ id: args.id, error: msg })
        } else {
          finish({ id: args.id })
        }
      }
    }
  })

  child.stderr?.on('data', (d: Buffer) => (stderr += d.toString('utf8')))

  child.on('close', (code) => {
    if (sawResult) return
    const hint = 'Make sure you are logged in: run `claude /login` in a terminal.'
    const detail = stderr.trim()
    finish({
      id: args.id,
      error: detail ? `Claude CLI failed: ${detail}` : `Claude CLI exited (${code}). ${hint}`
    })
  })
}
