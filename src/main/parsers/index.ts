import type { FileKind, ParsedFields } from '@shared/types'
import { detectKind } from './detect'
import { JournalLineParser } from './journal'
import { KernelLineParser } from './kernel'
import { resolveBaseYear } from './year'
import { categorize } from './categorize'

export { detectKind, categorize }

/**
 * Opaque context shared across the line parsers for one bundle. Currently it
 * carries only the base year resolved for year-less journal timestamps, but it
 * is intentionally opaque so callers do not depend on its shape.
 */
export interface ParserContext {
  readonly baseYear: number
}

/**
 * Resolve a base year for year-less syslog timestamps from the bundle zip name
 * (e.g. "SJMCA668-CASJMMVHX001-NAC-20260601-205514" -> 2026) and/or the journal
 * banner line ("-- Journal begins at ... ends at Mon 2026-06-01 ... --").
 */
export function makeParserContext(opts: {
  sourceName: string
  banner?: string | null
}): ParserContext {
  return { baseYear: resolveBaseYear(opts.sourceName, opts.banner) }
}

export interface LineParser {
  /**
   * Parse one physical line. Stateful: tracks year rollover (month decrease)
   * and whether a line is a continuation of the previous logical record.
   */
  parse(line: string): ParsedFields
}

/** Fallback parser for json/text/other: each line is an opaque message. */
class TrivialLineParser implements LineParser {
  parse(line: string): ParsedFields {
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
}

/** Create a stateful per-file line parser. */
export function createLineParser(kind: FileKind, ctx: ParserContext): LineParser {
  switch (kind) {
    case 'journal':
      return new JournalLineParser(ctx.baseYear)
    case 'kernel':
      return new KernelLineParser()
    case 'json':
    case 'text':
    case 'other':
    default:
      return new TrivialLineParser()
  }
}
