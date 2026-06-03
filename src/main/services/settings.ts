import { app, safeStorage } from 'electron'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { AuthProvider, ClaudeSettings } from '@shared/types'

/**
 * Secure settings store for the Claude integration.
 *
 * Persists a small JSON file under the app's userData directory. The Anthropic
 * API key is encrypted at rest with Electron's {@link safeStorage} when the OS
 * provides an encryption backend; otherwise it falls back to a base64
 * obfuscation (clearly marked) so the app never crashes on platforms without a
 * keychain/secret-service.
 *
 * The key never leaves the main process: {@link getClaudeSettings} only ever
 * exposes whether a key exists, and {@link getApiKey} is main-process only.
 */

const DEFAULT_MODEL = 'claude-sonnet-4-6'

/** On-disk shape. The renderer never sees this. */
interface StoredSettings {
  model: string
  /** Encrypted (safeStorage) or obfuscated key, base64-encoded. Empty string / absent = no key. */
  apiKey?: string
  /** How `apiKey` was encoded, so we decode it correctly. */
  apiKeyEnc?: 'safeStorage' | 'plain'
  /** Active auth provider; defaults to 'apiKey'. */
  provider?: AuthProvider
}

let cache: StoredSettings | null = null

function settingsPath(): string {
  return join(app.getPath('userData'), 'settings.json')
}

function load(): StoredSettings {
  if (cache) return cache
  const path = settingsPath()
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<StoredSettings>
      cache = {
        model: typeof parsed.model === 'string' && parsed.model ? parsed.model : DEFAULT_MODEL,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey : undefined,
        apiKeyEnc: parsed.apiKeyEnc === 'plain' ? 'plain' : 'safeStorage',
        provider: parsed.provider === 'subscription' ? 'subscription' : 'apiKey'
      }
      return cache
    } catch (err) {
      console.warn('[settings] failed to read settings.json, starting fresh:', err)
    }
  }
  cache = { model: DEFAULT_MODEL }
  return cache
}

function persist(s: StoredSettings): void {
  const dir = app.getPath('userData')
  try {
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    writeFileSync(settingsPath(), JSON.stringify(s, null, 2), 'utf8')
  } catch (err) {
    console.error('[settings] failed to write settings.json:', err)
  }
}

function toPublic(s: StoredSettings): ClaudeSettings {
  return { hasApiKey: Boolean(s.apiKey), model: s.model, provider: s.provider ?? 'apiKey' }
}

/** Non-secret settings for the renderer. Never includes the key itself. */
export function getClaudeSettings(): ClaudeSettings {
  return toPublic(load())
}

/** Store the Anthropic API key (encrypted when possible). Pass '' to clear it. */
export function setApiKey(key: string): ClaudeSettings {
  const s = load()
  const trimmed = key.trim()
  if (!trimmed) {
    delete s.apiKey
    delete s.apiKeyEnc
  } else if (safeStorage.isEncryptionAvailable()) {
    s.apiKey = safeStorage.encryptString(trimmed).toString('base64')
    s.apiKeyEnc = 'safeStorage'
  } else {
    console.warn(
      '[settings] safeStorage encryption unavailable; storing API key obfuscated (base64) only.'
    )
    s.apiKey = Buffer.from(trimmed, 'utf8').toString('base64')
    s.apiKeyEnc = 'plain'
  }
  cache = s
  persist(s)
  return toPublic(s)
}

/** Set the model used for analysis. */
export function setModel(model: string): ClaudeSettings {
  const s = load()
  s.model = model.trim() || DEFAULT_MODEL
  cache = s
  persist(s)
  return toPublic(s)
}

/** Get the active auth provider. */
export function getProvider(): AuthProvider {
  return load().provider ?? 'apiKey'
}

/** Switch the active auth provider. */
export function setProvider(provider: AuthProvider): ClaudeSettings {
  const s = load()
  s.provider = provider === 'subscription' ? 'subscription' : 'apiKey'
  cache = s
  persist(s)
  return toPublic(s)
}

/** Decrypt and return the stored API key. Main-process only — used by claude.ts. */
export function getApiKey(): string | null {
  const s = load()
  if (!s.apiKey) return null
  try {
    if (s.apiKeyEnc === 'plain') {
      return Buffer.from(s.apiKey, 'base64').toString('utf8')
    }
    return safeStorage.decryptString(Buffer.from(s.apiKey, 'base64'))
  } catch (err) {
    console.error('[settings] failed to decrypt API key:', err)
    return null
  }
}
