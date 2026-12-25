export const LABEL = "OpenCode"
export const STALE_S = 75
export const BEAT_MS = 30_000
export const ACTIVE_STATES = new Set(["working", "retry", "waiting permission"])
export const HEAD = [
  "# Written by the opencode-status OpenCode plugin.",
  "# s.<session> = <state>|<unix seconds> for the local server.",
  "# r.<remote>.<session> = <state>|<unix seconds> for a remote server.",
  "",
].join("\n")

export const STATUS_EVENTS = [
  "session.status",
  "session.idle",
  "session.execution.started",
  "session.execution.succeeded",
  "session.execution.failed",
  "session.execution.interrupted",
  "session.retry.scheduled",
  "permission.asked",
  "permission.replied",
  "session.deleted",
  "session.archived",
] as const

export type Edit = readonly [key: string, state: string | null | undefined]

export type StatusEvent = {
  type: string
  id?: string
  data?: {
    sessionID?: string
    status?: { type?: string }
    id?: string
    requestID?: string
  }
}

export type StatusChange = { sessionID: string; state: string | null }

/** Local time as WinRust's `now()` gives it, `2026-12-14 23:41:39`, so the two compare as text. */
export function localTime(unixSeconds: number) {
  const d = new Date(unixSeconds * 1000)
  const p = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Parses the file's `key = value` lines into entries (comments and blanks skipped). */
export function parse(text: string) {
  const kv = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (t === "" || t.startsWith("#") || t.startsWith(";")) continue
    const at = t.indexOf("=")
    if (at > 0) kv.set(t.slice(0, at).trim(), t.slice(at + 1).trim())
  }
  return kv
}

/** The pill's text: one session shows its state, several are summed up in priority order. */
export function summary(states: string[]) {
  if (states.length === 0) return ""
  if (states.length === 1) return `${LABEL} · ${states[0]}`
  const active = states.filter((s) => s !== "idle")
  if (active.length === 0) return `${LABEL} ×${states.length} · idle`
  if (active.length === 1) return `${LABEL} ×${states.length} · ${active[0]}`
  for (const state of ["waiting permission", "error", "retry"]) {
    const n = active.filter((s) => s === state).length
    if (n > 0) return `${LABEL} ×${states.length} · ${n} ${state}`
  }
  return `${LABEL} ×${states.length} · ${active.length} working`
}

/**
 * Applies changes (`state` undefined/null removes that session's line), drops stale
 * lines, and works out `status` and `until`. Other processes' fresh lines are kept.
 */
export function mergeMany(text: string, changes: Iterable<Edit>, now: number) {
  const sessions = new Map<string, { state: string; at: number }>()
  for (const [k, v] of parse(text)) {
    if (!isSessionKey(k)) continue
    const [s = "", at = "0"] = v.split("|")
    if (now - Number(at) < STALE_S) sessions.set(k, { state: s, at: Number(at) })
  }
  for (const [key, state] of changes) {
    if (state === undefined || state === null) sessions.delete(key)
    else sessions.set(key, { state, at: now })
  }
  const keys = [...sessions.keys()].sort()
  const newest = Math.max(0, ...[...sessions.values()].map((s) => s.at))
  let body = `status = ${summary(keys.map((k) => sessions.get(k)?.state ?? ""))}\n`
  body += `until = ${keys.length === 0 ? "" : localTime(newest + STALE_S)}\n`
  for (const k of keys) body += `${k} = ${sessions.get(k)?.state}|${sessions.get(k)?.at}\n`
  return HEAD + body
}

/** The new file for one session's line, kept for compatibility with the original mod's helper. */
export function merge(text: string, key: string, state: string | undefined, now: number) {
  return mergeMany(
    text,
    [[key, state]],
    now,
  )
}

/** Session lines of the local server (`s.`) and of remote servers (`r.<remote>.`). */
export function isSessionKey(key: string) {
  return key.startsWith("s.") || key.startsWith("r.")
}

export function sessionKey(sessionID: string) {
  return `s.${sessionID}`
}

export function remoteSessionKey(remote: string, sessionID: string) {
  return `r.${remote}.${sessionID}`
}

/** Turns OpenCode's event stream into one visible state per session. */
export class StatusTracker {
  private states = new Map<string, string>()
  private seen = new Map<string, number>()
  private pending = new Map<string, Set<string>>()
  private previous = new Map<string, string>()
  private now = 0

  get size() {
    return this.states.size
  }

  entries() {
    return this.states.entries()
  }

  /** Forgets all sessions without writing; used when a remote stream disconnects or on unload. */
  reset() {
    this.states.clear()
    this.seen.clear()
    this.pending.clear()
    this.previous.clear()
  }

  private update(sessionID: string, state: string, create: boolean): StatusChange | undefined {
    const had = this.states.has(sessionID)
    if (!had && !create) return undefined
    if (had && this.states.get(sessionID) === state) return undefined
    this.states.set(sessionID, state)
    this.seen.set(sessionID, this.now)
    return { sessionID, state }
  }

  /** Forget non-active sessions old enough for their stale lines to drop out of the file. */
  reap(now: number) {
    for (const [sid, state] of this.states) {
      if (ACTIVE_STATES.has(state)) continue
      if (now - (this.seen.get(sid) ?? 0) < STALE_S) continue
      this.states.delete(sid)
      this.seen.delete(sid)
      this.pending.delete(sid)
      this.previous.delete(sid)
    }
  }

  private forget(sessionID: string) {
    const existed = this.states.has(sessionID)
    this.states.delete(sessionID)
    this.seen.delete(sessionID)
    this.pending.delete(sessionID)
    this.previous.delete(sessionID)
    return existed
  }

  handle(event: StatusEvent, now = Math.floor(Date.now() / 1000)): StatusChange[] {
    this.now = now
    this.reap(now)
    const data = event.data ?? {}
    const sessionID = data.sessionID
    if (event.type.startsWith("session.") && !sessionID) return []
    const sid = sessionID ?? ""
    const one = (change: StatusChange | undefined) => (change ? [change] : [])

    switch (event.type) {
      case "session.status": {
        const status = data.status?.type
        if (status === "busy") {
          if (this.pending.get(sid)?.size) return one(this.update(sid, "waiting permission", true))
          this.previous.delete(sid)
          return one(this.update(sid, "working", true))
        }
        if (status === "retry") {
          if (this.pending.get(sid)?.size) return one(this.update(sid, "waiting permission", true))
          return one(this.update(sid, "retry", true))
        }
        if (status === "idle") return this.idle(sid)
        return []
      }
      case "session.idle":
        return this.idle(sid)
      case "session.execution.started": {
        if (this.pending.get(sid)?.size) return []
        this.previous.delete(sid)
        return one(this.update(sid, "working", true))
      }
      case "session.retry.scheduled": {
        if (this.pending.get(sid)?.size) return []
        return one(this.update(sid, "retry", true))
      }
      case "session.execution.succeeded": {
        this.pending.delete(sid)
        this.previous.delete(sid)
        return one(this.update(sid, "idle", false))
      }
      case "session.execution.failed": {
        this.pending.delete(sid)
        this.previous.delete(sid)
        return one(this.update(sid, "error", true))
      }
      case "session.execution.interrupted": {
        this.pending.delete(sid)
        this.previous.delete(sid)
        if (this.states.get(sid) === "error") return []
        return one(this.update(sid, "idle", false))
      }
      case "permission.asked": {
        const requestID = String(data.id ?? event.id ?? "pending")
        let set = this.pending.get(sid)
        if (!set) {
          set = new Set()
          this.pending.set(sid, set)
        }
        set.add(requestID)
        const current = this.states.get(sid)
        if (current === "waiting permission") return []
        if (current !== undefined) this.previous.set(sid, current)
        else this.previous.delete(sid)
        return one(this.update(sid, "waiting permission", true))
      }
      case "permission.replied": {
        const set = this.pending.get(sid)
        if (!set) return []
        set.delete(String(data.requestID ?? ""))
        if (set.size > 0) return []
        this.pending.delete(sid)
        const restore = this.previous.get(sid) ?? "working"
        this.previous.delete(sid)
        return one(this.update(sid, restore === "error" ? "working" : restore, true))
      }
      case "session.deleted":
      case "session.archived": {
        return this.forget(sid) ? [{ sessionID: sid, state: null }] : []
      }
      default:
        return []
    }
  }

  private idle(sessionID: string) {
    if (this.pending.get(sessionID)?.size) return []
    if (this.states.get(sessionID) === "error") return []
    const change = this.update(sessionID, "idle", false)
    return change ? [change] : []
  }
}
