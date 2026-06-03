import { describe, it, expect } from 'vitest'
import {
  createLineParser,
  detectKind,
  makeParserContext,
  type ParserContext
} from '../index'
import {
  resolveBaseYear,
  yearFromSourceName,
  yearFromBanner,
  YearTracker,
  monthIndex
} from '../year'
import { parseMessage } from '../journal'

const SOURCE = 'SJMCA668-CASJMMVHX001-NAC-20260601-205514'
const BANNER =
  '-- Journal begins at Tue 2021-03-23 07:49:30 UTC, ends at Mon 2026-06-01 20:55:10 UTC. --'

function journalParser(ctx?: ParserContext) {
  return createLineParser('journal', ctx ?? makeParserContext({ sourceName: SOURCE }))
}

describe('year resolution', () => {
  it('extracts year from a bundle source name', () => {
    expect(yearFromSourceName(SOURCE)).toBe(2026)
  })

  it('ignores non-date 8-digit runs and finds the YYYYMMDD run', () => {
    expect(yearFromSourceName('host-99999999-id-20240115-010101')).toBe(2024)
  })

  it('returns null when no plausible date is present', () => {
    expect(yearFromSourceName('host-id-no-date')).toBeNull()
  })

  it('prefers the "ends at" year from the banner', () => {
    expect(yearFromBanner(BANNER)).toBe(2026)
  })

  it('resolveBaseYear prefers banner over source name', () => {
    const odd = 'host-20200101-000000'
    expect(resolveBaseYear(odd, BANNER)).toBe(2026)
  })

  it('resolveBaseYear falls back to source name without a banner', () => {
    expect(resolveBaseYear(SOURCE, null)).toBe(2026)
  })

  it('monthIndex maps abbreviations', () => {
    expect(monthIndex('Jan')).toBe(0)
    expect(monthIndex('Jun')).toBe(5)
    expect(monthIndex('Dec')).toBe(11)
    expect(monthIndex('Xyz')).toBeNull()
  })
})

describe('YearTracker rollover', () => {
  it('keeps the same year while months are non-decreasing', () => {
    const t = new YearTracker(2026)
    expect(t.yearFor(0)).toBe(2026) // Jan
    expect(t.yearFor(0)).toBe(2026) // Jan
    expect(t.yearFor(5)).toBe(2026) // Jun
  })

  it('increments the year when the month decreases', () => {
    const t = new YearTracker(2025)
    expect(t.yearFor(11)).toBe(2025) // Dec
    expect(t.yearFor(0)).toBe(2026) // Jan -> rollover
    expect(t.yearFor(2)).toBe(2026) // Mar
    expect(t.yearFor(1)).toBe(2027) // Feb -> rollover again
  })
})

describe('journal level/logger sub-parsing', () => {
  it('parses app-style INFO/Logger:method', () => {
    const r = parseMessage('INFO/EpeeService:main EpeeService Starting!')
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('EpeeService')
    expect(r.message).toBe('EpeeService Starting!')
  })

  it('parses app-style DEBUG/Logger: message', () => {
    const r = parseMessage('DEBUG/IOManager: setIrLight: turning on')
    expect(r.level).toBe('DEBUG')
    expect(r.logger).toBe('IOManager')
    expect(r.message).toBe('setIrLight: turning on')
  })

  it('parses python daemon [LEVEL] component: message', () => {
    const r = parseMessage('[INFO] utilitydaemon: new_worker: New thread created! SPID: [1671]')
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('utilitydaemon')
    expect(r.message).toBe('new_worker: New thread created! SPID: [1671]')
  })

  it('parses bare WARNING: as WARN', () => {
    const r = parseMessage("WARNING: Unknown channel option 'SO_KEEPALIVE'")
    expect(r.level).toBe('WARN')
    expect(r.logger).toBeNull()
  })

  it('parses C++ bracketed style with file logger', () => {
    const r = parseMessage(
      '[2026-06-01 20:51:26.720 - 2407 - info - GstreamerService.cc:48] grpc running on unix socket: 1'
    )
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('GstreamerService.cc')
    expect(r.message).toBe('grpc running on unix socket: 1')
  })

  it('parses C++ colon style PulseJni_Cpp:174: Info:', () => {
    const r = parseMessage('PulseJni_Cpp:174: Info: started')
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('PulseJni_Cpp')
    expect(r.message).toBe('started')
  })

  it('maps SEVERE -> ERROR and FINE -> DEBUG and FINEST -> TRACE', () => {
    expect(parseMessage('SEVERE: boom').level).toBe('ERROR')
    expect(parseMessage('FINE/X: y').level).toBe('DEBUG')
    expect(parseMessage('FINEST/X: y').level).toBe('TRACE')
  })

  it('falls back to UNKNOWN for unrecognized messages', () => {
    const r = parseMessage('just some freeform text')
    expect(r.level).toBe('UNKNOWN')
    expect(r.logger).toBeNull()
    expect(r.message).toBe('just some freeform text')
  })
})

describe('journal line parsing (header extraction)', () => {
  it('extracts host, process, pid and resolves a UTC timestamp', () => {
    const p = journalParser(makeParserContext({ sourceName: SOURCE, banner: BANNER }))
    const r = p.parse(
      'Jun 01 20:51:09 CASJMMVHX001-NAC java[1010]: INFO/EpeeService:main EpeeService Starting!'
    )
    expect(r.isContinuation).toBe(false)
    expect(r.host).toBe('CASJMMVHX001-NAC')
    expect(r.process).toBe('java')
    expect(r.pid).toBe(1010)
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('EpeeService')
    expect(r.rawTime).toBe('Jun 01 20:51:09')
    expect(r.timestamp).toBe(Date.UTC(2026, 5, 1, 20, 51, 9))
  })

  it('extracts python3 process and pid', () => {
    const p = journalParser()
    const r = p.parse(
      'Jun 01 20:51:17 CASJMMVHX001-NAC python3[515]: [INFO] utilitydaemon: new_worker: x'
    )
    expect(r.process).toBe('python3')
    expect(r.pid).toBe(515)
    expect(r.level).toBe('INFO')
    expect(r.logger).toBe('utilitydaemon')
  })

  it('treats the banner line as a non-record line', () => {
    const p = journalParser()
    const r = p.parse(BANNER)
    expect(r.isContinuation).toBe(false)
    expect(r.timestamp).toBeNull()
    expect(r.level).toBe('UNKNOWN')
    expect(r.message).toBe(BANNER)
  })

  it('treats a non-header physical line as a continuation', () => {
    const p = journalParser()
    p.parse('Jun 01 20:51:09 CASJMMVHX001-NAC java[1010]: INFO/X: header')
    const r = p.parse('\tat com.avasure.Foo.bar(Foo.java:42)')
    expect(r.isContinuation).toBe(true)
    expect(r.timestamp).toBeNull()
    expect(r.message).toBe('\tat com.avasure.Foo.bar(Foo.java:42)')
  })

  it('handles a header without a pid', () => {
    const p = journalParser()
    const r = p.parse('Jun 01 20:51:09 CASJMMVHX001-NAC systemd: Started something.')
    expect(r.process).toBe('systemd')
    expect(r.pid).toBeNull()
    expect(r.isContinuation).toBe(false)
  })

  it('applies year rollover across the file when the month decreases', () => {
    const p = journalParser(makeParserContext({ sourceName: 'x-20251201-000000' }))
    const dec = p.parse('Dec 31 23:59:59 host proc[1]: INFO/X: end of year')
    const jan = p.parse('Jan 01 00:00:00 host proc[1]: INFO/X: new year')
    expect(dec.timestamp).toBe(Date.UTC(2025, 11, 31, 23, 59, 59))
    expect(jan.timestamp).toBe(Date.UTC(2026, 0, 1, 0, 0, 0))
  })
})

describe('kernel line parsing', () => {
  it('parses uptime into rawTime with a null timestamp', () => {
    const p = createLineParser('kernel', makeParserContext({ sourceName: SOURCE }))
    const r = p.parse('[    0.000000] Booting Linux on physical CPU 0x0')
    expect(r.timestamp).toBeNull()
    expect(r.rawTime).toBe('0.000000')
    expect(r.process).toBe('kernel')
    expect(r.message).toBe('Booting Linux on physical CPU 0x0')
    expect(r.isContinuation).toBe(false)
  })

  it('preserves fractional uptime precision', () => {
    const p = createLineParser('kernel', makeParserContext({ sourceName: SOURCE }))
    const r = p.parse('[   12.345678] OF: fdt: Machine model: AvaSure EPEE AM57xx')
    expect(r.rawTime).toBe('12.345678')
    expect(r.level).toBe('UNKNOWN')
  })

  it('infers ERROR / WARN from message content', () => {
    const p = createLineParser('kernel', makeParserContext({ sourceName: SOURCE }))
    expect(p.parse('[    1.0] mmc0: error -110 whilst initialising').level).toBe('ERROR')
    expect(p.parse('[    2.0] cpu: warning: thermal event').level).toBe('WARN')
  })

  it('treats a non-prefixed line as a continuation', () => {
    const p = createLineParser('kernel', makeParserContext({ sourceName: SOURCE }))
    const r = p.parse('    continued register dump 0xdeadbeef')
    expect(r.isContinuation).toBe(true)
    expect(r.rawTime).toBeNull()
  })
})

describe('trivial parser (json/text/other)', () => {
  it('returns the raw line as an UNKNOWN message', () => {
    for (const kind of ['json', 'text', 'other'] as const) {
      const p = createLineParser(kind, makeParserContext({ sourceName: SOURCE }))
      const r = p.parse('{"a":1}')
      expect(r.level).toBe('UNKNOWN')
      expect(r.message).toBe('{"a":1}')
      expect(r.isContinuation).toBe(false)
      expect(r.timestamp).toBeNull()
    }
  })
})

describe('detectKind', () => {
  it('detects by basename', () => {
    expect(detectKind('epeeservicelogs/kernel.log', [])).toBe('kernel')
    expect(detectKind('epeeservicelogs/app.log', [])).toBe('journal')
    expect(detectKind('epeeservicelogs/epee-service.log', [])).toBe('journal')
    expect(detectKind('epeeservicelogs/gstreamer-service.log', [])).toBe('journal')
    expect(detectKind('epeeservicelogs/active-streams.json', [])).toBe('json')
    expect(detectKind('epeeservicelogs/self-test-results.txt', [])).toBe('text')
    expect(detectKind('epeeservicelogs/something.conf', [])).toBe('text')
  })

  it('handles Windows-style separators in relPath', () => {
    expect(detectKind('epeeservicelogs\\kernel.log', [])).toBe('kernel')
  })

  it('sniffs journal from a banner or header line', () => {
    expect(detectKind('unknown.log', [BANNER])).toBe('journal')
    expect(
      detectKind('unknown.log', ['Jun 01 20:51:09 host java[1010]: INFO/X: hi'])
    ).toBe('journal')
  })

  it('sniffs kernel from an uptime-prefixed line', () => {
    expect(detectKind('unknown.log', ['[    0.000000] Booting Linux'])).toBe('kernel')
  })

  it('sniffs json from a leading brace but not from a kernel bracket', () => {
    expect(detectKind('unknown', ['{ "x": 1 }'])).toBe('json')
    expect(detectKind('unknown', ['[ 1, 2, 3 ]'])).toBe('json')
    expect(detectKind('unknown', ['[    0.5] kernel-ish line'])).toBe('kernel')
  })

  it('defaults to other when nothing matches', () => {
    expect(detectKind('mystery.dat', ['plain text with no markers'])).toBe('other')
    expect(detectKind('mystery.dat', [])).toBe('other')
  })
})
