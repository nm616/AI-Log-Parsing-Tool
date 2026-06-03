import { join } from 'path'
import { Worker } from 'worker_threads'
import { createReadStream, promises as fsp } from 'fs'
import { StringDecoder } from 'string_decoder'

/** A completed line-offset index for one file. */
interface FileIndex {
  absPath: string
  /** Byte offset of the start of each line. Length === line count. */
  offsets: Float64Array
  size: number
}

export interface IndexProgressEvent {
  linesIndexed: number
  bytesRead: number
  size: number
  done: boolean
}

/**
 * Owns line-offset indexes for opened files and serves arbitrary line ranges
 * by reading just the requested byte span from disk — so the full file is
 * never held in memory and the renderer can scroll a 100 MB log smoothly.
 */
export class Indexer {
  private readonly indexes = new Map<string, FileIndex>()
  private readonly inflight = new Map<string, Promise<FileIndex>>()

  private key(bundleId: string, relPath: string): string {
    return `${bundleId}::${relPath}`
  }

  /** Index a file (idempotent). `onProgress` fires during the initial scan. */
  index(
    bundleId: string,
    relPath: string,
    absPath: string,
    onProgress?: (e: IndexProgressEvent) => void
  ): Promise<FileIndex> {
    const key = this.key(bundleId, relPath)
    const existing = this.indexes.get(key)
    if (existing) return Promise.resolve(existing)
    const running = this.inflight.get(key)
    if (running) return running

    const promise = new Promise<FileIndex>((resolve, reject) => {
      const workerPath = join(__dirname, 'indexer.worker.js')
      const worker = new Worker(workerPath, {
        workerData: { filePath: absPath, progressEveryBytes: 4 * 1024 * 1024 }
      })

      worker.on('message', (msg: Record<string, unknown>) => {
        if (msg.type === 'progress') {
          onProgress?.({
            linesIndexed: msg.linesIndexed as number,
            bytesRead: msg.bytesRead as number,
            size: 0,
            done: false
          })
        } else if (msg.type === 'done') {
          const offsets = new Float64Array(msg.offsets as ArrayBuffer)
          const fileIndex: FileIndex = {
            absPath,
            offsets,
            size: msg.size as number
          }
          this.indexes.set(key, fileIndex)
          onProgress?.({
            linesIndexed: offsets.length,
            bytesRead: fileIndex.size,
            size: fileIndex.size,
            done: true
          })
          void worker.terminate()
          resolve(fileIndex)
        } else if (msg.type === 'error') {
          void worker.terminate()
          reject(new Error(msg.message as string))
        }
      })
      worker.on('error', reject)
    }).finally(() => this.inflight.delete(key))

    this.inflight.set(key, promise)
    return promise
  }

  getTotalLines(bundleId: string, relPath: string): number {
    return this.indexes.get(this.key(bundleId, relPath))?.offsets.length ?? 0
  }

  /**
   * Read `count` lines starting at zero-based `start`. Returns raw line text
   * with trailing CR/LF stripped. Reads only the spanned byte range.
   */
  async getLines(
    bundleId: string,
    relPath: string,
    start: number,
    count: number
  ): Promise<{ lines: string[]; totalLines: number; start: number }> {
    const idx = this.indexes.get(this.key(bundleId, relPath))
    if (!idx) throw new Error(`File not indexed: ${relPath}`)

    const total = idx.offsets.length
    const from = Math.max(0, Math.min(start, total))
    const to = Math.max(from, Math.min(from + count, total))
    if (from >= total || to === from) {
      return { lines: [], totalLines: total, start: from }
    }

    const startByte = idx.offsets[from]
    const endByte = to < total ? idx.offsets[to] : idx.size
    const length = endByte - startByte

    const fh = await fsp.open(idx.absPath, 'r')
    try {
      const buf = Buffer.allocUnsafe(length)
      await fh.read(buf, 0, length, startByte)
      // Split on \n, drop trailing CR. The slice spans exactly [from, to) lines;
      // a trailing newline produces one empty element we discard.
      const text = buf.toString('utf8')
      const lines = text.split('\n')
      if (lines.length > to - from) lines.length = to - from
      return {
        lines: lines.map((l) => (l.endsWith('\r') ? l.slice(0, -1) : l)),
        totalLines: total,
        start: from
      }
    } finally {
      await fh.close()
    }
  }

  /**
   * Stream a file line by line in order, invoking `onLine(index, text)`.
   * Line numbering is identical to the offset index. Used for search/filter so
   * the full file is never held in memory.
   */
  scanFile(absPath: string, onLine: (index: number, text: string) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const stream = createReadStream(absPath)
      const decoder = new StringDecoder('utf8')
      let leftover = ''
      let index = 0
      stream.on('data', (chunk) => {
        const text = leftover + decoder.write(chunk as Buffer)
        let start = 0
        for (let i = 0; i < text.length; i++) {
          if (text.charCodeAt(i) === 10) {
            let line = text.slice(start, i)
            if (line.endsWith('\r')) line = line.slice(0, -1)
            onLine(index++, line)
            start = i + 1
          }
        }
        leftover = text.slice(start)
      })
      stream.on('end', () => {
        leftover += decoder.end()
        if (leftover.length > 0) {
          onLine(index, leftover.endsWith('\r') ? leftover.slice(0, -1) : leftover)
        }
        resolve()
      })
      stream.on('error', reject)
    })
  }

  /** Read specific (possibly non-contiguous) lines by index, preserving order. */
  async getLinesAt(
    bundleId: string,
    relPath: string,
    indices: number[]
  ): Promise<string[]> {
    const idx = this.indexes.get(this.key(bundleId, relPath))
    if (!idx) throw new Error(`File not indexed: ${relPath}`)
    const total = idx.offsets.length
    const fh = await fsp.open(idx.absPath, 'r')
    try {
      const out: string[] = []
      for (const i of indices) {
        if (i < 0 || i >= total) {
          out.push('')
          continue
        }
        const startByte = idx.offsets[i]
        const endByte = i + 1 < total ? idx.offsets[i + 1] : idx.size
        const len = endByte - startByte
        const buf = Buffer.allocUnsafe(len)
        await fh.read(buf, 0, len, startByte)
        let line = buf.toString('utf8')
        // Strip the trailing newline that belongs to this line's span.
        if (line.endsWith('\n')) line = line.slice(0, -1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        out.push(line)
      }
      return out
    } finally {
      await fh.close()
    }
  }

  /** Read just the raw line text for [start, start+count) — used by the AI service. */
  async readLines(
    bundleId: string,
    relPath: string,
    start: number,
    count: number
  ): Promise<string[]> {
    return (await this.getLines(bundleId, relPath, start, count)).lines
  }

  /** Forget all indexes for a bundle (called on bundle close). */
  dropBundle(bundleId: string): void {
    const prefix = `${bundleId}::`
    for (const k of this.indexes.keys()) {
      if (k.startsWith(prefix)) this.indexes.delete(k)
    }
  }
}
