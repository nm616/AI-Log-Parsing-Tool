/**
 * Timezone conversion for the log viewer. Journal timestamps in the files are
 * UTC and occupy a fixed 15-char `MMM DD HH:MM:SS` prefix. We reformat that
 * prefix into the user-selected zone at render time, leaving the rest of the
 * line untouched.
 */

export interface TimezoneOption {
  /** IANA zone, or the sentinels 'UTC' / 'local'. */
  value: string
  label: string
}

export const TIMEZONES: TimezoneOption[] = [
  { value: 'UTC', label: 'UTC' },
  { value: 'local', label: 'Local' },
  { value: 'America/New_York', label: 'Eastern' },
  { value: 'America/Chicago', label: 'Central' },
  { value: 'America/Denver', label: 'Mountain' },
  { value: 'America/Phoenix', label: 'Arizona' },
  { value: 'America/Los_Angeles', label: 'Pacific' }
]

const formatterCache = new Map<string, Intl.DateTimeFormat>()

function getFormatter(tz: string): Intl.DateTimeFormat {
  let fmt = formatterCache.get(tz)
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz === 'local' ? undefined : tz,
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    })
    formatterCache.set(tz, fmt)
  }
  return fmt
}

/** Format an epoch-ms timestamp as a 15-char `MMM DD HH:MM:SS` string in `tz`. */
export function formatSyslogTs(epochMs: number, tz: string): string {
  const parts = getFormatter(tz).formatToParts(new Date(epochMs))
  const get = (type: string): string => parts.find((p) => p.type === type)?.value ?? ''
  // Intl can emit hour "24" at midnight for hour12:false; normalize to "00".
  let hour = get('hour')
  if (hour === '24') hour = '00'
  return `${get('month')} ${get('day')} ${hour}:${get('minute')}:${get('second')}`
}

/** Format an epoch-ms instant in `tz` with the given options (for chart axes/tooltips). */
export function formatInstant(
  ms: number,
  tz: string,
  opts: Intl.DateTimeFormatOptions
): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: tz === 'local' ? undefined : tz,
    ...opts
  }).format(new Date(ms))
}

const SEC_MS = 1000
const MIN_MS = 60 * SEC_MS
const HOUR_MS = 60 * MIN_MS
const DAY_MS = 24 * HOUR_MS

/** Short axis-tick label whose precision matches the bucket width. */
export function formatAxisTick(ms: number, tz: string, bucketMs: number): string {
  if (bucketMs >= DAY_MS) return formatInstant(ms, tz, { month: 'short', day: '2-digit' })
  if (bucketMs >= HOUR_MS)
    return formatInstant(ms, tz, {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    })
  if (bucketMs >= MIN_MS)
    return formatInstant(ms, tz, { hour: '2-digit', minute: '2-digit', hour12: false })
  const hms = formatInstant(ms, tz, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
  if (bucketMs >= SEC_MS) return hms
  return `${hms}.${String(ms % 1000).padStart(3, '0')}`
}

/** Full label for tooltips: date + time (seconds, optional ms) in `tz`. */
export function formatFullInstant(ms: number, tz: string, withMs = false): string {
  const base = formatInstant(ms, tz, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  })
  return withMs ? `${base}.${String(ms % 1000).padStart(3, '0')}` : base
}

/**
 * Convert the leading UTC timestamp of a journal line into `tz`. Only touches
 * lines that have a resolved timestamp (journal headers); everything else —
 * kernel uptime lines, continuations, edited lines — is returned unchanged.
 */
export function convertLineTz(
  text: string,
  timestamp: number | null,
  tz: string
): string {
  if (tz === 'UTC' || timestamp === null || text.length < 15) return text
  return formatSyslogTs(timestamp, tz) + text.slice(15)
}
