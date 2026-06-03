import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ResponsiveContainer,
  LineChart,
  Line,
  AreaChart,
  Area,
  BarChart,
  Bar,
  ScatterChart,
  Scatter,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceArea
} from 'recharts'
import type { TimeEvents, TimeSeriesData } from '@shared/types'
import { useStore } from '../store'
import { formatAxisTick, formatFullInstant } from '../tz'

type ChartType = 'line' | 'area' | 'bar' | 'events'

const COLORS = [
  '#4ec9b0', '#569cd6', '#dcdcaa', '#c586c0', '#ce9178', '#9cdcfe',
  '#d16969', '#b5cea8', '#646695', '#d7ba7d', '#4fc1ff', '#f48771'
]
const MAX_SERIES = 12

const GRANULARITIES: { label: string; ms?: number }[] = [
  { label: 'Auto' },
  { label: '1ms', ms: 1 },
  { label: '10ms', ms: 10 },
  { label: '100ms', ms: 100 },
  { label: '1s', ms: 1000 },
  { label: '10s', ms: 10_000 },
  { label: '1m', ms: 60_000 },
  { label: '5m', ms: 300_000 },
  { label: '1h', ms: 3_600_000 },
  { label: '1d', ms: 86_400_000 }
]

function shortCat(c: string): string {
  return c.length > 30 ? c.slice(0, 29) + '…' : c
}

export function GraphPanel(): JSX.Element {
  const bundle = useStore((s) => s.bundle)
  const activeFile = useStore((s) => s.activeFile)
  const timezone = useStore((s) => s.timezone)
  const appliedNonce = useStore((s) => s.search.appliedNonce)

  const [chartType, setChartType] = useState<ChartType>('events')
  const [bucketMs, setBucketMs] = useState<number | undefined>(undefined)
  const [windowFrom, setWindowFrom] = useState<number | undefined>(undefined)
  const [windowTo, setWindowTo] = useState<number | undefined>(undefined)
  const [data, setData] = useState<TimeSeriesData | null>(null)
  const [events, setEvents] = useState<TimeEvents | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [refLeft, setRefLeft] = useState<number | null>(null)
  const [refRight, setRefRight] = useState<number | null>(null)
  const dragging = useRef(false)
  const lastHover = useRef<number | null>(null)
  const fullBounds = useRef<[number, number] | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)

  const isEvents = chartType === 'events'

  useEffect(() => {
    setWindowFrom(undefined)
    setWindowTo(undefined)
  }, [bundle?.id, activeFile])

  useEffect(() => {
    if (!bundle || !activeFile) return
    const s = useStore.getState().search
    const req = {
      bundleId: bundle.id,
      relPath: activeFile,
      categories: s.categories,
      text: s.text,
      regex: s.regex,
      caseInsensitive: s.caseInsensitive,
      levels: s.levels,
      process: s.process,
      fromMs: windowFrom,
      toMs: windowTo,
      bucketMs
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    const p = isEvents ? window.api.getEvents(req) : window.api.getTimeSeries(req)
    p.then((d) => {
      if (cancelled) return
      if (isEvents) setEvents(d as TimeEvents)
      else setData(d as TimeSeriesData)
      // Remember the full (unzoomed) time bounds for wheel-zoom clamping.
      if (windowFrom === undefined && windowTo === undefined) {
        const { minMs, maxMs } = d as { minMs: number | null; maxMs: number | null }
        if (minMs != null && maxMs != null) fullBounds.current = [minMs, maxMs]
      }
    })
      .catch((e) => {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bundle?.id, activeFile, appliedNonce, bucketMs, windowFrom, windowTo, isEvents])

  // --- series (line/area/bar) data ---
  const seriesToRender = useMemo(() => data?.series.slice(0, MAX_SERIES) ?? [], [data])
  const rows = useMemo(() => {
    if (!data) return []
    return data.bucketStarts.map((t, i) => {
      const row: Record<string, number> = { t }
      seriesToRender.forEach((s, si) => (row[`s${si}`] = s.counts[i] ?? 0))
      return row
    })
  }, [data, seriesToRender])

  // --- scatter (events) data: one point set per category row ---
  const scatterByCat = useMemo(() => {
    if (!events) return []
    const idx = new Map(events.categories.map((c, i) => [c, i]))
    const groups: { cat: string; points: { x: number; y: number }[] }[] = events.categories.map(
      (c) => ({ cat: c, points: [] })
    )
    for (const e of events.events) {
      const i = idx.get(e.cat)
      if (i !== undefined) groups[i].points.push({ x: e.t, y: i })
    }
    return groups
  }, [events])

  const zoomed = windowFrom !== undefined || windowTo !== undefined

  const commitZoom = (): void => {
    dragging.current = false
    if (refLeft !== null && refRight !== null && refLeft !== refRight) {
      setWindowFrom(Math.min(refLeft, refRight))
      setWindowTo(Math.max(refLeft, refRight))
    }
    setRefLeft(null)
    setRefRight(null)
  }
  const resetZoom = (): void => {
    setWindowFrom(undefined)
    setWindowTo(undefined)
  }

  // Mouse-wheel zoom centered on the cursor's time position. Native non-passive
  // listener so we can preventDefault the page scroll.
  useEffect(() => {
    const el = canvasRef.current
    if (!el) return
    const onWheel = (e: WheelEvent): void => {
      if (!fullBounds.current) return
      e.preventDefault()
      const [fFrom, fTo] = fullBounds.current
      const curFrom = windowFrom ?? fFrom
      const curTo = windowTo ?? fTo
      const span = curTo - curFrom
      if (span <= 0) return
      const center = lastHover.current ?? (curFrom + curTo) / 2
      const factor = e.deltaY < 0 ? 0.6 : 1 / 0.6 // up = zoom in
      let nf = center - (center - curFrom) * factor
      let nt = center + (curTo - center) * factor
      if (nt - nf >= fTo - fFrom) {
        setWindowFrom(undefined)
        setWindowTo(undefined)
        return
      }
      nf = Math.max(fFrom, nf)
      nt = Math.min(fTo, nt)
      if (nt - nf < 1) return // 1ms floor
      setWindowFrom(nf)
      setWindowTo(nt)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [windowFrom, windowTo])

  if (!bundle || !activeFile) {
    return <div className="viewer-status placeholder">Open a file to graph it.</div>
  }

  const bMs = data?.bucketMs ?? 1000
  const hasData = isEvents ? (events?.events.length ?? 0) > 0 : rows.length > 0

  const zoom: ZoomHandlers = {
    refLeft,
    refRight,
    onDown: (t) => {
      if (t === null) return
      dragging.current = true
      setRefLeft(t)
      setRefRight(t)
    },
    onMove: (t) => {
      if (t !== null) lastHover.current = t
      if (dragging.current && t !== null) setRefRight(t)
    },
    onUp: commitZoom
  }

  return (
    <div className="graph-panel">
      <div className="graph-toolbar">
        <div className="graph-types">
          {(['events', 'line', 'area', 'bar'] as ChartType[]).map((t) => (
            <button key={t} className={chartType === t ? 'on' : ''} onClick={() => setChartType(t)}>
              {t}
            </button>
          ))}
        </div>
        {!isEvents && (
          <label className="graph-gran">
            <span>Bucket</span>
            <select
              value={bucketMs ?? ''}
              onChange={(e) => setBucketMs(e.target.value ? Number(e.target.value) : undefined)}
            >
              {GRANULARITIES.map((g) => (
                <option key={g.label} value={g.ms ?? ''}>
                  {g.label}
                </option>
              ))}
            </select>
          </label>
        )}
        {zoomed && (
          <button className="graph-reset" onClick={resetZoom} title="Reset zoom">
            Reset zoom ✕
          </button>
        )}
        <span className="graph-info">
          {loading
            ? 'aggregating…'
            : isEvents && events
              ? `${events.events.length.toLocaleString()} events${events.capped ? ' (capped — zoom/filter to see all)' : ''}` +
                (events.untimed ? ` · ${events.untimed.toLocaleString()} untimed` : '') +
                (zoomed ? ' · zoomed' : '')
              : data
                ? `${data.totalTimed.toLocaleString()} events · bucket ${formatBucket(data.bucketMs)}` +
                  (data.untimed ? ` · ${data.untimed.toLocaleString()} untimed` : '') +
                  (zoomed ? ' · zoomed' : '')
                : ''}
        </span>
      </div>

      <div className="graph-canvas" ref={canvasRef}>
        {error && <div className="viewer-status error">Failed to graph: {error}</div>}
        {!error && !loading && !hasData && (
          <div className="viewer-status">No timestamped events match the current filter.</div>
        )}
        {!error && hasData && (
          <ResponsiveContainer width="100%" height="100%">
            {isEvents
              ? renderScatter(scatterByCat, events!.categories, timezone, zoom)
              : renderSeries(chartType, rows, seriesToRender, bMs, timezone, chartType !== 'line', zoom)}
          </ResponsiveContainer>
        )}
      </div>

      <div className="graph-note">
        {isEvents
          ? 'Each dot is one event at its actual time (category per row). Scroll to zoom toward the cursor; drag to select a range; Reset zoom to clear.'
          : 'Counts per bucket. Scroll to zoom toward the cursor; drag to select a range. Tip: switch to Events to see each event on its own row.'}
      </div>
    </div>
  )
}

function formatBucket(ms: number): string {
  if (ms >= 86_400_000) return `${ms / 86_400_000}d`
  if (ms >= 3_600_000) return `${ms / 3_600_000}h`
  if (ms >= 60_000) return `${ms / 60_000}m`
  if (ms >= 1000) return `${ms / 1000}s`
  return `${ms}ms`
}

interface ZoomHandlers {
  refLeft: number | null
  refRight: number | null
  onDown: (t: number | null) => void
  onMove: (t: number | null) => void
  onUp: () => void
}

interface MouseState {
  activeLabel?: string | number
  xValue?: number
}
function xFrom(e: MouseState | null): number | null {
  if (!e) return null
  if (e.activeLabel != null) return Number(e.activeLabel)
  if (e.xValue != null) return Number(e.xValue)
  return null
}

function timeXAxis(tz: string, bucketMs: number): JSX.Element {
  return (
    <XAxis
      dataKey={bucketMs === 0 ? 'x' : 't'}
      type="number"
      scale="time"
      domain={['dataMin', 'dataMax']}
      tickFormatter={(t) => formatAxisTick(Number(t), tz, bucketMs)}
      tick={{ fontSize: 11, fill: '#858585' }}
      minTickGap={40}
    />
  )
}

function renderScatter(
  groups: { cat: string; points: { x: number; y: number }[] }[],
  categories: string[],
  tz: string,
  zoom: ZoomHandlers
): JSX.Element {
  const n = categories.length
  return (
    <ScatterChart
      onMouseDown={(e) => zoom.onDown(xFrom(e as MouseState))}
      onMouseMove={(e) => zoom.onMove(xFrom(e as MouseState))}
      onMouseUp={zoom.onUp}
      margin={{ left: 8, right: 16, top: 8, bottom: 8 }}
    >
      <CartesianGrid strokeDasharray="3 3" stroke="#333" />
      <XAxis
        dataKey="x"
        type="number"
        scale="time"
        domain={['dataMin', 'dataMax']}
        tickFormatter={(t) => formatAxisTick(Number(t), tz, 0)}
        tick={{ fontSize: 11, fill: '#858585' }}
        minTickGap={40}
      />
      <YAxis
        dataKey="y"
        type="number"
        domain={[-0.5, n - 0.5]}
        ticks={categories.map((_, i) => i)}
        tickFormatter={(i) => shortCat(categories[Number(i)] ?? '')}
        tick={{ fontSize: 11, fill: '#858585' }}
        width={210}
        interval={0}
      />
      <Tooltip
        cursor={{ strokeDasharray: '3 3' }}
        content={({ active, payload }) => {
          if (!active || !payload || payload.length === 0) return null
          const p = payload[0].payload as { x: number; y: number }
          return (
            <div style={{ background: '#252526', border: '1px solid #333', fontSize: 12, padding: 6 }}>
              <div>{formatFullInstant(p.x, tz, true)}</div>
              <div style={{ color: '#9cdcfe' }}>{categories[p.y]}</div>
            </div>
          )
        }}
      />
      {groups.map((g, i) => (
        <Scatter key={i} data={g.points} fill={COLORS[i % COLORS.length]} name={g.cat} />
      ))}
      {zoom.refLeft !== null && zoom.refRight !== null && (
        <ReferenceArea x1={zoom.refLeft} x2={zoom.refRight} fill="#4ec9b0" fillOpacity={0.15} />
      )}
    </ScatterChart>
  )
}

function renderSeries(
  type: ChartType,
  rows: Record<string, number>[],
  series: { key: string }[],
  bucketMs: number,
  tz: string,
  stacked: boolean,
  zoom: ZoomHandlers
): JSX.Element {
  const subSecond = bucketMs < 1000
  const common = {
    data: rows,
    onMouseDown: (e: MouseState | null) => zoom.onDown(xFrom(e)),
    onMouseMove: (e: MouseState | null) => zoom.onMove(xFrom(e)),
    onMouseUp: zoom.onUp
  }
  const yAxis = <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: '#858585' }} width={48} />
  const grid = <CartesianGrid strokeDasharray="3 3" stroke="#333" />
  const tip = (
    <Tooltip
      cursor={{ stroke: '#888' }}
      content={({ active, payload, label }) => {
        if (!active || !payload || payload.length === 0) return null
        const nz = payload.filter((p) => typeof p.value === 'number' && p.value > 0)
        return (
          <div style={{ background: '#252526', border: '1px solid #333', fontSize: 12, padding: 6 }}>
            <div>{formatFullInstant(Number(label), tz, subSecond)}</div>
            {nz.length === 0 ? (
              <div style={{ color: '#858585' }}>no events in this bucket</div>
            ) : (
              nz.map((p, i) => (
                <div key={i} style={{ color: p.color as string }}>
                  {p.name}: {p.value}
                </div>
              ))
            )}
          </div>
        )
      }}
    />
  )
  const legend = <Legend wrapperStyle={{ fontSize: 11 }} />
  const refArea =
    zoom.refLeft !== null && zoom.refRight !== null ? (
      <ReferenceArea x1={zoom.refLeft} x2={zoom.refRight} fill="#4ec9b0" fillOpacity={0.15} />
    ) : null

  if (type === 'bar') {
    return (
      <BarChart {...common}>
        {grid}
        {timeXAxis(tz, bucketMs)}
        {yAxis}
        {tip}
        {legend}
        {series.map((s, i) => (
          <Bar key={i} dataKey={`s${i}`} name={s.key} fill={COLORS[i % COLORS.length]} stackId="a" />
        ))}
        {refArea}
      </BarChart>
    )
  }
  if (type === 'area') {
    return (
      <AreaChart {...common}>
        {grid}
        {timeXAxis(tz, bucketMs)}
        {yAxis}
        {tip}
        {legend}
        {series.map((s, i) => (
          <Area
            key={i}
            type="monotone"
            dataKey={`s${i}`}
            name={s.key}
            stroke={COLORS[i % COLORS.length]}
            fill={COLORS[i % COLORS.length]}
            fillOpacity={0.4}
            stackId={stacked ? 'a' : undefined}
            isAnimationActive={false}
          />
        ))}
        {refArea}
      </AreaChart>
    )
  }
  return (
    <LineChart {...common}>
      {grid}
      {timeXAxis(tz, bucketMs)}
      {yAxis}
      {tip}
      {legend}
      {series.map((s, i) => (
        <Line
          key={i}
          type="monotone"
          dataKey={`s${i}`}
          name={s.key}
          stroke={COLORS[i % COLORS.length]}
          dot={false}
          isAnimationActive={false}
        />
      ))}
      {refArea}
    </LineChart>
  )
}
