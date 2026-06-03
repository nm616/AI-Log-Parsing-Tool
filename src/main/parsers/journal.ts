import type { LogLevel, ParsedFields } from '@shared/types'
import { monthIndex, YearTracker } from './year'
import { normalizeLevel } from './level'

/**
 * Header of a systemd journal export line:
 *   `MMM DD HH:MM:SS <host> <process>[<pid>]: <message>`
 * The pid component is optional (some units log as `process:` with no `[pid]`).
 */
const HEADER_RE =
  /^([A-Z][a-z]{2}) {1,2}(\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\S+) ([^\s[]+)(?:\[(\d+)\])?: (.*)$/

/** Quick test of whether a physical line begins a new journal record. */
export function isJournalHeader(line: string): boolean {
  return HEADER_RE.test(line)
}

interface MessageParse {
  level: LogLevel
  logger: string | null
  message: string
}

/**
 * Sub-parse the free-form message body for a level and logger/component. The
 * message portion is inconsistent across the app's various logging stacks, so
 * we try each recognized shape in turn and fall back to UNKNOWN.
 */
export function parseMessage(body: string): MessageParse {
  // App style: `LEVEL/Logger:method message` or `LEVEL/Logger: message`.
  // e.g. "INFO/EpeeService:main EpeeService Starting!", "DEBUG/IOManager: setIrLight: ..."
  // Logger may include '-' (e.g. session-suffixed loggers like
  // "RtspSession-<sessionId>") and '_' (e.g. "RtpOutput_<id>").
  const appStyle = body.match(/^([A-Za-z]+)\/([A-Za-z0-9_$.-]+)(?::[A-Za-z0-9_$<>]+)?:?\s+(.*)$/)
  if (appStyle) {
    const level = normalizeLevel(appStyle[1])
    if (level) {
      return { level, logger: appStyle[2], message: appStyle[3] }
    }
  }

  // Python daemon style: `[LEVEL] component: message`.
  // e.g. "[INFO] utilitydaemon: new_worker: New thread created!"
  const pyStyle = body.match(/^\[([A-Za-z]+)\]\s+([A-Za-z0-9_.-]+):\s+(.*)$/)
  if (pyStyle) {
    const level = normalizeLevel(pyStyle[1])
    if (level) {
      return { level, logger: pyStyle[2], message: pyStyle[3] }
    }
  }

  // C++/native bracketed style:
  // "[2026-06-01 20:51:26.720 - 2407 - info - GstreamerService.cc:48] message"
  const cppBracket = body.match(
    /^\[[\d-]+ [\d:.]+ - \d+ - ([A-Za-z]+) - ([A-Za-z0-9_.]+):\d+\]\s*(.*)$/
  )
  if (cppBracket) {
    const level = normalizeLevel(cppBracket[1])
    return {
      level: level ?? 'UNKNOWN',
      logger: cppBracket[2],
      message: cppBracket[3]
    }
  }

  // C++/native colon style: "PulseJni_Cpp:174: Info: message".
  const cppColon = body.match(/^([A-Za-z0-9_]+):\d+:\s*([A-Za-z]+):\s*(.*)$/)
  if (cppColon) {
    const level = normalizeLevel(cppColon[2])
    if (level) {
      return { level, logger: cppColon[1], message: cppColon[3] }
    }
  }

  // Bare framework level prefix: "WARNING: ...", "SEVERE: ...".
  const bareLevel = body.match(/^([A-Za-z]+):\s+(.*)$/)
  if (bareLevel) {
    const level = normalizeLevel(bareLevel[1])
    if (level) {
      return { level, logger: null, message: bareLevel[2] }
    }
  }

  return { level: 'UNKNOWN', logger: null, message: body }
}

/**
 * Stateful parser for one journal file. Tracks year rollover across records
 * and treats any non-header physical line as a continuation of the previous
 * record (stack-trace frame, wrapped JSON, etc.).
 */
export class JournalLineParser {
  private readonly years: YearTracker

  constructor(baseYear: number) {
    this.years = new YearTracker(baseYear)
  }

  parse(line: string): ParsedFields {
    // The leading banner is informational; treat it as a non-record line.
    if (line.startsWith('-- Journal begins')) {
      return {
        timestamp: null,
        rawTime: null,
        host: null,
        process: null,
        pid: null,
        level: 'UNKNOWN',
        logger: null,
        message: line,
        isContinuation: false
      }
    }

    const m = line.match(HEADER_RE)
    if (!m) {
      // Continuation of the previous logical record.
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

    const [, monAbbr, dayStr, hh, mm, ss, host, process, pidStr, body] = m
    const month = monthIndex(monAbbr)
    const day = Number(dayStr)

    let timestamp: number | null = null
    let rawTime: string | null = null
    if (month !== null) {
      const year = this.years.yearFor(month)
      // Syslog header is second-resolution.
      timestamp = Date.UTC(year, month, day, Number(hh), Number(mm), Number(ss))
      rawTime = `${monAbbr} ${dayStr.padStart(2, ' ')} ${hh}:${mm}:${ss}`

      // Some lines embed a higher-resolution ISO timestamp (C++/GStreamer
      // pipeline), e.g. "[2026-06-01 20:51:26.720 - 2407 - info - ...]". Prefer
      // it so events have millisecond precision where the log provides it.
      const iso = body.match(/^\[(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})\.(\d{1,6})/)
      if (iso) {
        const frac = Number((iso[7] + '000').slice(0, 3))
        timestamp = Date.UTC(
          Number(iso[1]),
          Number(iso[2]) - 1,
          Number(iso[3]),
          Number(iso[4]),
          Number(iso[5]),
          Number(iso[6]),
          frac
        )
      }
    }

    const { level, logger, message } = parseMessage(body)

    return {
      timestamp,
      rawTime,
      host,
      process,
      pid: pidStr ? Number(pidStr) : null,
      level,
      logger,
      message,
      isContinuation: false
    }
  }
}
