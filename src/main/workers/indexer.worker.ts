import { createReadStream } from 'fs'
import { parentPort, workerData } from 'worker_threads'

/**
 * Streams a file once and records the byte offset at which each line starts.
 * Runs in a worker_thread so indexing a 100 MB log never blocks the main
 * (IPC/UI) thread. Posts periodic progress, then transfers the finished
 * offset array back to the parent as a Float64Array buffer.
 *
 * Line semantics: offsets[i] is the byte position of the first byte of line i.
 * A line runs up to (but not including) the next offset, or EOF for the last.
 * Trailing \r / \n are stripped by the reader on the main side.
 */

interface WorkerInput {
  filePath: string
  /** Emit a progress message roughly every this many bytes. */
  progressEveryBytes: number
}

const { filePath, progressEveryBytes } = workerData as WorkerInput
const port = parentPort
if (!port) throw new Error('indexer.worker must run as a worker_thread')

const NEWLINE = 0x0a // \n

// Grows as needed; Float64 holds offsets well beyond any realistic log size.
let offsets = new Float64Array(1 << 16)
let lineCount = 0

function push(offset: number): void {
  if (lineCount >= offsets.length) {
    const grown = new Float64Array(offsets.length * 2)
    grown.set(offsets)
    offsets = grown
  }
  offsets[lineCount++] = offset
}

let bytesRead = 0
let lastProgressAt = 0
let pendingLineStart = 0 // byte offset where the next line begins
let sawAnyByte = false

const stream = createReadStream(filePath)

stream.on('data', (data: string | Buffer) => {
  // The stream has no encoding set, so chunks are always Buffers.
  const chunk = data as Buffer
  // The first byte of the file starts line 0.
  if (!sawAnyByte) {
    push(0)
    sawAnyByte = true
    pendingLineStart = 0
  }
  for (let i = 0; i < chunk.length; i++) {
    if (chunk[i] === NEWLINE) {
      const nextLineStart = bytesRead + i + 1
      pendingLineStart = nextLineStart
      // Record the start of the next line, unless it's exactly EOF (handled below).
      push(nextLineStart)
    }
  }
  bytesRead += chunk.length

  if (bytesRead - lastProgressAt >= progressEveryBytes) {
    lastProgressAt = bytesRead
    port.postMessage({ type: 'progress', linesIndexed: lineCount, bytesRead })
  }
})

stream.on('error', (err: Error) => {
  port.postMessage({ type: 'error', message: err.message })
})

stream.on('end', () => {
  // If the file ends without a trailing newline, the final pushed offset may
  // point at EOF (an empty trailing line). Trim that phantom line so the count
  // matches the visible lines.
  if (lineCount > 0 && offsets[lineCount - 1] === bytesRead && bytesRead === pendingLineStart) {
    lineCount--
  }
  const out = offsets.slice(0, lineCount)
  port.postMessage(
    { type: 'done', offsets: out.buffer, lineCount, size: bytesRead },
    [out.buffer]
  )
})
