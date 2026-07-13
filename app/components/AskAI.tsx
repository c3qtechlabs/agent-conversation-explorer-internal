import { useEffect, useRef, useState } from 'react'
import { askAiStream } from '../api'
import type { AiChatTurn } from '../types'
import { logUserAction, logWarn } from '../utils/logger'

interface Props {
  scope: 'conversation' | 'list'
  buildContext: () => string // called fresh at send time so answers follow live data
  placeholder: string
  emptyHint: string
  disabledReason?: string
}

const MAX_HISTORY_TURNS = 12

export default function AskAI({ scope, buildContext, placeholder, emptyHint, disabledReason }: Props) {
  const [turns, setTurns] = useState<AiChatTurn[]>([])
  const [input, setInput] = useState('')
  const [streaming, setStreaming] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const messagesRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])

  useEffect(() => {
    const el = messagesRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [turns])

  async function handleSend() {
    const question = input.trim()
    if (!question || streaming || disabledReason) return
    logUserAction('AskAI', 'question.sent', { scope, historyTurns: turns.length })
    const history = turns.slice(-MAX_HISTORY_TURNS)
    setTurns(t => [...t, { role: 'user', content: question }, { role: 'assistant', content: '' }])
    setInput('')
    setError(null)
    setStreaming(true)
    const ctrl = new AbortController()
    abortRef.current = ctrl
    try {
      await askAiStream(
        { question, context: buildContext(), history, scope },
        token => setTurns(t => {
          const next = [...t]
          const last = next[next.length - 1]
          next[next.length - 1] = { ...last, content: last.content + token }
          return next
        }),
        ctrl.signal,
      )
    } catch (err) {
      const message = (err as Error).message
      logWarn('AskAI', 'ask.failed', { scope, message })
      setError(message) // partial answer text stays in place
    } finally {
      setStreaming(false)
      abortRef.current = null
    }
  }

  function handleStop() {
    logUserAction('AskAI', 'stream.stopped', { scope })
    abortRef.current?.abort()
  }

  function handleKeyDown(e: React.KeyboardEvent) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void handleSend()
    }
  }

  const showSettingsHint = error != null && /ollama|model|configur/i.test(error)

  return (
    <div className="ask-ai">
      <div className="ask-ai-messages" ref={messagesRef} role="log" aria-label="Ask AI conversation" aria-live="polite">
        {turns.length === 0 && <div className="ask-ai-empty">{emptyHint}</div>}
        {turns.map((t, i) => {
          const isLast = i === turns.length - 1
          const isStreamingBubble = streaming && isLast && t.role === 'assistant'
          if (t.role === 'assistant' && !t.content && !isStreamingBubble) return null
          return (
            <div key={i} className={`ai-msg ${t.role}`}>
              {t.content}
              {isStreamingBubble && <span className="ai-cursor" aria-hidden="true" />}
            </div>
          )
        })}
        {error && (
          <div className="config-error ask-ai-error" role="alert">
            {error}
            {showSettingsHint && <span className="config-hint"> Configure Ollama in Settings → AI.</span>}
          </div>
        )}
      </div>
      <div className="ask-ai-input-row">
        <textarea
          className="config-textarea ask-ai-textarea"
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={disabledReason ?? placeholder}
          disabled={Boolean(disabledReason)}
          rows={2}
          aria-label="Ask AI question"
        />
        {streaming ? (
          <button className="auth-btn secondary" onClick={handleStop}>Stop</button>
        ) : (
          <button
            className="config-save-btn"
            onClick={() => void handleSend()}
            disabled={!input.trim() || Boolean(disabledReason)}
          >Send</button>
        )}
      </div>
    </div>
  )
}
