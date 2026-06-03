import type { LogLevel, ParsedFields } from '@shared/types'

/** Kernel ring-buffer line prefix: `[   12.345678] message` (monotonic uptime). */
const KERNEL_RE = /^\[\s*(\d+\.\d+)\]\s?(.*)$/

/** Quick test of whether a physical line begins a new kernel record. */
export function isKernelHeader(line: string): boolean {
  return KERNEL_RE.test(line)
}

/** Infer a level from kernel message text, which carries no explicit level. */
function inferKernelLevel(message: string): LogLevel {
  const lower = message.toLowerCase()
  if (/\b(panic|fatal|oops|bug:)\b/.test(lower)) return 'FATAL'
  if (/\b(error|err|fail(?:ed|ure)?|cannot|unable)\b/.test(lower)) return 'ERROR'
  if (/\b(warn|warning|deprecated)\b/.test(lower)) return 'WARN'
  return 'UNKNOWN'
}

/**
 * Stateful parser for kernel.log. The bracketed value is seconds since boot
 * (monotonic, not wall-clock), so `timestamp` is always null and the numeric
 * uptime is preserved in `rawTime`. Non-prefixed lines are continuations.
 */
export class KernelLineParser {
  parse(line: string): ParsedFields {
    const m = line.match(KERNEL_RE)
    if (!m) {
      return {
        timestamp: null,
        rawTime: null,
        host: null,
        process: null,
        pid: null,
        level: 'UNKNOWN',
        logger: null,
        message: line,
        isContinuation: true
      }
    }

    const [, uptime, message] = m
    return {
      timestamp: null,
      rawTime: uptime,
      host: null,
      process: 'kernel',
      pid: null,
      level: inferKernelLevel(message),
      logger: null,
      message,
      isContinuation: false
    }
  }
}
