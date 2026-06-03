import { describe, it, expect } from 'vitest'
import { categorize } from '../categorize'
import { createLineParser, makeParserContext } from '../index'
import type { ParsedFields } from '@shared/types'

const ctx = makeParserContext({ sourceName: 'x-20260601-000000' })
const journal = createLineParser('journal', ctx)
const kernel = createLineParser('kernel', ctx)

function cat(line: string, parser = journal): string {
  return categorize(parser.parse(line))
}

describe('categorize', () => {
  it('groups app lines by level/logger + first keyword', () => {
    expect(cat('Jun 01 20:51:09 host java[1]: DEBUG/StatusManager: Uptime 5523')).toBe(
      'DEBUG/StatusManager: Uptime'
    )
    expect(
      cat('Jun 01 20:51:26 host java[1]: DEBUG/IOManager: setIrLight: No change IrLight<Disabled>')
    ).toBe('DEBUG/IOManager: setIrLight')
  })

  it('keeps the logger session suffix as a distinct category', () => {
    expect(
      cat('Jun 01 20:51:09 host java[1]: DEBUG/RtspSession-avo45iubnkbnu45a0p0pnc73h0: teardown')
    ).toBe('DEBUG/RtspSession-avo45iubnkbnu45a0p0pnc73h0: teardown')
  })

  it('builds a variable-stripped template for no-logger lines (keeps iface + event)', () => {
    expect(
      cat(
        'Jun 01 20:51:09 host wpa_supplicant[1]: wlan0: CTRL-EVENT-SIGNAL-CHANGE above=1 signal=-55 noise=-92'
      )
    ).toBe('wlan0: CTRL-EVENT-SIGNAL-CHANGE')
  })

  it('strips numbers/hex from kernel lines', () => {
    expect(cat('[    0.000000] Booting Linux on physical CPU 0x0', kernel)).toBe(
      'Booting Linux on physical CPU'
    )
  })

  it('buckets continuations together', () => {
    const f: ParsedFields = {
      timestamp: null,
      rawTime: null,
      host: null,
      process: null,
      pid: null,
      level: 'UNKNOWN',
      logger: null,
      message: '\tat com.example.Foo.bar(Foo.java:42)',
      isContinuation: true
    }
    expect(categorize(f)).toBe('(continuation)')
  })

  it('uses embedded ISO millisecond timestamp when present', () => {
    const f = journal.parse(
      'Jun 01 20:51:26 host gstreamerservice[1]: [2026-06-01 20:51:26.720 - 2407 - info - GstreamerService.cc:48] grpc up'
    )
    // 2026-06-01 20:51:26.720 UTC
    expect(f.timestamp).toBe(Date.UTC(2026, 5, 1, 20, 51, 26, 720))
  })

  it('falls back to second-resolution header when no embedded ms', () => {
    const f = journal.parse('Jun 01 20:51:09 host java[1]: INFO/EpeeService:main Starting')
    expect(f.timestamp).toBe(Date.UTC(2026, 5, 1, 20, 51, 9, 0))
  })

  it('drops the level prefix when unknown but a logger exists', () => {
    const f: ParsedFields = {
      timestamp: null,
      rawTime: null,
      host: null,
      process: null,
      pid: null,
      level: 'UNKNOWN',
      logger: 'GstreamerService',
      message: 'grpc running on unix socket',
      isContinuation: false
    }
    expect(categorize(f)).toBe('GstreamerService: grpc')
  })
})
