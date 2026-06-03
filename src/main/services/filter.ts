import type { LogLevel, ParsedFields } from '@shared/types'
import { categorize } from '../parsers'

/**
 * The line-filter predicate shared by the log search and the graph, so the
 * graph always reflects exactly the lines visible under the current filters
 * (text/regex + level + process + category).
 */
export interface FilterCriteria {
  text: string
  regex: boolean
  caseInsensitive: boolean
  levels: LogLevel[]
  process: string
  categories: string[]
}

export interface LineMatcher {
  /** Whether a parsed-fields object is needed to evaluate the predicate. */
  needsParse: boolean
  /** True if any criterion is active (text/level/process/category). */
  active: boolean
  /** Evaluate a line. `fields` may be null only when `needsParse` is false. */
  test: (text: string, fields: ParsedFields | null) => boolean
}

/** Build a reusable matcher from filter criteria. Throws on an invalid regex. */
export function buildMatcher(c: FilterCriteria): LineMatcher {
  const hasText = c.text.length > 0
  const hasLevels = c.levels.length > 0
  const levelSet = new Set(c.levels)
  const wantProcess = c.process.trim().toLowerCase()
  const hasProcess = wantProcess.length > 0
  const hasCategories = c.categories.length > 0
  const categorySet = new Set(c.categories)
  const needsParse = hasLevels || hasProcess || hasCategories

  let textTest: (line: string) => boolean
  if (hasText && c.regex) {
    let re: RegExp
    try {
      re = new RegExp(c.text, c.caseInsensitive ? 'i' : '')
    } catch (e) {
      throw new Error(`Invalid regex: ${e instanceof Error ? e.message : String(e)}`)
    }
    textTest = (l) => re.test(l)
  } else if (hasText && c.caseInsensitive) {
    const needle = c.text.toLowerCase()
    textTest = (l) => l.toLowerCase().includes(needle)
  } else if (hasText) {
    textTest = (l) => l.includes(c.text)
  } else {
    textTest = () => true
  }

  return {
    needsParse,
    active: hasText || needsParse,
    test: (text, fields) => {
      if (hasText && !textTest(text)) return false
      if (needsParse && fields) {
        if (hasLevels && !levelSet.has(fields.level)) return false
        if (hasProcess && !(fields.process ?? '').toLowerCase().includes(wantProcess)) return false
        if (hasCategories && !categorySet.has(categorize(fields))) return false
      }
      return true
    }
  }
}
