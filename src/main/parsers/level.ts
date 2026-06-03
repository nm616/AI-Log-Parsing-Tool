import type { LogLevel } from '@shared/types'

/**
 * Normalize a level token from any of the logging frameworks that show up in
 * EPEE logs (java.util.logging, SLF4J, Python logging, C++/native) to the
 * shared `LogLevel` enum. Returns null when the token is not a known level.
 */
export function normalizeLevel(token: string): LogLevel | null {
  switch (token.trim().toUpperCase()) {
    case 'TRACE':
    case 'FINEST':
    case 'FINER':
      return 'TRACE'
    case 'DEBUG':
    case 'FINE':
    case 'VERBOSE':
      return 'DEBUG'
    case 'INFO':
    case 'NOTICE':
    case 'CONFIG':
      return 'INFO'
    case 'WARN':
    case 'WARNING':
      return 'WARN'
    case 'ERROR':
    case 'ERR':
    case 'SEVERE':
      return 'ERROR'
    case 'FATAL':
    case 'CRIT':
    case 'CRITICAL':
    case 'EMERG':
    case 'ALERT':
      return 'FATAL'
    default:
      return null
  }
}
