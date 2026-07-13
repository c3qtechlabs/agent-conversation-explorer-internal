import type { ConversationEvent, ConversationSummary } from '../types'

// Builds the plain-text data blocks sent to the local Ollama model. Budgets are
// sized for small local models (~24k chars ≈ 6k tokens).
const MAX_CONTEXT_CHARS = 24_000
const MSG_CHAR_CAP = 500
const ERROR_CHAR_CAP = 500
const MAX_EXEC_LINES = 100
const MAX_ERROR_LINES = 30
const MAX_LIST_LINES = 250

// Same masking policy as server/logger.ts: only the last 4 digits are visible.
export function maskPhone(phone: string): string {
  const trimmed = phone.trim()
  if (trimmed.length <= 4) return trimmed
  return '•••' + trimmed.slice(-4)
}

function stripHtml(text: string): string {
  return text.replace(/<[^>]+>/g, '').trim()
}

function clip(text: string, max: number): string {
  return text.length > max ? text.slice(0, max) + '…' : text
}

function timeOf(iso: string): string {
  const d = new Date(iso)
  if (isNaN(d.getTime())) return iso
  return d.toISOString().slice(11, 19) + 'Z'
}

export function buildConversationContext(
  conversation: ConversationSummary,
  parts: { messages: ConversationEvent[]; execEvents: ConversationEvent[]; errors: ConversationEvent[] }
): string {
  const header = [
    'CONVERSATION',
    `id: ${conversation.conversationId}`,
    `channel: ${conversation.channelId}`,
    conversation.agentName ? `agent: ${conversation.agentName}` : null,
    `outcome: ${conversation.outcome}`,
    `start: ${conversation.startTime}`,
    `end: ${conversation.endTime}`,
    `user messages: ${conversation.messageCount}, bot messages: ${conversation.botMessageCount}, errors: ${conversation.errorCount}`,
    conversation.topics.length ? `topics: ${conversation.topics.join(', ')}` : null,
    conversation.callerPhone ? `caller phone: ${maskPhone(conversation.callerPhone)}` : null,
  ].filter(Boolean).join('\n')

  const transcriptLines = parts.messages.map(e => {
    const who = e.name === 'BotMessageSend' ? 'Bot' : 'User'
    const text = stripHtml(e.customDimensions.text ?? '') || stripHtml(e.customDimensions.speak ?? '') || '(no text)'
    return `[${timeOf(e.timestamp)}] ${who}: ${clip(text, MSG_CHAR_CAP)}`
  })

  const execLines = parts.execEvents.slice(0, MAX_EXEC_LINES).map(e => {
    const topic = e.customDimensions.TopicName || e.customDimensions.topicName || ''
    const kind = e.customDimensions.Kind || ''
    return `[${timeOf(e.timestamp)}] ${e.name}${topic ? ` ${topic}` : ''}${kind ? ` (${kind})` : ''}`
  })
  if (parts.execEvents.length > MAX_EXEC_LINES) {
    execLines.push(`[... ${parts.execEvents.length - MAX_EXEC_LINES} later execution events omitted ...]`)
  }

  const errorLines = parts.errors.slice(0, MAX_ERROR_LINES).map(e => {
    const msg =
      e.customDimensions.ErrorMessage ||
      e.customDimensions.errorMessage ||
      e.customDimensions.message ||
      JSON.stringify(e.customDimensions)
    const topic = e.customDimensions.TopicName || e.customDimensions.topicName || ''
    return `[${timeOf(e.timestamp)}]${topic ? ` topic=${topic}` : ''} ${clip(msg, ERROR_CHAR_CAP)}`
  })
  if (parts.errors.length > MAX_ERROR_LINES) {
    errorLines.push(`[... ${parts.errors.length - MAX_ERROR_LINES} more errors omitted ...]`)
  }

  function assemble(transcript: string[], omitted: number): string {
    const t = omitted > 0
      ? [`[... ${omitted} earlier messages omitted ...]`, ...transcript]
      : transcript
    return [
      header,
      '',
      'TRANSCRIPT',
      t.length ? t.join('\n') : '(no messages)',
      '',
      'EXECUTION PATH',
      execLines.length ? execLines.join('\n') : '(no execution events)',
      '',
      'ERRORS',
      errorLines.length ? errorLines.join('\n') : '(no errors)',
    ].join('\n')
  }

  // Drop transcript lines oldest-first until the context fits the budget —
  // the header and errors are always kept.
  let omitted = 0
  let kept = transcriptLines
  let out = assemble(kept, omitted)
  while (out.length > MAX_CONTEXT_CHARS && kept.length > 0) {
    const over = out.length - MAX_CONTEXT_CHARS
    let dropped = 0
    let chars = 0
    while (dropped < kept.length && chars < over) {
      chars += kept[dropped].length + 1
      dropped++
    }
    kept = kept.slice(dropped)
    omitted += dropped
    out = assemble(kept, omitted)
  }
  return out
}

export function buildListContext(conversations: ConversationSummary[]): string {
  const total = conversations.length

  const outcomes = new Map<string, number>()
  const channels = new Map<string, number>()
  const topicCounts = new Map<string, number>()
  const topicErrorCounts = new Map<string, number>()
  let totalErrors = 0

  for (const c of conversations) {
    outcomes.set(c.outcome, (outcomes.get(c.outcome) ?? 0) + 1)
    channels.set(c.channelId, (channels.get(c.channelId) ?? 0) + 1)
    totalErrors += c.errorCount
    for (const t of c.topics) {
      topicCounts.set(t, (topicCounts.get(t) ?? 0) + 1)
      if (c.hasErrors) topicErrorCounts.set(t, (topicErrorCounts.get(t) ?? 0) + 1)
    }
  }

  const fmtCounts = (m: Map<string, number>, limit = Infinity) =>
    [...m.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([k, v]) => `${k}: ${v}`)
      .join(', ') || '(none)'

  const aggregates = [
    'AGGREGATES (computed over ALL conversations below)',
    `total conversations: ${total}`,
    `outcomes: ${fmtCounts(outcomes)}`,
    `channels: ${fmtCounts(channels)}`,
    `total error events: ${totalErrors}`,
    `top topics by conversation count: ${fmtCounts(topicCounts, 15)}`,
    `top topics by errored-conversation count: ${fmtCounts(topicErrorCounts, 15)}`,
  ].join('\n')

  const lines: string[] = []
  let used = aggregates.length + 20
  let shown = 0
  for (const c of conversations) {
    if (shown >= MAX_LIST_LINES) break
    const line = [
      `id=${c.conversationId}`,
      `start=${c.startTime}`,
      `outcome=${c.outcome}`,
      `msgs=${c.messageCount}`,
      `errors=${c.errorCount}`,
      `channel=${c.channelId}`,
      c.agentName ? `agent=${c.agentName}` : null,
      c.topics.length ? `topics=${c.topics.join(',')}` : null,
      c.callerPhone ? `phone=${maskPhone(c.callerPhone)}` : null,
    ].filter(Boolean).join(' ')
    if (used + line.length + 1 > MAX_CONTEXT_CHARS) break
    lines.push(line)
    used += line.length + 1
    shown++
  }
  if (shown < total) {
    lines.push(`[showing first ${shown} of ${total} — aggregates above cover ALL conversations]`)
  }

  return [aggregates, '', 'CONVERSATIONS', lines.join('\n')].join('\n')
}
