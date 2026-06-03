import type { FileKind } from '@shared/types'
import { isJournalHeader } from './journal'
import { isKernelHeader } from './kernel'

/** The five known systemd-journal log files in an EPEE bundle. */
const JOURNAL_BASENAMES = new Set([
  'app.log',
  'epee-service.log',
  'utilitydaemon.log',
  'selftest.log',
  'gstreamer-service.log'
])

function basename(relPath: string): string {
  const parts = relPath.split(/[\\/]/)
  return parts[parts.length - 1].toLowerCase()
}

/**
 * Detect a file's kind from its relative path and a few sample lines. Basename
 * is authoritative for the known files; otherwise we sniff the sample lines.
 */
export function detectKind(relPath: string, sampleLines: string[]): FileKind {
  const name = basename(relPath)

  if (name === 'kernel.log') return 'kernel'
  if (name.endsWith('.json')) return 'json'
  if (JOURNAL_BASENAMES.has(name)) return 'journal'
  if (name.endsWith('.txt') || name.endsWith('.conf')) return 'text'

  // Fall back to content sniffing.
  for (const raw of sampleLines) {
    const line = raw.trim()
    if (line === '') continue
    if (line.startsWith('-- Journal begins') || isJournalHeader(raw)) return 'journal'
    if (isKernelHeader(raw)) return 'kernel'
    if (line.startsWith('{') || line.startsWith('[')) {
      // A kernel uptime prefix also starts with '[' — disambiguate.
      if (!isKernelHeader(raw)) return 'json'
    }
    // Only the first non-blank line is decisive for the JSON brace check.
    break
  }

  // Keep scanning remaining lines for journal/kernel signatures (the first
  // non-blank line above only short-circuits the JSON brace heuristic).
  for (const raw of sampleLines) {
    if (raw.trim() === '') continue
    if (raw.startsWith('-- Journal begins') || isJournalHeader(raw)) return 'journal'
    if (isKernelHeader(raw)) return 'kernel'
  }

  return 'other'
}
