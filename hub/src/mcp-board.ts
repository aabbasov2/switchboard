// Agent-facing board snapshot, shared by production and MCP tests.

import { sanitizeRepo } from './http/board.ts'
import type { FastPathLatency, HubState } from './types.ts'

/** Read-only, deterministic projection in O(tasks + leases + sessions + contracts). */
export function boardSnapshot(state: HubState, fastPath: FastPathLatency) {
  const tasks = Object.values(state.tasks)
  // Match the returned scopes, including held records awaiting the expiry sweep.
  const heldScopes = Object.values(state.leases)
    .filter((l) => l.status === 'held')
    .map((l) => ({ paths: l.paths, sessionId: l.sessionId, expiresAt: l.expiresAt }))
  const referencedSessions = new Set(heldScopes.map((l) => l.sessionId))
  for (const task of tasks) {
    if (task.claimedBy !== null) referencedSessions.add(task.claimedBy)
  }

  return {
    rev: state.rev,
    // Same redaction as the SSE stream: `repo.remote` is a push credential in the
    // documented deployment (§6), and this snapshot is JSON-stringified whole into
    // every agent's context — and from there into model-provider transcripts.
    repo: sanitizeRepo(state.repo),
    buildStatus: state.buildStatus,
    tasks,
    sessions: Object.values(state.sessions)
      .filter((s) => s.status !== 'gone' || referencedSessions.has(s.id))
      .map((s) => ({
        id: s.id,
        humanName: s.humanName,
        machine: s.machine,
        status: s.status,
        intent: s.lastPrompt,
        currentTaskId: s.currentTaskId,
        behindLive: s.sync.behindLive,
      })),
    heldScopes,
    contracts: Object.values(state.contracts).map((c) => ({
      name: c.name,
      kind: c.kind,
      lifecycle: c.lifecycle,
      version: c.version,
    })),
    // The spec's sub-50ms fast-path claim, measured: hub-side decision milliseconds.
    fastPath,
  }
}
