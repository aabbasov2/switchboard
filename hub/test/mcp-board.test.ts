import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boardSnapshot } from '../src/mcp-board.ts'
import { emptyState } from '../src/state.ts'
import { createSessionIdentity } from '../src/identity.ts'
import type { Session, ScopeLease, Task } from '../src/types.ts'

function fixture() {
  const state = emptyState({
    name: 'demo',
    remote: 'https://push-user:push-secret@example.com/demo.git',
    baseBranch: 'main',
    liveBranch: 'switchboard/live',
  })
  for (const [id, status] of Object.entries({
    active: 'active',
    idle: 'idle',
    stale: 'stale',
    held: 'gone',
    claimed: 'gone',
    finished: 'gone',
    departed: 'gone',
    released: 'gone',
    expired: 'gone',
    deferred: 'gone',
  }) as [string, Session['status']][]) {
    state.sessions[id] = {
      id,
      status,
      humanId: id,
      humanName: `Human ${id}`,
      machine: 'laptop',
      cloneId: `clone-${id}`,
      agentKind: 'codex',
      lastSeen: 100,
      lastPrompt: `Intent ${id}`,
      currentTaskId: null,
      color: '#fff',
      keyBinding: { epoch: 1, tokenFp: `fingerprint-${id}` },
      branchClaim: { held: ['switchboard/private'] },
      sync: { workBranch: 'switchboard/work', baseSha: 'abc1234', behindLive: 3, lastPullAt: 100, lastPullOk: true },
      health: { state: 'working' },
    }
  }
  for (const [sessionId, status] of [
    ['held', 'held'],
    ['released', 'released'],
    ['expired', 'expired'],
    ['deferred', 'deferred'],
  ] as const) {
    state.leases[sessionId] = {
      id: sessionId,
      sessionId,
      status,
      humanId: sessionId,
      taskId: null,
      paths: [`src/${sessionId}.ts`],
      grantedAt: 100,
      expiresAt: 200,
      intent: 'Work',
      editCount: 1,
      deferredEdits: [],
    } satisfies ScopeLease
  }
  for (const [id, claimedBy, status] of [
    ['working', 'claimed', 'in_progress'],
    ['done', 'finished', 'done'],
    ['open', null, 'open'],
  ] as const) {
    state.tasks[id] = {
      id,
      claimedBy,
      status,
      title: id,
      area: 'backend',
      suggestedPaths: [],
      dependsOn: [],
    } satisfies Task
  }
  state.contracts.api = {
    id: 'api',
    name: '/api',
    kind: 'http_route',
    definedIn: 'api.ts',
    consumedBy: [],
    version: 2,
    lastChangedBy: 'departed',
    lifecycle: 'implemented',
    parties: ['departed'],
  }
  state.machineTokens['machine-secret'] = {
    token: 'machine-secret',
    machine: 'laptop',
    cloneId: 'clone-active',
    createdAt: 100,
  }
  state.rev = 42
  state.buildStatus = 'passing'
  return state
}

const snapshotOf = (state: ReturnType<typeof fixture>) => boardSnapshot(state, state.hubHealth.fastPath)

test('held scopes and all claimed tasks, including finished tasks, resolve to listed session IDs', () => {
  const snapshot = snapshotOf(fixture())
  const ids = new Set(snapshot.sessions.map((s) => s.id))
  for (const scope of snapshot.heldScopes) assert.ok(ids.has(scope.sessionId))
  for (const task of snapshot.tasks) {
    if (task.claimedBy !== null) assert.ok(ids.has(task.claimedBy), task.id)
  }
  assert.deepEqual(
    snapshot.sessions.filter((s) => s.status === 'gone').map((s) => s.id),
    ['held', 'claimed', 'finished'],
  )
  assert.deepEqual(
    snapshot.tasks.map((t) => t.id),
    ['working', 'done', 'open'],
  )
  assert.equal(snapshot.tasks.find((t) => t.id === 'open')?.claimedBy, null)
})

test('non-gone sessions remain and unreferenced gone sessions with only ended or deferred leases disappear', () => {
  const snapshot = snapshotOf(fixture())
  assert.deepEqual(
    snapshot.sessions.map((s) => s.id),
    ['active', 'idle', 'stale', 'held', 'claimed', 'finished'],
  )
  assert.deepEqual(snapshot.heldScopes, [{ paths: ['src/held.ts'], sessionId: 'held', expiresAt: 200 }])
})

test('snapshot preserves public fields, metadata and ordering without mutating state', () => {
  const state = fixture()
  const before = JSON.stringify(state)
  function freeze(value: unknown): void {
    if (value === null || typeof value !== 'object') return
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  freeze(state)
  const snapshot = snapshotOf(state)
  assert.deepEqual(snapshot, snapshotOf(state))
  assert.equal(JSON.stringify(state), before)
  assert.deepEqual(snapshot.sessions[0], {
    id: 'active',
    humanName: 'Human active',
    machine: 'laptop',
    status: 'active',
    intent: 'Intent active',
    currentTaskId: null,
    behindLive: 3,
  })
  assert.equal(snapshot.rev, 42)
  assert.equal(snapshot.buildStatus, 'passing')
  assert.deepEqual(snapshot.tasks, Object.values(state.tasks))
  assert.deepEqual(snapshot.contracts, [{ name: '/api', kind: 'http_route', lifecycle: 'implemented', version: 2 }])
  assert.deepEqual(snapshot.fastPath, state.hubHealth.fastPath)
  assert.deepEqual(snapshot.repo, { name: 'demo', baseBranch: 'main', liveBranch: 'switchboard/live' })
})

test('explicit projection and existing repo sanitization exclude credentials and private session fields', () => {
  const state = fixture()
  const identity = createSessionIdentity('signing-secret', (id) => state.sessions[id]?.keyBinding ?? null)
  const key = identity.keyFor('active')
  assert.ok(key)
  Object.assign(state.sessions.active!, { sessionKey: key, unexpectedSecret: 'future-secret' })
  const snapshot = snapshotOf(state)
  const serialized = JSON.stringify(snapshot)
  for (const secret of [
    key,
    'signing-secret',
    'sessionKey',
    'keyBinding',
    'tokenFp',
    'fingerprint-',
    'branchClaim',
    'machineTokens',
    'machine-secret',
    'push-user',
    'push-secret',
    'remote',
    'future-secret',
  ]) {
    assert.ok(!serialized.includes(secret), `${secret} reached the snapshot`)
  }
})

test('an empty state has no invented sessions or references', () => {
  const state = emptyState({ name: 'empty', remote: '', baseBranch: 'main', liveBranch: 'switchboard/live' })
  const snapshot = snapshotOf(state)
  assert.deepEqual(snapshot.sessions, [])
  assert.deepEqual(snapshot.tasks, [])
  assert.deepEqual(snapshot.heldScopes, [])
  assert.deepEqual(snapshot.contracts, [])
})
