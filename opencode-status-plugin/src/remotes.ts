import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"

export type Remote = {
  name: string
  url: string
  username: string
  password: string
}

const NAME = /^[A-Za-z0-9_-]{1,24}$/

/** Reads `[{ name, url, username?, password? }]`; bad entries are ignored. */
export function parseRemotes(text: string): Remote[] {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(data)) return []
  const used = new Set<string>()
  const remotes: Remote[] = []
  for (let i = 0; i < data.length; i++) {
    const item = data[i]
    if (!item || typeof item !== "object") continue
    const raw = item as Record<string, unknown>
    if (typeof raw.url !== "string") continue
    const url = raw.url.trim().replace(/\/+$/, "")
    if (!/^https?:\/\/[^/]+/i.test(url)) continue
    let base = typeof raw.name === "string" && NAME.test(raw.name.trim()) ? raw.name.trim() : `remote${i + 1}`
    let name = base
    for (let n = 2; used.has(name); n++) name = `${base.slice(0, 20)}-${n}`
    used.add(name)
    remotes.push({
      name,
      url,
      username: typeof raw.username === "string" && raw.username ? raw.username : "opencode",
      password: typeof raw.password === "string" ? raw.password : "",
    })
  }
  return remotes
}

/** `%APPDATA%\opencode-status\remotes.json`, or `OPENCODE_STATUS_REMOTES_FILE` for tests. */
export function remotesFile(env: NodeJS.ProcessEnv = process.env) {
  const custom = env.OPENCODE_STATUS_REMOTES_FILE?.trim()
  if (custom) return custom
  return env.APPDATA ? join(env.APPDATA, "opencode-status", "remotes.json") : ""
}

export function loadRemotes(file = remotesFile()) {
  if (!file || !existsSync(file)) return []
  try {
    return parseRemotes(readFileSync(file, "utf8"))
  } catch {
    return []
  }
}

export function authHeader(remote: Remote) {
  return `Basic ${Buffer.from(`${remote.username}:${remote.password}`).toString("base64")}`
}
