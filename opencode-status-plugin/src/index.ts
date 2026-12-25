import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import {
  ACTIVE_STATES,
  BEAT_MS,
  STATUS_EVENTS,
  StatusTracker,
  mergeMany,
  remoteSessionKey,
  sessionKey,
  type Edit,
  type StatusEvent,
} from "./status.ts"
import { loadRemotes, type Remote } from "./remotes.ts"
import { watchRemote } from "./remote.ts"

type Source = {
  key: (sessionID: string) => string
  tracker: StatusTracker
  remote?: Remote
}

function settingsFile() {
  const appData = process.env.APPDATA
  return appData ? join(appData, "WinRust", "mods", "settings", "opencode-status.ini") : undefined
}

function editFile(changes: Edit[], now: number) {
  const file = settingsFile()
  // The WinRust mod creates this file on its first run; never create WinRust folders here.
  if (!file || !existsSync(file)) return
  let current: string
  try {
    current = readFileSync(file, "utf8")
  } catch {
    return
  }
  const next = mergeMany(current, changes, now)
  if (next === current) return
  const tmp = `${file}.${process.pid}.tmp`
  try {
    writeFileSync(tmp, next, "utf8")
    renameSync(tmp, file)
  } catch {
    try {
      writeFileSync(file, next, "utf8")
    } catch {
      // A status pill must never interfere with OpenCode.
    }
  }
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener("abort", done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener("abort", done, { once: true })
  })
}

export default Plugin.define({
  id: "opencode-status",
  async setup(ctx) {
    const abort = new AbortController()
    const now = () => Math.floor(Date.now() / 1000)
    const local: Source = { key: sessionKey, tracker: new StatusTracker() }
    const remotes: Source[] = loadRemotes().map((remote) => ({
      key: (sessionID) => remoteSessionKey(remote.name, sessionID),
      tracker: new StatusTracker(),
      remote,
    }))
    const sources = [local, ...remotes]
    let beat: ReturnType<typeof setInterval> | undefined

    const snapshot = (): Edit[] =>
      sources.flatMap((source) =>
        [...source.tracker.entries()].map(([id, state]) => [source.key(id), state] as const),
      )
    // Idle/error lines are not renewed; WinRust hides them when `until` expires.
    const active = (): Edit[] =>
      sources.flatMap((source) =>
        [...source.tracker.entries()]
          .filter(([, state]) => ACTIVE_STATES.has(state))
          .map(([id, state]) => [source.key(id), state] as const),
      )

    const stopBeat = () => {
      if (beat) clearInterval(beat)
      beat = undefined
    }

    const ensureBeat = () => {
      if (beat) return
      beat = setInterval(() => {
        const at = now()
        sources.forEach((source) => source.tracker.reap(at))
        const renew = active()
        if (renew.length === 0) return stopBeat()
        editFile(renew, at)
      }, BEAT_MS)
      beat.unref?.()
    }

    const refreshBeat = () => {
      if (active().length === 0) stopBeat()
      else ensureBeat()
    }

    const handle = (source: Source, event: StatusEvent) => {
      const at = now()
      const changes = source.tracker.handle(event, at)
      if (changes.length === 0) return
      editFile(
        changes.map((change) => [source.key(change.sessionID), change.state] as const),
        at,
      )
      refreshBeat()
    }

    const clearSource = (source: Source) => {
      const entries = [...source.tracker.entries()]
      source.tracker.reset()
      if (entries.length === 0) return
      editFile(
        entries.map(([id]) => [source.key(id), null] as const),
        now(),
      )
      refreshBeat()
    }

    const localTask = (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: STATUS_EVENTS, signal: abort.signal })) {
          if (abort.signal.aborted) break
          handle(local, event)
        }
      } catch (error) {
        if (!abort.signal.aborted) console.error("opencode-status: event stream stopped", error)
      }
    })()

    const remoteTask = async (source: Source) => {
      const remote = source.remote!
      let delay = 1_000
      let reported = false
      while (!abort.signal.aborted) {
        const openedAt = Date.now()
        try {
          await watchRemote(remote, (event) => handle(source, event), abort.signal, () => {
            reported = false
          })
        } catch (error) {
          if (abort.signal.aborted) break
          if (!reported) {
            const reason = error instanceof Error ? error.message : String(error)
            console.warn(`opencode-status: remote ${remote.name} unavailable: ${reason}`)
            reported = true
          }
        }
        if (abort.signal.aborted) break
        clearSource(source)
        if (Date.now() - openedAt > 10_000) delay = 1_000
        await wait(delay, abort.signal)
        delay = Math.min(delay * 2, 30_000)
      }
    }
    const remoteTasks = remotes.map(remoteTask)

    return async () => {
      abort.abort()
      stopBeat()
      const all = snapshot()
      if (all.length > 0) editFile(all.map(([key]) => [key, null] as const), now())
      try {
        await Promise.all([localTask, ...remoteTasks])
      } catch {
        // Ignore an already closed stream during unload.
      }
    }
  },
})
