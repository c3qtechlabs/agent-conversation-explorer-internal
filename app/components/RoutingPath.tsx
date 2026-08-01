import type { RoutingEvent } from '../types'
import { InfoTooltip } from './ExecutionPath'

interface Props {
  events: RoutingEvent[]
  useUtc?: boolean
}

type StageTone = 'success' | 'error' | 'warning' | 'neutral'

interface RoutingRow {
  key: string
  ts: string
  stage: string
  outcome: string
  tone: StageTone
  agentId?: string
  queueId?: string
}

// Direct subscenario -> stage label, mirroring the "Row model" documented in Microsoft's
// bullseye-routing sample query (Conversation diagnostics sample queries article).
const STAGE_LABELS: Record<string, string> = {
  TransferToQueue: 'Transfer to queue',
  TransferAssignment: 'Transfer - new assignment',
  TransferToExternalInitiated: 'Transfer to external',
  SupervisorInitiatedTransfer: 'Supervisor transfer',
  QueueConsult: 'Consult to queue',
  ConsultToCSRInitiated: 'Consult to agent',
  ConsultToExternalInitiated: 'Consult to external',
  CancelQueueConsult: 'Consult cancelled',
  SupervisorAssignedToCSR: 'Supervisor assigned to agent',
  SupervisorAssignedToQueue: 'Supervisor assigned to queue',
  CopilotAgentEscalationToCSR: 'Bot escalated to agent',
  Voicemail: 'Voicemail',
  CallbackRequested: 'Callback',
}

const TERMINAL_SUBSCENARIOS = new Set(['CSRAccepted', 'CSRRejected', 'CSRNotificationTimeout'])

const STAGE_INFO: Record<string, string> = {
  'Ring expansion': 'The eligible agent pool widened to a new bullseye ring level because no agent in the current pool was available yet.',
  'Assignment': 'An agent was offered this conversation. The outcome shows whether they accepted, rejected, or the offer timed out with no response.',
  'Fallback': 'All bullseye ring levels were exhausted with no successful assignment, so the fallback routing behavior (retry / any queue member) was triggered.',
  'Overflow': 'The conversation was routed elsewhere because an overflow condition (e.g. queue too full, wait time exceeded) was triggered.',
}

function field(cd: Record<string, string>, key: string): string {
  return cd[key] ?? ''
}

function parseJsonField(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {}
  try {
    const v = JSON.parse(raw)
    return typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function buildTimeline(events: RoutingEvent[]): RoutingRow[] {
  const rows: RoutingRow[] = []
  const consumed = new Set<number>()

  events.forEach((e, i) => {
    if (consumed.has(i)) return
    const cd = e.customDimensions
    const sub = e.subscenario

    if (sub === 'CSRAssignment') {
      const status = parseJsonField(cd['omnichannel.assignment.status'])
      const isAssigned = String(status.IsAgentAssigned).toLowerCase() === 'true'

      if (!isAssigned) {
        const workItem = parseJsonField(cd['omnichannel.work_item.details'])
        const assignReason = String(workItem.AssignReason ?? '')
        const lvl = workItem.RingLevel != null ? Number(workItem.RingLevel) : (assignReason === 'InitChat' ? 0 : null)
        rows.push({
          key: `${i}`, ts: e.timestamp, stage: 'Ring expansion', tone: 'neutral',
          outcome: lvl === 0 || lvl === null ? 'No agent available in initial pool' : `No agent available — pool expanded to level ${lvl}`,
        })
        return
      }

      const agentDetails = status.AgentDetails as Record<string, unknown> | undefined
      const agentId = field(cd, 'omnichannel.target_agent.id') || String(agentDetails?.AgentId ?? '')

      let outcome = 'assigned (active)'
      let tone: StageTone = 'neutral'
      for (let j = i + 1; j < events.length; j++) {
        if (consumed.has(j)) continue
        const other = events[j]
        if (!TERMINAL_SUBSCENARIOS.has(other.subscenario)) continue
        const otherAgent = field(other.customDimensions, 'omnichannel.target_agent.id')
        if (agentId && otherAgent && otherAgent !== agentId) continue
        consumed.add(j)
        if (other.subscenario === 'CSRAccepted') { outcome = 'accepted'; tone = 'success' }
        else if (other.subscenario === 'CSRRejected') { outcome = 'rejected'; tone = 'error' }
        else { outcome = 'no response (timed out)'; tone = 'warning' }
        break
      }

      rows.push({
        key: `${i}`, ts: e.timestamp, stage: 'Assignment', tone, agentId,
        outcome: `Offered to ${agentId || '(unknown agent)'} → ${outcome}`,
      })
      return
    }

    if (sub === 'PlaybookExecuted' && field(cd, 'omnichannel.action') === 'FallbackTriggered') {
      const info = parseJsonField(cd['omnichannel.additional_info'])
      rows.push({
        key: `${i}`, ts: e.timestamp, stage: 'Fallback', tone: 'warning',
        outcome: `All ring levels exhausted — ${String(info.FallbackType ?? 'fallback triggered')}`,
      })
      return
    }

    if (sub === 'RouteToQueue') {
      const additionalInfoRaw = cd['omnichannel.additional_info'] ?? ''
      if (additionalInfoRaw.includes('OverflowTrigger')) {
        const info = parseJsonField(additionalInfoRaw)
        rows.push({
          key: `${i}`, ts: e.timestamp, stage: 'Overflow', tone: 'warning',
          outcome: `Overflow: ${String(info.OverflowTrigger ?? '?')} → ${String(info.OverflowAction ?? '?')}`,
          queueId: field(cd, 'omnichannel.target_queue.id') || undefined,
        })
        return
      }
      const result = parseJsonField(cd['omnichannel.result'])
      const queueName = String(result.DisplayName ?? '')
      rows.push({
        key: `${i}`, ts: e.timestamp, stage: 'Routed to queue', tone: 'neutral',
        outcome: queueName ? `Routed to ${queueName}` : (field(cd, 'omnichannel.description') || 'Routed to queue'),
        queueId: field(cd, 'omnichannel.target_queue.id') || undefined,
      })
      return
    }

    if (sub in STAGE_LABELS) {
      rows.push({
        key: `${i}`, ts: e.timestamp, stage: STAGE_LABELS[sub], tone: 'neutral',
        outcome: field(cd, 'omnichannel.description') || STAGE_LABELS[sub],
        agentId: field(cd, 'omnichannel.target_agent.id') || undefined,
        queueId: field(cd, 'omnichannel.target_queue.id') || undefined,
      })
      return
    }

    if (TERMINAL_SUBSCENARIOS.has(sub)) {
      // No preceding CSRAssignment row claimed this outcome — show it standalone.
      const tone: StageTone = sub === 'CSRAccepted' ? 'success' : sub === 'CSRRejected' ? 'error' : 'warning'
      const label = sub === 'CSRAccepted' ? 'accepted' : sub === 'CSRRejected' ? 'rejected' : 'no response (timed out)'
      rows.push({
        key: `${i}`, ts: e.timestamp, stage: 'Assignment outcome', tone,
        outcome: `Agent ${field(cd, 'omnichannel.target_agent.id') || '(unknown)'} → ${label}`,
      })
    }
  })

  return rows
}

function formatTs(iso: string, useUtc: boolean): string {
  const d = new Date(iso)
  return d.toLocaleTimeString([], {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    timeZone: useUtc ? 'UTC' : undefined,
  })
}

export default function RoutingPath({ events, useUtc = false }: Props) {
  if (events.length === 0) {
    return (
      <div className="empty" style={{ padding: 20 }}>
        No live-agent routing telemetry found for this conversation — this environment may not
        have Omnichannel routing diagnostics enabled, or this conversation stayed bot-only.
      </div>
    )
  }

  const rows = buildTimeline(events)

  return (
    <div className="exec-path routing-path">
      <div className="routing-timeline">
        {rows.map(r => (
          <div key={r.key} className={`related-event-row routing-row routing-${r.tone}`}>
            <span className="related-event-name routing-stage">
              {r.stage}
              {STAGE_INFO[r.stage] && (
                <InfoTooltip text={STAGE_INFO[r.stage]} label={`${r.stage}: ${STAGE_INFO[r.stage]}`} anchor="left" />
              )}
            </span>
            <span className="related-event-kv routing-outcome">{r.outcome}</span>
            <span className="related-event-kv routing-ts">{formatTs(r.ts, useUtc)}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
