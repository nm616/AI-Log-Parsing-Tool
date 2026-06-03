/**
 * Year resolution for year-less syslog/journal timestamps.
 *
 * systemd journal export lines carry only `MMM DD HH:MM:SS` with no year. We
 * derive a base year from the bundle zip name and/or the `-- Journal begins --`
 * banner, then track rollover: when the month number decreases from one record
 * to the next within a file, we have crossed a year boundary and increment.
 */

const MONTHS: Record<string, number> = {
  Jan: 0,
  Feb: 1,
  Mar: 2,
  Apr: 3,
  May: 4,
  Jun: 5,
  Jul: 6,
  Aug: 7,
  Sep: 8,
  Oct: 9,
  Nov: 10,
  Dec: 11
}

/** Map a three-letter month abbreviation to its zero-based month index, or null. */
export function monthIndex(abbr: string): number | null {
  const m = MONTHS[abbr]
  return m === undefined ? null : m
}

/**
 * Extract a 4-digit year from a bundle source name such as
 * "SJMCA668-CASJMMVHX001-NAC-20260601-205514". We look for an 8-digit
 * YYYYMMDD run whose leading four digits form a plausible year.
 */
export function yearFromSourceName(sourceName: string): number | null {
  const matches = sourceName.matchAll(/(\d{8})/g)
  for (const m of matches) {
    const digits = m[1]
    const year = Number(digits.slice(0, 4))
    const month = Number(digits.slice(4, 6))
    const day = Number(digits.slice(6, 8))
    if (year >= 1990 && year <= 2100 && month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return year
    }
  }
  return null
}

/**
 * Extract a year from a journal banner line, preferring the "ends at" date,
 * e.g. "-- Journal begins at Tue 2021-03-23 ..., ends at Mon 2026-06-01 ... --".
 */
export function yearFromBanner(banner: string): number | null {
  const dates = [...banner.matchAll(/(\d{4})-(\d{2})-(\d{2})/g)]
  if (dates.length === 0) return null
  // The last date in the banner is the "ends at" date, which is the most
  // recent and therefore the best base year for the records that follow.
  const last = dates[dates.length - 1]
  const year = Number(last[1])
  return year >= 1990 && year <= 2100 ? year : null
}

/**
 * Pick a base year given the bundle name and an optional banner. The banner's
 * "ends at" year is preferred (it matches the end of the captured window);
 * otherwise we fall back to the source-name date, and finally the current year.
 */
export function resolveBaseYear(sourceName: string, banner?: string | null): number {
  if (banner) {
    const fromBanner = yearFromBanner(banner)
    if (fromBanner !== null) return fromBanner
  }
  const fromName = yearFromSourceName(sourceName)
  if (fromName !== null) return fromName
  return new Date().getUTCFullYear()
}

/**
 * Stateful tracker that assigns a year to each successive month index and
 * detects rollover (a month that is strictly less than the previous month).
 */
export class YearTracker {
  private year: number
  private prevMonth: number | null = null

  constructor(baseYear: number) {
    this.year = baseYear
  }

  /** Return the year to use for a record in the given (zero-based) month. */
  yearFor(month: number): number {
    if (this.prevMonth !== null && month < this.prevMonth) {
      this.year += 1
    }
    this.prevMonth = month
    return this.year
  }
}
