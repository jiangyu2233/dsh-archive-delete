/**
 * dsh-archive-delete
 *
 * Adds a human-facing /delete-archived command that permanently removes every
 * archived session from the workspace registry, the session-log store, and the
 * session projection cache. `/delete-archived` previews; only
 * `/delete-archived confirm` mutates anything.
 *
 * Live sessions are skipped: deleting an open log while its owner holds write
 * ownership is not safe. Restart DSH to make those sessions cold, then retry.
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve } from 'node:path'

export const name = 'archive-delete'
export const inject = ['commands', 'workspaceRegistry', 'sessionPersistence', 'sessions', 'agents']

const COMMAND = 'delete-archived'
const CONFIRM = 'confirm'
const USAGE = 'Usage: /delete-archived (preview) or /delete-archived confirm (delete)'
export const DELETE_ROUTE = '/api/archive-delete/delete'

let cleaning = false

/**
 * Encode an arbitrary session id as one safe path segment. This mirrors the
 * encoding used by the JSONL session-persistence backend so a plugin can find
 * a session's directory without importing that backend's private module.
 * @param {string} raw
 * @returns {string}
 */
export function encodeSegment(raw) {
  if (typeof raw !== 'string' || raw.length === 0) {
    throw new TypeError('cannot encode an empty path segment')
  }
  if (raw === '.') return '~002E'
  if (raw === '..') return '~002E~002E'
  let out = ''
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i)
    const ch = String.fromCharCode(code)
    if (ch !== '~' && /^[A-Za-z0-9._-]$/.test(ch)) {
      out += ch
    } else {
      out += `~${code.toString(16).toUpperCase().padStart(4, '0')}`
    }
  }
  return out
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function pathExists(path) {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return false
    }
    throw error
  }
}

/**
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
function isWithin(root, target) {
  const rel = relative(resolve(root), resolve(target))
  return rel.length > 0 && !rel.startsWith('..') && !isAbsolute(rel)
}

/**
 * @param {any} ctx
 * @returns {string}
 */
function dshHomeOf(ctx) {
  if (typeof ctx.dshHomePath === 'function') {
    try {
      const home = ctx.dshHomePath()
      if (typeof home === 'string' && home.length > 0) return resolve(home)
    } catch {
      // Fall through to the environment/default below.
    }
  }
  const configured = process.env.DSH_HOME
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return resolve(configured)
  }
  return resolve(join(homedir(), '.dsh'))
}

/**
 * @param {any} ctx
 * @returns {string}
 */
function sessionRootOf(ctx) {
  const configured = ctx.sessionPersistence?.config?.root
  if (typeof configured === 'string' && configured.trim().length > 0) {
    return resolve(configured)
  }
  return join(dshHomeOf(ctx), 'sessions')
}

/**
 * @param {any} ctx
 * @returns {string}
 */
function projectionCacheDirOf(ctx) {
  return join(dshHomeOf(ctx), 'storages', 'session_projcache', 'sessions')
}

/**
 * Drop one session's projection-cache record through the cache service when it
 * is present. Going through its table serializes the delete behind any
 * asynchronous `session/disposed` checkpoint, which otherwise can recreate the
 * per-record cache file after a plain filesystem delete.
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<string[]>}
 */
async function clearProjectionCache(ctx, sessionId) {
  const errors = []
  const cache = ctx.sessionProjectionCache
    ?? (typeof ctx.get === 'function' ? ctx.get('sessionProjectionCache') : undefined)
  const table = cache?.table
  if (table !== undefined && typeof table.delete === 'function') {
    try {
      await table.delete(sessionId)
      return errors
    } catch (error) {
      errors.push(`删除投影缓存失败：${messageOf(error)}`)
    }
  }
  try {
    const cacheFile = join(projectionCacheDirOf(ctx), `${encodeSegment(sessionId)}.json`)
    if (await pathExists(cacheFile)) await rm(cacheFile, { force: true })
  } catch (error) {
    errors.push(`删除投影缓存失败：${messageOf(error)}`)
  }
  return errors
}

/**
 * @param {any} ctx
 * @returns {string[]}
 */
function archivedIdsOf(ctx) {
  const raw = ctx.workspaceRegistry.archivedSessionIds
  return Array.isArray(raw) ? [...new Set(raw)] : []
}

/**
 * Locate every on-disk session directory whose leaf name encodes one of the
 * requested ids. The JSONL backend stores `<root>/<project-key>/<encoded-id>/`.
 * Scanning the project directories avoids depending on the backend's private
 * path helpers and also finds unlisted stray directories.
 * @param {string} root
 * @param {readonly string[]} ids
 * @returns {Promise<Map<string, string[]>>}
 */
async function findSessionDirs(root, ids) {
  const wanted = new Map(ids.map(id => [encodeSegment(id), id]))
  /** @type {Map<string, string[]>} */
  const found = new Map(ids.map(id => [id, []]))
  let projects
  try {
    projects = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return found
    }
    throw error
  }
  for (const project of projects) {
    if (!project.isDirectory()) continue
    const projectPath = join(root, project.name)
    let entries
    try {
      entries = await readdir(projectPath, { withFileTypes: true })
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error
        && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue
      throw error
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const id = wanted.get(entry.name)
      if (id !== undefined) found.get(id).push(join(projectPath, entry.name))
    }
  }
  return found
}

/**
 * @param {any} ctx
 * @returns {{ archived: string[], live: string[], cold: string[] }}
 */
function classify(ctx) {
  const archived = archivedIdsOf(ctx)
  /** @type {string[]} */
  const live = []
  /** @type {string[]} */
  const cold = []
  for (const id of archived) {
    if (ctx.sessions.get(id) !== undefined) live.push(id)
    else cold.push(id)
  }
  return { archived, live, cold }
}

/**
 * Stop and evict one live session so its writer and in-memory registry entries
 * can be removed before the log directory is deleted.
 *
 * The public Agent/Session APIs do not expose an individual AgentHandle
 * disposer. The current runtime keeps both live maps on the services and the
 * JSONL persistence writer on its backend tracker, so eviction releases the
 * same resources the normal teardown would: cancel/wait for the loop, close
 * the write handle, detach the Session entry, and remove the Agent entry.
 * Every step is feature-detected; a missing internal simply becomes a reported
 * failure rather than a silent half-delete.
 * @param {any} ctx
 * @param {string} sessionId
 * @returns {Promise<string[]>}
 */
async function evictLiveSession(ctx, sessionId) {
  const failures = []
  const agent = ctx.agents?.get?.(sessionId)
  if (agent !== undefined) {
    try {
      if (agent.status === 'running' && typeof agent.cancel === 'function') {
        agent.cancel({ kind: 'user' })
      }
      if (typeof agent.whenIdle === 'function') await agent.whenIdle()
    } catch (error) {
      failures.push(`停止运行中的 Agent 失败：${messageOf(error)}`)
    }
  }

  const tracker = ctx.sessionPersistence?.tracker
  let writer
  if (tracker?.writers instanceof Map) writer = tracker.writers.get(sessionId)
  if (writer === undefined && tracker?.openHandles instanceof Set) {
    writer = [...tracker.openHandles].find(handle => handle?.id === sessionId)
  }
  if (writer !== undefined && writer !== null && typeof writer.close === 'function') {
    try {
      await writer.close()
    } catch (error) {
      failures.push(`关闭会话写入句柄失败：${messageOf(error)}`)
    }
  }

  const sessionStore = ctx.sessions?.store
  if (sessionStore instanceof Map) {
    const entry = sessionStore.get(sessionId)
    if (entry !== undefined && typeof entry.detach === 'function') {
      try {
        entry.detach()
      } catch (error) {
        failures.push(`移除 live Session 失败：${messageOf(error)}`)
      }
    }
  }

  const agentStore = ctx.agents?.store
  if (agentStore instanceof Map) {
    const entry = agentStore.get(sessionId)
    if (entry !== undefined) {
      try {
        if (typeof ctx.agents.detachEntered === 'function') ctx.agents.detachEntered(entry)
        else agentStore.delete(sessionId)
      } catch (error) {
        failures.push(`移除 live Agent 失败：${messageOf(error)}`)
      }
    }
  }
  return failures
}

/**
 * @param {any} ctx
 * @returns {Promise<{ kind: 'success' | 'error', text: string }>}
 */
async function preview(ctx) {
  const { archived, live, cold } = classify(ctx)
  if (archived.length === 0) {
    return { kind: 'success', text: '没有归档会话。' }
  }
  let dirCount = 0
  try {
    const dirs = await findSessionDirs(sessionRootOf(ctx), archived)
    for (const list of dirs.values()) dirCount += list.length
  } catch {
    // The preview must still be usable when the session root cannot be read;
    // the confirm path will report the concrete filesystem error.
  }
  const lines = [
    `找到 ${archived.length} 个归档会话${live.length > 0 ? `（其中 ${live.length} 个正在运行，确认时会先停止）` : ''}；磁盘会话目录 ${dirCount} 个。`,
    '运行 /delete-archived confirm 永久删除（不可恢复）。',
  ]
  return { kind: 'success', text: lines.join('\n') }
}

/**
 * Permanently delete every cold archived session. Without `confirm: true`
 * this is a read-only preview.
 * @param {any} ctx
 * @param {{ confirm?: boolean, signal?: AbortSignal }} [options]
 * @returns {Promise<{ kind: 'success' | 'error', text: string }>}
 */
export async function deleteArchivedSessions(ctx, options = {}) {
  if (options.confirm !== true) return preview(ctx)
  if (cleaning) {
    return { kind: 'error', text: '已有一个归档清理正在运行。' }
  }
  cleaning = true
  try {
    const { archived, live } = classify(ctx)
    if (archived.length === 0) {
      return { kind: 'success', text: '没有归档会话。' }
    }
    const liveSet = new Set(live)
    const root = sessionRootOf(ctx)
    const dirsById = await findSessionDirs(root, archived)
    const warnings = []
    const failures = []
    let deleted = 0
    let stopped = 0
    let missing = 0
    let detached = 0
    let unarchived = 0

    for (const id of archived) {
      options.signal?.throwIfAborted?.()
      if (liveSet.has(id)) {
        const evictionFailures = await evictLiveSession(ctx, id)
        if (evictionFailures.length > 0) {
          failures.push(`${id}: 停止运行中会话失败：${evictionFailures.join('；')}`)
          continue
        }
        stopped += 1
      }
      const sessionDirs = dirsById.get(id) ?? []
      let fileFailure = false

      for (const dir of sessionDirs) {
        if (!isWithin(root, dir)) {
          failures.push(`${id}: 会话目录不在 sessions 根目录内`)
          fileFailure = true
          continue
        }
        try {
          await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
          deleted += 1
        } catch (error) {
          failures.push(`${id}: 删除会话目录失败：${messageOf(error)}`)
          fileFailure = true
        }
      }
      if (sessionDirs.length === 0) missing += 1
      if (fileFailure) continue

      // The projection cache is derived data. Its loss is reported, but the
      // authoritative session log has already been removed, so the workspace
      // references are still cleaned instead of leaving a visible ghost.
      const cacheErrors = await clearProjectionCache(ctx, id)
      for (const error of cacheErrors) warnings.push(`${id}: ${error}`)

      try {
        for (const workspace of ctx.workspaceRegistry.list()) {
          const had = workspace.sessionIds.includes(id)
          await workspace.detachSession(id)
          if (had) detached += 1
        }
      } catch (error) {
        failures.push(`${id}: 解除工作区关联失败：${messageOf(error)}`)
      }

      try {
        await ctx.workspaceRegistry.unarchiveSession(id)
        unarchived += 1
      } catch (error) {
        failures.push(`${id}: 取消归档失败：${messageOf(error)}`)
      }

      try {
        ctx.emit?.('api-session/removed', id)
      } catch {
        // Notification is best-effort; the durable state is already updated.
      }
    }

    const lines = [
      `已删除 ${deleted} 个会话目录；停止运行中会话 ${stopped} 个；未找到目录 ${missing} 个；解除工作区关联 ${detached} 个；取消归档 ${unarchived} 个。`,
    ]
    if (warnings.length > 0) lines.push(`警告：\n${warnings.join('\n')}`)
    if (failures.length > 0) lines.push(`失败：\n${failures.join('\n')}`)
    return { kind: failures.length > 0 ? 'error' : 'success', text: lines.join('\n') }
  } finally {
    cleaning = false
  }
}

/**
 * @param {number} status
 * @param {unknown} body
 * @returns {Response}
 */
function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  })
}

/**
 * Delete one session addressed from the sidebar UI, including a live one: a
 * live Agent is cancelled and evicted before its log directory is removed.
 * @param {any} ctx
 * @param {string} sessionId
 * @param {{ signal?: AbortSignal }} [options]
 * @returns {Promise<{ ok: boolean, code?: string, message?: string, deletedDirs?: number, archived?: boolean, stopped?: boolean, warnings?: string[] }>}
 */
export async function deleteSessionById(ctx, sessionId, options = {}) {
  if (typeof sessionId !== 'string' || sessionId.length === 0) {
    return { ok: false, code: 'invalid-session', message: '会话 ID 无效。' }
  }

  const archived = archivedIdsOf(ctx).includes(sessionId)
  let known = archived
  if (!known) {
    known = ctx.workspaceRegistry.list().some(workspace => workspace.sessionIds.includes(sessionId))
  }
  if (!known && typeof ctx.sessionPersistence?.stat === 'function') {
    try {
      known = (await ctx.sessionPersistence.stat(sessionId)) !== undefined
    } catch {
      known = false
    }
  }
  if (!known) {
    return { ok: false, code: 'session-not-found', message: '会话不存在。' }
  }

  let stopped = false
  if (ctx.sessions.get(sessionId) !== undefined) {
    const evictionFailures = await evictLiveSession(ctx, sessionId)
    if (evictionFailures.length > 0) {
      return { ok: false, code: 'evict-failed', message: `停止会话失败：${evictionFailures.join('；')}` }
    }
    stopped = true
  }

  options.signal?.throwIfAborted?.()
  const root = sessionRootOf(ctx)
  const dirsById = await findSessionDirs(root, [sessionId])
  const sessionDirs = dirsById.get(sessionId) ?? []
  const failures = []
  const warnings = []
  let deletedDirs = 0

  for (const dir of sessionDirs) {
    if (!isWithin(root, dir)) {
      failures.push(`会话目录不在 sessions 根目录内：${dir}`)
      continue
    }
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 })
      deletedDirs += 1
    } catch (error) {
      failures.push(`删除会话目录失败：${messageOf(error)}`)
    }
  }
  if (failures.length > 0) {
    return { ok: false, code: 'delete-failed', message: failures.join('；') }
  }

  for (const error of await clearProjectionCache(ctx, sessionId)) warnings.push(error)

  try {
    for (const workspace of ctx.workspaceRegistry.list()) {
      await workspace.detachSession(sessionId)
    }
  } catch (error) {
    failures.push(`解除工作区关联失败：${messageOf(error)}`)
  }

  if (archived) {
    try {
      await ctx.workspaceRegistry.unarchiveSession(sessionId)
    } catch (error) {
      failures.push(`取消归档失败：${messageOf(error)}`)
    }
  }

  try {
    ctx.emit?.('api-session/removed', sessionId)
  } catch {
    // Notification is best-effort; durable state is already updated.
  }

  if (failures.length > 0) {
    return { ok: false, code: 'partial-failure', message: failures.join('；'), warnings }
  }
  return { ok: true, deletedDirs, archived, stopped, warnings }
}

/**
 * Register the human-facing command for every composed command adapter, and
 * the Web-only per-session DELETE route used by the sidebar action.
 * @param {any} ctx
 */
export function apply(ctx) {
  ctx.effect(() => ctx.commands.register({
    definitionId: 'dsh-archive-delete',
    name: COMMAND,
    description: '永久删除所有已归档会话（默认预览，confirm 后执行）',
    handler: async (invocation) => {
      const input = invocation.rawInput.trim()
      if (input === '') return preview(ctx)
      if (input === CONFIRM) {
        return deleteArchivedSessions(ctx, { confirm: true, signal: invocation.signal })
      }
      return { kind: 'error', text: USAGE }
    },
  }), 'dsh-archive-delete: command')

  if (typeof ctx.inject === 'function') {
    ctx.inject(['connection'], (scope) => {
      const connection = scope.get('connection')
      if (connection === undefined || typeof connection.fetch?.register !== 'function') return
      scope.effect(() => connection.fetch.register({
        path: DELETE_ROUTE,
        methods: ['POST'],
        requestBody: 'buffered',
        fetch: async (request) => {
          let body
          try {
            body = await request.json()
          } catch {
            return jsonResponse(400, { ok: false, code: 'bad-request', message: '请求体必须是 JSON。' })
          }
          const sessionId = body && typeof body === 'object' ? body.sessionId : undefined
          if (typeof sessionId !== 'string' || sessionId.length === 0) {
            return jsonResponse(400, { ok: false, code: 'bad-request', message: '缺少 sessionId。' })
          }
          try {
            const result = await deleteSessionById(ctx, sessionId, { signal: request.signal })
            if (result.ok) return jsonResponse(200, result)
            const status = result.code === 'session-live' ? 409
              : result.code === 'session-not-found' ? 404
                : 500
            return jsonResponse(status, result)
          } catch (error) {
            return jsonResponse(500, { ok: false, code: 'delete-failed', message: messageOf(error) })
          }
        },
      }), 'dsh-archive-delete: web delete route')
    })
  }
}
