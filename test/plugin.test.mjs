import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  apply,
  DELETE_ROUTE,
  deleteArchivedSessions,
  deleteSessionById,
  encodeSegment,
} from '../index.js'

const COLD_1 = 'session-00000000-0000-0000-0000-000000000001'
const COLD_2 = 'session-00000000-0000-0000-0000-000000000002'
const LIVE_1 = 'session-00000000-0000-0000-0000-000000000003'
const COLD_3 = 'session-00000000-0000-0000-0000-000000000004'

async function exists(path) {
  try {
    await stat(path)
    return true
  } catch {
    return false
  }
}

async function makeContext() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-archive-delete-test-'))
  const home = join(root, 'home')
  const sessionsRoot = join(home, 'sessions')
  const project = join(sessionsRoot, '--demo-project--')
  const cacheDir = join(home, 'storages', 'session_projcache', 'sessions')
  await mkdir(project, { recursive: true })
  await mkdir(cacheDir, { recursive: true })

  for (const [id, live] of [[COLD_1, false], [COLD_2, false], [LIVE_1, true], [COLD_3, false]]) {
    const dir = join(project, encodeSegment(id))
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'session.v4.jsonl.zstd'), `data:${id}`)
    await writeFile(join(cacheDir, `${encodeSegment(id)}.json`), JSON.stringify({ id, live }))
  }

  const workspaces = [
    { id: 'ws-1', sessionIds: [COLD_1, LIVE_1], detached: [], async detachSession(id) {
      if (!this.sessionIds.includes(id)) return
      this.detached.push(id)
      this.sessionIds = this.sessionIds.filter(value => value !== id)
    } },
    { id: 'ws-2', sessionIds: [COLD_2, COLD_3], detached: [], async detachSession(id) {
      if (!this.sessionIds.includes(id)) return
      this.detached.push(id)
      this.sessionIds = this.sessionIds.filter(value => value !== id)
    } },
  ]
  const events = []
  const archived = [COLD_1, COLD_2, LIVE_1]
  const liveSession = { id: LIVE_1, header: { id: LIVE_1 } }
  const sessionEntries = new Map([[LIVE_1, {
    id: LIVE_1,
    session: liveSession,
    detach() { sessionEntries.delete(LIVE_1) },
  }]])
  const liveAgent = {
    id: LIVE_1,
    status: 'running',
    canceled: 0,
    cancel() {
      this.canceled += 1
      this.status = 'idle'
    },
    async whenIdle() {},
  }
  const agentEntries = new Map([[LIVE_1, { id: LIVE_1, agent: liveAgent }]])
  let writerClosed = 0
  const writer = { id: LIVE_1, async close() { writerClosed += 1 } }
  const tracker = { writers: new Map([[LIVE_1, writer]]) }
  const agents = {
    get: id => agentEntries.get(id)?.agent,
    store: agentEntries,
    detachEntered(entry) { agentEntries.delete(entry.id) },
  }
  const sessions = {
    get: id => sessionEntries.get(id)?.session,
    store: sessionEntries,
  }
  const registry = {
    get archivedSessionIds() { return archived },
    list: () => workspaces,
    async unarchiveSession(id) {
      const index = archived.indexOf(id)
      if (index >= 0) archived.splice(index, 1)
    },
  }
  const ctx = {
    dshHomePath: (...parts) => join(home, ...parts),
    sessionPersistence: { config: { root: sessionsRoot }, tracker },
    sessions,
    agents,
    workspaceRegistry: registry,
    emit: (event, id) => events.push([event, id]),
  }
  return {
    root, home, sessionsRoot, project, cacheDir, workspaces, archived, events, ctx,
    sessionEntries, agentEntries, liveAgent, getWriterClosed: () => writerClosed,
  }
}

test('encodeSegment keeps safe ids literal and escapes separators', () => {
  assert.equal(encodeSegment(COLD_1), COLD_1)
  assert.equal(encodeSegment('../x'), '..~002Fx')
})

test('preview reports counts without touching files', async () => {
  const fixture = await makeContext()
  try {
    const result = await deleteArchivedSessions(fixture.ctx)
    assert.equal(result.kind, 'success')
    assert.match(result.text, /找到 3 个归档会话/)
    assert.match(result.text, /其中 1 个正在运行/)
    assert.match(result.text, /确认时会先停止/)
    assert.equal(await exists(join(fixture.project, COLD_1, 'session.v4.jsonl.zstd')), true)
    assert.equal(await exists(join(fixture.project, LIVE_1, 'session.v4.jsonl.zstd')), true)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('confirm stops live archived sessions and deletes every archived session', async () => {
  const fixture = await makeContext()
  try {
    const result = await deleteArchivedSessions(fixture.ctx, { confirm: true })
    assert.equal(result.kind, 'success', result.text)
    assert.match(result.text, /已删除 3 个会话目录/)
    assert.match(result.text, /停止运行中会话 1 个/)

    for (const id of [COLD_1, COLD_2, LIVE_1]) {
      await assert.rejects(readFile(join(fixture.project, id, 'session.v4.jsonl.zstd')))
      await assert.rejects(readFile(join(fixture.cacheDir, `${encodeSegment(id)}.json`)))
    }
    assert.deepEqual(fixture.archived, [])
    assert.deepEqual(fixture.workspaces[0].detached, [COLD_1, LIVE_1])
    assert.deepEqual(fixture.workspaces[1].detached, [COLD_2])
    assert.deepEqual(fixture.events, [
      ['api-session/removed', COLD_1],
      ['api-session/removed', COLD_2],
      ['api-session/removed', LIVE_1],
    ])
    assert.equal(fixture.liveAgent.canceled, 1)
    assert.equal(fixture.sessionEntries.has(LIVE_1), false)
    assert.equal(fixture.agentEntries.has(LIVE_1), false)
    assert.ok(fixture.getWriterClosed() >= 1)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deleteSessionById deletes a non-archived cold session', async () => {
  const fixture = await makeContext()
  try {
    const result = await deleteSessionById(fixture.ctx, COLD_3)
    assert.equal(result.ok, true)
    assert.equal(result.deletedDirs, 1)
    assert.equal(result.archived, false)
    await assert.rejects(readFile(join(fixture.project, COLD_3, 'session.v4.jsonl.zstd')))
    await assert.rejects(readFile(join(fixture.cacheDir, `${encodeSegment(COLD_3)}.json`)))
    assert.deepEqual(fixture.workspaces[1].detached, [COLD_3])
    assert.deepEqual(fixture.archived, [COLD_1, COLD_2, LIVE_1])
    assert.deepEqual(fixture.events, [['api-session/removed', COLD_3]])
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('deleteSessionById stops and deletes a live session', async () => {
  const fixture = await makeContext()
  try {
    const result = await deleteSessionById(fixture.ctx, LIVE_1)
    assert.equal(result.ok, true, result.message)
    assert.equal(result.stopped, true)
    assert.equal(result.archived, true)
    await assert.rejects(readFile(join(fixture.project, LIVE_1, 'session.v4.jsonl.zstd')))
    await assert.rejects(readFile(join(fixture.cacheDir, `${encodeSegment(LIVE_1)}.json`)))
    assert.deepEqual(fixture.archived, [COLD_1, COLD_2])
    assert.deepEqual(fixture.workspaces[0].detached, [LIVE_1])
    assert.deepEqual(fixture.events, [['api-session/removed', LIVE_1]])
    assert.equal(fixture.liveAgent.canceled, 1)
    assert.equal(fixture.sessionEntries.has(LIVE_1), false)
    assert.equal(fixture.agentEntries.has(LIVE_1), false)
    assert.ok(fixture.getWriterClosed() >= 1)
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('apply registers the web single-session delete route', async () => {
  const fixture = await makeContext()
  try {
    let route
    let command
    fixture.ctx.effect = fn => fn()
    fixture.ctx.commands = {
      register(definition) {
        command = definition
        return () => {}
      },
    }
    fixture.ctx.inject = (_deps, callback) => {
      callback({
        effect: fn => fn(),
        get(name) {
          if (name !== 'connection') return undefined
          return {
            fetch: {
              register(value) {
                route = value
                return () => {}
              },
            },
          }
        },
      })
    }
    apply(fixture.ctx)
    assert.equal(command.name, 'delete-archived')
    assert.equal(route.path, DELETE_ROUTE)
    assert.deepEqual(route.methods, ['POST'])
    assert.equal(route.requestBody, 'buffered')

    const response = await route.fetch(new Request(`http://localhost${DELETE_ROUTE}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: COLD_3 }),
    }))
    assert.equal(response.status, 200)
    const body = await response.json()
    assert.equal(body.ok, true)
    await assert.rejects(readFile(join(fixture.project, COLD_3, 'session.v4.jsonl.zstd')))
  } finally {
    await rm(fixture.root, { recursive: true, force: true })
  }
})

test('apply registers the /delete-archived command', () => {
  let registered
  const ctx = {
    effect(fn) { return fn() },
    commands: {
      register(definition) {
        registered = definition
        return () => {}
      },
    },
  }
  apply(ctx)
  assert.equal(registered.name, 'delete-archived')
  assert.match(registered.description, /归档/)
  assert.equal(typeof registered.handler, 'function')
})
