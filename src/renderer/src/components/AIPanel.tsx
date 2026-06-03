import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { AuthProvider, ChatMessage, ChatScope, SubscriptionStatus } from '@shared/types'
import { useStore } from '../store'
import './AIPanel.css'

interface AIPanelProps {
  bundleId: string | null
  relPath: string | null
  selection: { startLine: number; endLine: number } | null
}

const MODELS = ['claude-sonnet-4-6', 'claude-opus-4-8', 'claude-haiku-4-5']

const SCOPES: { value: ChatScope; label: string }[] = [
  { value: 'file', label: 'Entire file' },
  { value: 'filtered', label: 'Filtered results' },
  { value: 'selection', label: 'Selection' },
  { value: 'bundle', label: 'All loaded files' }
]

function AIPanel({ bundleId, relPath, selection }: AIPanelProps): JSX.Element {
  const search = useStore((s) => s.search)
  const [scope, setScope] = useState<ChatScope>('file')
  const [webSearch, setWebSearch] = useState(false)
  const [model, setModel] = useState<string>(MODELS[0])
  const [provider, setProviderState] = useState<AuthProvider>('apiKey')
  const [hasApiKey, setHasApiKey] = useState(false)
  const [keyInput, setKeyInput] = useState('')
  const [savingKey, setSavingKey] = useState(false)
  const [subStatus, setSubStatus] = useState<SubscriptionStatus | null>(null)
  const [checkingSub, setCheckingSub] = useState(false)

  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [contextSummary, setContextSummary] = useState<string | null>(null)

  const activeIdRef = useRef<string | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Load settings once on mount.
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const s = await window.api.getClaudeSettings()
        if (cancelled) return
        setModel(s.model)
        setHasApiKey(s.hasApiKey)
        setProviderState(s.provider)
        if (s.provider === 'subscription') {
          const status = await window.api.checkSubscription()
          if (!cancelled) setSubStatus(status)
        }
      } catch {
        /* leave defaults */
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  // Reset the conversation when the open file changes.
  useEffect(() => {
    setMessages([])
    setError(null)
    setContextSummary(null)
    setInput('')
    activeIdRef.current = null
  }, [relPath])

  // Stream deltas into the trailing assistant message.
  useEffect(() => {
    const offDelta = window.api.onAnalysisDelta((d) => {
      if (d.id !== activeIdRef.current) return
      setMessages((prev) => {
        if (prev.length === 0) return prev
        const next = prev.slice()
        const last = next[next.length - 1]
        if (last.role === 'assistant') {
          next[next.length - 1] = { ...last, content: last.content + d.text }
        }
        return next
      })
    })
    const offDone = window.api.onAnalysisDone((d) => {
      if (d.id !== activeIdRef.current) return
      setRunning(false)
      activeIdRef.current = null
      if (d.error) setError(d.error)
    })
    return () => {
      offDelta()
      offDone()
    }
  }, [])

  // Keep the latest message in view.
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight
  }, [messages])

  async function saveKey(): Promise<void> {
    setSavingKey(true)
    try {
      const s = await window.api.setApiKey(keyInput)
      setHasApiKey(s.hasApiKey)
      setModel(s.model)
      setKeyInput('')
    } finally {
      setSavingKey(false)
    }
  }

  async function changeProvider(next: AuthProvider): Promise<void> {
    setProviderState(next)
    try {
      await window.api.setProvider(next)
    } catch {
      /* non-fatal */
    }
    if (next === 'subscription' && !subStatus) void recheckSubscription()
  }

  async function recheckSubscription(): Promise<void> {
    setCheckingSub(true)
    try {
      setSubStatus(await window.api.checkSubscription())
    } finally {
      setCheckingSub(false)
    }
  }

  async function changeModel(next: string): Promise<void> {
    setModel(next)
    try {
      await window.api.setModel(next)
    } catch {
      /* non-fatal */
    }
  }

  async function send(text: string): Promise<void> {
    const trimmed = text.trim()
    if (!trimmed || !bundleId || !relPath || running) return
    setError(null)
    const history = [...messages, { role: 'user' as const, content: trimmed }]
    // Append the user turn plus an empty assistant turn to stream into.
    setMessages([...history, { role: 'assistant', content: '' }])
    setInput('')
    setRunning(true)
    try {
      // 'selection' scope needs a selection; fall back to whole file otherwise.
      const effectiveScope: ChatScope = scope === 'selection' && !selection ? 'file' : scope
      const started = await window.api.startChat({
        bundleId,
        relPath,
        messages: history,
        selection,
        scope: effectiveScope,
        webSearch,
        text: search.text,
        regex: search.regex,
        caseInsensitive: search.caseInsensitive,
        levels: search.levels,
        process: search.process,
        categories: search.categories
      })
      activeIdRef.current = started.id
      setContextSummary(started.contextSummary)
    } catch (err) {
      setRunning(false)
      setError(err instanceof Error ? err.message : String(err))
    }
  }

  const canChat = Boolean(bundleId && relPath) && !running
  const canAnalyze = canChat && Boolean(selection)

  return (
    <div className="ai-panel">
      <div className="ai-controls">
        <div className="ai-settings">
          <div className="ai-field">
            <span>Auth</span>
            <div className="ai-provider-toggle">
              <button
                type="button"
                className={provider === 'apiKey' ? 'on' : ''}
                onClick={() => void changeProvider('apiKey')}
              >
                API key
              </button>
              <button
                type="button"
                className={provider === 'subscription' ? 'on' : ''}
                onClick={() => void changeProvider('subscription')}
              >
                Subscription
              </button>
            </div>
          </div>

          <label className="ai-field">
            <span>Model</span>
            <select value={model} onChange={(e) => void changeModel(e.target.value)}>
              {MODELS.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          {provider === 'apiKey' ? (
            <label className="ai-field ai-field-key">
              <span>
                API key{' '}
                <em className={hasApiKey ? 'ai-key-set' : 'ai-key-unset'}>
                  {hasApiKey ? 'key set' : 'no key'}
                </em>
              </span>
              <div className="ai-key-row">
                <input
                  type="password"
                  placeholder={hasApiKey ? '•••••••• (replace)' : 'sk-ant-…'}
                  value={keyInput}
                  onChange={(e) => setKeyInput(e.target.value)}
                />
                <button
                  type="button"
                  disabled={savingKey || keyInput.trim().length === 0}
                  onClick={() => void saveKey()}
                >
                  Save
                </button>
              </div>
            </label>
          ) : (
            <div className="ai-field">
              <span>
                Claude CLI{' '}
                <em className={subStatus?.available ? 'ai-key-set' : 'ai-key-unset'}>
                  {checkingSub
                    ? 'checking…'
                    : subStatus
                      ? subStatus.available
                        ? 'detected'
                        : 'not found'
                      : 'unknown'}
                </em>
              </span>
              <div className="ai-sub-detail">{subStatus?.detail}</div>
              <button
                type="button"
                className="ai-sub-recheck"
                disabled={checkingSub}
                onClick={() => void recheckSubscription()}
              >
                Re-check
              </button>
              <p className="ai-hint ai-sub-hint">
                Uses your Claude subscription via the local CLI. Run{' '}
                <code>claude /login</code> in a terminal first; usage counts against your plan.
              </p>
            </div>
          )}
        </div>

        <div className="ai-settings">
          <label className="ai-field">
            <span>Context scope</span>
            <select value={scope} onChange={(e) => setScope(e.target.value as ChatScope)}>
              {SCOPES.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="ai-checkrow" title="Let Claude search the web for external references">
            <input
              type="checkbox"
              checked={webSearch}
              onChange={(e) => setWebSearch(e.target.checked)}
            />
            Web search
          </label>
          <label className="ai-checkrow ai-disabled" title="Semantic/RAG search — index in development">
            <input type="checkbox" checked={false} disabled />
            RAG search <em>(coming soon)</em>
          </label>
          <p className="ai-hint">
            Claude reads the logs with tools (search/read/list) within the chosen scope.
          </p>
        </div>

        <div className="ai-actions">
          <button
            type="button"
            disabled={!canAnalyze}
            title={selection ? undefined : 'Select log lines first'}
            onClick={() => void send('Explain the selected log line(s) in detail.')}
          >
            Explain selection
          </button>
          <button
            type="button"
            disabled={!canAnalyze}
            title={selection ? undefined : 'Select log lines first'}
            onClick={() =>
              void send(
                'Trace this issue starting from the selected line(s): reconstruct the sequence of events and the most likely root cause.'
              )
            }
          >
            Trace this issue
          </button>
        </div>

        {messages.length > 0 && (
          <button className="ai-clear" type="button" onClick={() => setMessages([])}>
            Clear conversation
          </button>
        )}
        {contextSummary && <p className="ai-context">{contextSummary}</p>}
        {!selection && <p className="ai-hint">Tip: select log lines to give Claude exact context.</p>}
      </div>

      <div className="ai-chat">
        <div className="ai-messages" ref={scrollRef}>
          {messages.length === 0 && !error && (
            <p className="ai-hint ai-result-empty">
              Ask Claude about <code>{relPath ?? 'the open file'}</code>, or select lines and use a
              quick action.
            </p>
          )}
          {messages.map((m, i) => {
            const streaming = running && i === messages.length - 1
            return (
              <div key={i} className={`ai-msg ai-msg-${m.role}`}>
                <div className="ai-msg-role">{m.role === 'user' ? 'You' : 'Claude'}</div>
                <div className="ai-msg-body">
                  {m.role === 'assistant' ? (
                    <div className="ai-md">
                      <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                      {streaming && <span className="ai-cursor">▍</span>}
                    </div>
                  ) : (
                    <span className="ai-user-text">{m.content}</span>
                  )}
                </div>
              </div>
            )
          })}
          {error && <p className="ai-error">{error}</p>}
        </div>

        <div className="ai-input-row">
          <textarea
            className="ai-input"
            placeholder={
              provider === 'apiKey' && !hasApiKey
                ? 'Set an API key to chat'
                : 'Ask about this file… (Enter to send, Shift+Enter for newline)'
            }
            value={input}
            disabled={!canChat}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void send(input)
              }
            }}
          />
          <button
            className="ai-send"
            type="button"
            disabled={!canChat || input.trim().length === 0}
            onClick={() => void send(input)}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  )
}

export default AIPanel
