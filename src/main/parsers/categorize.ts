import type { ParsedFields } from '@shared/types'

/**
 * Derive a stable "category" (signature) for a log line by removing the
 * variable parts, so lines of the same kind collapse to one bucket. Used for
 * the category filter dropdown and (later) graphing.
 *
 * Examples (from EPEE logs):
 *   "DEBUG/StatusManager: Uptime 5523"            -> "DEBUG/StatusManager: Uptime"
 *   "DEBUG/IOManager: setIrLight: No change ..."  -> "DEBUG/IOManager: setIrLight"
 *   "<wpa> wlan0: CTRL-EVENT-SIGNAL-CHANGE above=1 signal=-55" -> "wlan0: CTRL-EVENT-SIGNAL-CHANGE"
 */

/** A token that carries variable data (value, number, id, hex, ip, kv pair). */
function isVariableToken(t: string): boolean {
  if (t.includes('=')) return true
  if (/^[-+]?\d[\d.,:%]*$/.test(t)) return true // 123, 1.2, -55, 10:20:30
  if (/^0x[0-9a-fA-F]+$/.test(t)) return true // hex
  if (/^[0-9a-fA-F]{12,}$/.test(t)) return true // long hex hash
  // long identifier containing digits (session ids, uuids, mac-ish)
  if (t.length >= 16 && /\d/.test(t) && /^[A-Za-z0-9_.:-]+$/.test(t)) return true
  if (/^(\d{1,3}\.){3}\d{1,3}/.test(t)) return true // ip address
  return false
}

/** First message word as an event/method keyword, or null if it's variable. */
function firstKeyword(message: string): string | null {
  const tok = message.trimStart().split(/\s+/)[0] ?? ''
  const cleaned = tok.replace(/[:,;.(){}[\]]+$/, '')
  if (!cleaned) return null
  if (!/^[A-Za-z]/.test(cleaned)) return null // must start with a letter
  if (/\d/.test(cleaned)) return null // skip values/ids
  if (cleaned.length > 40) return null
  return cleaned
}

/** Leading stable tokens of a message, stopping at the first variable token. */
function messageTemplate(message: string): string {
  const out: string[] = []
  for (const t of message.trimStart().split(/\s+/)) {
    if (isVariableToken(t)) break
    out.push(t)
    if (out.length >= 6) break
  }
  return out.join(' ').trim()
}

/** Derive the category signature for a parsed line. */
export function categorize(f: ParsedFields): string {
  if (f.isContinuation) return '(continuation)'
  if (f.logger) {
    const base = f.level === 'UNKNOWN' ? f.logger : `${f.level}/${f.logger}`
    const kw = firstKeyword(f.message)
    return kw ? `${base}: ${kw}` : base
  }
  return messageTemplate(f.message) || '(other)'
}
