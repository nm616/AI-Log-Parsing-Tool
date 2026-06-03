import type { CountSeries, TimeSeriesData } from '@shared/types'

/**
 * Time-series bucketing for graphing. The per-file cache holds every timed
 * line's timestamp grouped by category; `buildTimeSeries` buckets a chosen
 * subset at a chosen (or auto) interval. Kept pure + in-memory so changing
 * granularity or category selection never re-scans the file.
 */

export interface TimedCache {
  /** category -> timestamps (epoch ms) of lines in that category. */
  byCategory: Map<string, number[]>
  /** Lines with no usable wall-clock timestamp (kernel uptime, continuations). */
  untimed: number
  min: number
  max: number
  total: number
}

const SECOND = 1000
const MINUTE = 60 * SECOND
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Candidate bucket widths, smallest to largest. */
const NICE_BUCKETS = [
  SECOND,
  5 * SECOND,
  10 * SECOND,
  30 * SECOND,
  MINUTE,
  5 * MINUTE,
  10 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  2 * HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  7 * DAY
]

const TARGET_BUCKETS = 150
/** Above this many buckets in the span, switch from dense (every bucket) to
 *  sparse (only non-empty buckets + zero flanks) so fine widths stay honored. */
const DENSE_MAX = 2000
/** If even the sparse set is this large, coarsen to keep rendering feasible. */
const SPARSE_CAP = 20_000

/** Pick a "nice" bucket width so a span yields roughly TARGET_BUCKETS buckets. */
export function pickBucketMs(spanMs: number): number {
  if (spanMs <= 0) return SECOND
  for (const b of NICE_BUCKETS) {
    if (spanMs / b <= TARGET_BUCKETS) return b
  }
  return NICE_BUCKETS[NICE_BUCKETS.length - 1]
}

export interface BuildOptions {
  bucketMs?: number
  /** Zoom window (epoch ms); restricts events + auto-bucket to this range. */
  fromMs?: number
  toMs?: number
  /** Label for the single combined series when no categories are requested. */
  combinedLabel?: string
}

/**
 * Build a time series. `categories` empty → one combined series summing
 * everything; otherwise one series per requested category that exists.
 *
 * Bucketing is **dense** when the span/width yields few buckets (every bucket,
 * including zeros, for a continuous baseline), and **sparse** when it would
 * yield too many — emitting only non-empty buckets plus a zero "flank" on each
 * side so line/area still spike to zero between events. This keeps a fine width
 * (e.g. 1s, 1ms) honored across a large span instead of silently coarsening.
 */
export function buildTimeSeries(
  cache: TimedCache,
  categories: string[],
  opts: BuildOptions = {}
): TimeSeriesData {
  const combinedLabel = opts.combinedLabel ?? 'All events'
  const lo = opts.fromMs ?? cache.min
  const hi = opts.toMs ?? cache.max

  if (cache.total === 0 || hi < lo) {
    return {
      bucketMs: opts.bucketMs ?? SECOND,
      bucketStarts: [],
      series: [],
      totalTimed: 0,
      untimed: cache.untimed,
      minMs: null,
      maxMs: null
    }
  }

  const span = hi - lo

  // Series definitions as (label, timestamps).
  const defs: { key: string; ts: number[] }[] =
    categories.length === 0
      ? [{ key: combinedLabel, ts: ([] as number[]).concat(...cache.byCategory.values()) }]
      : categories
          .filter((c) => cache.byCategory.has(c))
          .map((c) => ({ key: c, ts: cache.byCategory.get(c)! }))

  const compute = (width: number): TimeSeriesData => {
    const base = Math.floor(lo / width) * width
    const denseCount = Math.floor((hi - base) / width) + 1

    // Per-series sparse counts keyed by bucket index, plus the global set of
    // non-empty indices.
    const maps = defs.map(() => new Map<number, number>())
    const nonEmpty = new Set<number>()
    defs.forEach((d, si) => {
      const m = maps[si]
      for (const t of d.ts) {
        if (t < lo || t > hi) continue
        const idx = Math.floor((t - base) / width)
        if (idx < 0 || idx >= denseCount) continue
        m.set(idx, (m.get(idx) ?? 0) + 1)
        nonEmpty.add(idx)
      }
    })

    let indices: number[]
    if (denseCount <= DENSE_MAX) {
      indices = Array.from({ length: denseCount }, (_, i) => i)
    } else {
      const set = new Set<number>()
      for (const i of nonEmpty) {
        if (i > 0) set.add(i - 1)
        set.add(i)
        if (i + 1 < denseCount) set.add(i + 1)
      }
      indices = [...set].sort((a, b) => a - b)
    }

    const bucketStarts = indices.map((i) => base + i * width)
    let totalTimed = 0
    const series: CountSeries[] = defs.map((d, si) => {
      const counts = indices.map((i) => maps[si].get(i) ?? 0)
      for (const c of counts) totalTimed += c
      return { key: d.key, counts }
    })

    return {
      bucketMs: width,
      bucketStarts,
      series,
      totalTimed,
      untimed: cache.untimed,
      minMs: lo,
      maxMs: hi
    }
  }

  const width = opts.bucketMs && opts.bucketMs > 0 ? opts.bucketMs : pickBucketMs(span)
  let result = compute(width)
  // Extremely dense event data: even the sparse set is huge → coarsen.
  if (result.bucketStarts.length > SPARSE_CAP) result = compute(pickBucketMs(span))
  return result
}
