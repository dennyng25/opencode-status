import assert from "node:assert/strict"
import test from "node:test"
import { SseParser } from "../src/remote.ts"
import { parseRemotes, remotesFile } from "../src/remotes.ts"
import { HEAD, STALE_S, mergeMany, parse, remoteSessionKey, sessionKey } from "../src/status.ts"

test("remote lines share the file and the pill with local sessions", () => {
  const now = 1_800_000_000
  const local = sessionKey("ses_local")
  const remote = remoteSessionKey("vps", "ses_remote")
  const both = mergeMany(HEAD, [[local, "idle"], [remote, "working"]], now)
  assert.equal(parse(both).get(remote), `working|${now}`)
  assert.equal(parse(both).get("status"), "OpenCode ×2 · working")
  const renewed = mergeMany(both, [[remote, "working"]], now + 30)
  const later = mergeMany(renewed, [], now + STALE_S + 1)
  assert.equal(parse(later).get(local), undefined)
  assert.equal(parse(later).get(remote), `working|${now + 30}`)
  assert.equal(parse(later).get("status"), "OpenCode · working")
  const gone = mergeMany(later, [], now + 30 + STALE_S)
  assert.equal(parse(gone).get("status"), "")
})

test("remote config: valid URLs only, safe unique names, defaults and URL trimming", () => {
  const remotes = parseRemotes(
    JSON.stringify([
      { name: "vps", url: "https://example.test/", password: "secret" },
      { name: "vps", url: "http://localhost:4096" },
      { url: "file:///bad" },
      { name: "bad.name", url: "https://three.test" },
      "bad",
    ]),
  )
  assert.deepEqual(remotes, [
    { name: "vps", url: "https://example.test", username: "opencode", password: "secret" },
    { name: "vps-2", url: "http://localhost:4096", username: "opencode", password: "" },
    { name: "remote4", url: "https://three.test", username: "opencode", password: "" },
  ])
  assert.deepEqual(parseRemotes("not json"), [])
  assert.deepEqual(parseRemotes('{"servers":[]}'), [])
})

test("remote config path is under APPDATA and can be overridden", () => {
  assert.equal(
    remotesFile({ APPDATA: "C:\\Data", OPENCODE_STATUS_REMOTES_FILE: " C:\\test\\r.json " }),
    "C:\\test\\r.json",
  )
  assert.match(remotesFile({ APPDATA: "C:\\Data" }), /opencode-status[\\/]remotes\.json$/)
})

test("SSE parser keeps status events across chunks and ignores token deltas", () => {
  const parser = new SseParser()
  assert.deepEqual(parser.push(': ping\n\ndata: {"type":"server.connected","data":{}}\n\n'), [])
  const first = 'data: {"type":"session.status","data":{"sessionID":"ses_1","status":{"type":"bu'
  assert.deepEqual(parser.push(first), [])
  const status = parser.push(
    'sy"}}}\n\n: keepalive\ndata: {"type":"session.text.delta","data":{"delta":"secret"}}\n\n',
  )
  assert.deepEqual(status, [
    { type: "session.status", data: { sessionID: "ses_1", status: { type: "busy" } } },
  ])
  const crlf = parser.push(
    'data: {"type":"permission.asked","data":{"sessionID":"ses_1","id":"p"}}\r\n\r\n',
  )
  assert.equal(crlf[0]?.type, "permission.asked")
})
