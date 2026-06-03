import { contextBridge, ipcRenderer } from 'electron'
import { Channels } from '@shared/types'
import type {
  AnalysisDelta,
  AnalysisDone,
  AnalysisRequest,
  Api,
  AuthProvider,
  ChatRequest,
  IndexProgress,
  LineRangeRequest,
  LinesAtRequest,
  SearchRequest,
  TimeSeriesRequest
} from '@shared/types'

/** Subscribe to a renderer-bound event channel; returns an unsubscribe fn. */
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const listener = (_event: unknown, payload: T): void => cb(payload)
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

/**
 * The single privileged surface exposed to the renderer. Each method is a thin
 * wrapper over an IPC channel; no Node or filesystem capability leaks across.
 */
const api: Api = {
  ping: () => ipcRenderer.invoke(Channels.ping),
  getVersions: () => ipcRenderer.invoke(Channels.getVersions),

  openBundle: () => ipcRenderer.invoke(Channels.openBundle),
  openBundlePath: (zipPath: string) => ipcRenderer.invoke(Channels.openBundlePath, zipPath),

  getFileMeta: (bundleId, relPath) =>
    ipcRenderer.invoke(Channels.getFileMeta, bundleId, relPath),
  getLines: (req: LineRangeRequest) => ipcRenderer.invoke(Channels.getLines, req),
  onIndexProgress: (cb: (p: IndexProgress) => void) =>
    subscribe(Channels.indexProgress, cb),

  searchFile: (req: SearchRequest) => ipcRenderer.invoke(Channels.searchFile, req),
  getLinesAt: (req: LinesAtRequest) => ipcRenderer.invoke(Channels.getLinesAt, req),
  getCategories: (bundleId: string, relPath: string) =>
    ipcRenderer.invoke(Channels.getCategories, bundleId, relPath),
  getDuplicateRuns: (bundleId: string, relPath: string) =>
    ipcRenderer.invoke(Channels.getDuplicateRuns, bundleId, relPath),
  getTimeSeries: (req: TimeSeriesRequest) => ipcRenderer.invoke(Channels.getTimeSeries, req),
  getEvents: (req: TimeSeriesRequest) => ipcRenderer.invoke(Channels.getEvents, req),

  getClaudeSettings: () => ipcRenderer.invoke(Channels.getClaudeSettings),
  setApiKey: (key: string) => ipcRenderer.invoke(Channels.setApiKey, key),
  setModel: (model: string) => ipcRenderer.invoke(Channels.setModel, model),
  setProvider: (provider: AuthProvider) => ipcRenderer.invoke(Channels.setProvider, provider),
  checkSubscription: () => ipcRenderer.invoke(Channels.checkSubscription),
  startAnalysis: (req: AnalysisRequest) => ipcRenderer.invoke(Channels.startAnalysis, req),
  startChat: (req: ChatRequest) => ipcRenderer.invoke(Channels.startChat, req),
  onAnalysisDelta: (cb: (d: AnalysisDelta) => void) =>
    subscribe(Channels.analysisDelta, cb),
  onAnalysisDone: (cb: (d: AnalysisDone) => void) => subscribe(Channels.analysisDone, cb)
}

contextBridge.exposeInMainWorld('api', api)
