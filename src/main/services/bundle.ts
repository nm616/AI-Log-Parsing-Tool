import { dialog, BrowserWindow } from 'electron'
import { app } from 'electron'
import { createWriteStream, promises as fsp } from 'fs'
import { join, dirname, basename } from 'path'
import { randomUUID } from 'crypto'
import yauzl from 'yauzl'
import type { BundleFile, BundleInfo, FileKind } from '@shared/types'

const JOURNAL_NAMES = new Set([
  'app.log',
  'epee-service.log',
  'utilitydaemon.log',
  'selftest.log',
  'gstreamer-service.log'
])

/** Cheap kind guess from the filename; accurate for the known EPEE bundle layout. */
function detectKindByName(relPath: string): FileKind {
  const name = basename(relPath).toLowerCase()
  if (name === 'kernel.log') return 'kernel'
  if (name.endsWith('.json')) return 'json'
  if (JOURNAL_NAMES.has(name)) return 'journal'
  if (name.endsWith('.log')) return 'journal'
  if (name.endsWith('.txt') || name.endsWith('.conf')) return 'text'
  return 'other'
}

interface OpenBundle {
  info: BundleInfo
  extractDir: string
  /** relPath -> absolute path on disk. */
  paths: Map<string, string>
}

/**
 * Opens EPEE `.zip` bundles: streams each entry to a temp dir (never into
 * memory) and enumerates the contained files. Holds open-bundle state so other
 * services can resolve a `relPath` to an absolute path.
 */
export class BundleService {
  private readonly open = new Map<string, OpenBundle>()

  /** Show an open dialog and ingest the chosen zip. Returns null if cancelled. */
  async openViaDialog(window: BrowserWindow | null): Promise<BundleInfo | null> {
    const result = await dialog.showOpenDialog(window ?? undefined!, {
      title: 'Open log bundle',
      properties: ['openFile'],
      filters: [{ name: 'Log bundle (.zip)', extensions: ['zip'] }]
    })
    if (result.canceled || result.filePaths.length === 0) return null
    return this.openPath(result.filePaths[0])
  }

  /** Ingest a specific zip path. */
  async openPath(zipPath: string): Promise<BundleInfo> {
    const id = randomUUID()
    const extractDir = join(app.getPath('temp'), 'ai-log-parser', id)
    await fsp.mkdir(extractDir, { recursive: true })

    const files = await extractZip(zipPath, extractDir)
    const paths = new Map<string, string>()
    const bundleFiles: BundleFile[] = []
    for (const f of files) {
      paths.set(f.relPath, join(extractDir, f.relPath))
      bundleFiles.push({
        relPath: f.relPath,
        name: basename(f.relPath),
        size: f.size,
        kind: detectKindByName(f.relPath)
      })
    }
    bundleFiles.sort((a, b) => a.relPath.localeCompare(b.relPath))

    // Pretty-print JSON snapshots in place (these are throwaway temp copies, not
    // the user's originals) so the viewer shows them formatted across many lines
    // instead of one minified blob. All downstream features are line-based and
    // pick this up automatically.
    for (const f of bundleFiles) {
      if (f.kind !== 'json') continue
      const newSize = await prettifyJsonInPlace(paths.get(f.relPath)!)
      if (newSize !== null) f.size = newSize
    }

    const info: BundleInfo = {
      id,
      sourcePath: zipPath,
      sourceName: basename(zipPath),
      files: bundleFiles
    }
    this.open.set(id, { info, extractDir, paths })
    return info
  }

  getInfo(bundleId: string): BundleInfo | undefined {
    return this.open.get(bundleId)?.info
  }

  /** Resolve a bundle-relative path to an absolute on-disk path. */
  resolvePath(bundleId: string, relPath: string): string | undefined {
    return this.open.get(bundleId)?.paths.get(relPath)
  }

  /** Absolute temp directory the bundle was extracted to (for CLI grep/read). */
  getExtractDir(bundleId: string): string | undefined {
    return this.open.get(bundleId)?.extractDir
  }

  getKind(bundleId: string, relPath: string): FileKind {
    const info = this.open.get(bundleId)?.info
    return info?.files.find((f) => f.relPath === relPath)?.kind ?? 'other'
  }

  /** Remove a bundle's extracted temp dir. */
  async close(bundleId: string): Promise<void> {
    const b = this.open.get(bundleId)
    if (!b) return
    this.open.delete(bundleId)
    await fsp.rm(b.extractDir, { recursive: true, force: true }).catch(() => undefined)
  }

  /** Clean up every extracted temp dir (call on app quit). */
  async closeAll(): Promise<void> {
    await Promise.all([...this.open.keys()].map((id) => this.close(id)))
  }
}

/**
 * Reformat a JSON file in place with 2-space indentation. Returns the new byte
 * size, or null if the file isn't valid JSON (left untouched).
 */
async function prettifyJsonInPlace(absPath: string): Promise<number | null> {
  try {
    const raw = await fsp.readFile(absPath, 'utf8')
    const pretty = JSON.stringify(JSON.parse(raw), null, 2)
    if (pretty !== raw) await fsp.writeFile(absPath, pretty, 'utf8')
    return Buffer.byteLength(pretty, 'utf8')
  } catch {
    return null
  }
}

interface ExtractedFile {
  relPath: string
  size: number
}

/** Stream-extract every entry of a zip into `destDir`, returning file metadata. */
function extractZip(zipPath: string, destDir: string): Promise<ExtractedFile[]> {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (err, zip) => {
      if (err || !zip) return reject(err ?? new Error('Failed to open zip'))
      const files: ExtractedFile[] = []

      zip.on('entry', (entry) => {
        const relPath = entry.fileName
        // Directory entries end with '/'.
        if (relPath.endsWith('/')) {
          fsp
            .mkdir(join(destDir, relPath), { recursive: true })
            .then(() => zip.readEntry())
            .catch(reject)
          return
        }
        const outPath = join(destDir, relPath)
        zip.openReadStream(entry, (streamErr, readStream) => {
          if (streamErr || !readStream) return reject(streamErr ?? new Error('read stream'))
          fsp
            .mkdir(dirname(outPath), { recursive: true })
            .then(() => {
              const writeStream = createWriteStream(outPath)
              readStream.pipe(writeStream)
              writeStream.on('finish', () => {
                files.push({ relPath, size: entry.uncompressedSize })
                zip.readEntry()
              })
              writeStream.on('error', reject)
            })
            .catch(reject)
        })
      })

      zip.on('end', () => resolve(files))
      zip.on('error', reject)
      zip.readEntry()
    })
  })
}
