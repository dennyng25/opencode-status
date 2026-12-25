import { STATUS_EVENTS, type StatusEvent } from "./status.ts"
import { authHeader, type Remote } from "./remotes.ts"

const WANTED = new Set<string>(STATUS_EVENTS)

/** Parses Server-Sent Events chunks and keeps only OpenCode status events. */
export class SseParser {
  private buffer = ""
  private data: string[] = []

  push(text: string): StatusEvent[] {
    this.buffer += text
    const lines = this.buffer.split(/\r?\n/)
    this.buffer = lines.pop() ?? ""
    const events: StatusEvent[] = []
    for (const line of lines) {
      if (line === "") {
        events.push(...this.dispatch())
      } else if (line.startsWith("data:")) {
        this.data.push(line.slice(5).trimStart())
      }
    }
    return events
  }

  private dispatch(): StatusEvent[] {
    if (this.data.length === 0) return []
    const raw = this.data.join("\n")
    this.data = []
    const type = /"type"\s*:\s*"([^"]+)"/.exec(raw)?.[1]
    if (!type || !WANTED.has(type)) return []
    try {
      const event = JSON.parse(raw) as StatusEvent
      return typeof event?.type === "string" && WANTED.has(event.type) ? [event] : []
    } catch {
      return []
    }
  }
}

/** Subscribes to a remote server's SSE stream until it closes or `signal` aborts. */
export async function watchRemote(
  remote: Remote,
  onEvent: (event: StatusEvent) => void,
  signal: AbortSignal,
  onOpen?: () => void,
) {
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (signal.aborted) controller.abort()
  else signal.addEventListener("abort", abort, { once: true })
  const connectTimer = setTimeout(() => controller.abort(), 15_000)
  try {
    const res = await fetch(`${remote.url}/api/event`, {
      headers: { Authorization: authHeader(remote), Accept: "text/event-stream" },
      signal: controller.signal,
    })
    clearTimeout(connectTimer)
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    if (!res.body) throw new Error("stream closed")
    onOpen?.()
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    const parser = new SseParser()
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) break
      for (const event of parser.push(decoder.decode(value, { stream: true }))) onEvent(event)
    }
  } finally {
    clearTimeout(connectTimer)
    signal.removeEventListener("abort", abort)
    controller.abort()
  }
}
