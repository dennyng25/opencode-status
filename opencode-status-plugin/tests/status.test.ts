import assert from "node:assert/strict"
import test from "node:test"
import {
  BEAT_MS,
  HEAD,
  STALE_S,
  StatusTracker,
  localTime,
  merge,
  mergeMany,
  parse,
  remoteSessionKey,
  sessionKey,
  summary,
} from "../src/status.ts"

const NOW = 1_800_000_000

test("a single session shows its own state; none shows nothing", () => {
  assert.equal(summary(["working"]), "OpenCode · working")
  assert.equal(summary(["waiting permission"]), "OpenCode · waiting permission")
  assert.equal(summary(["retry"]), "OpenCode · retry")
  assert.equal(summary(["idle"]), "OpenCode · idle")
  assert.equal(summary(["error"]), "OpenCode · error")
  assert.equal(summary([]), "")
})

test("several sessions sum up, with attention states before working", () => {
  assert.equal(summary(["idle", "idle"]), "OpenCode ×2 · idle")
  assert.equal(summary(["idle", "working"]), "OpenCode ×2 · working")
  assert.equal(summary(["working", "working", "idle"]), "OpenCode ×3 · 2 working")
  assert.equal(summary(["waiting permission", "working"]), "OpenCode ×2 · 1 waiting permission")
  assert.equal(summary(["error", "error"]), "OpenCode ×2 · 2 error")
  assert.equal(summary(["retry", "working"]), "OpenCode ×2 · 1 retry")
})

test("every pill fits WinRust's 40-character limit", () => {
  const samples = [
    "OpenCode ×99 · waiting permission",
    "OpenCode ×99 · 2 waiting permission",
    "OpenCode ×99 · 99 working",
    "OpenCode ×99 · 99 error",
  ]
  for (const pill of samples) assert.ok(pill.length <= 40, `${pill.length}: ${pill}`)
  assert.ok((BEAT_MS / 1000) < STALE_S)
})

test("a session adds its line and the WinRust mod reads status", () => {
  const first = merge(HEAD, sessionKey("ses_a"), "working", NOW)
  const both = merge(first, sessionKey("ses_b"), "waiting permission", NOW)
  const kv = parse(both)
  assert.equal(kv.get("status"), "OpenCode ×2 · 1 waiting permission")
  assert.equal(kv.get(sessionKey("ses_a")), `working|${NOW}`)
  assert.equal(kv.get("until"), localTime(NOW + STALE_S))
})

test("a clean deletion removes the line and the last one clears the pill", () => {
  const a = sessionKey("ses_a")
  const b = sessionKey("ses_b")
  const both = mergeMany(HEAD, [[a, "working"], [b, "idle"]], NOW)
  const one = merge(both, a, undefined, NOW)
  assert.equal(parse(one).get("status"), "OpenCode · idle")
  assert.equal(parse(one).get(a), undefined)
  assert.equal(parse(one).get("until"), localTime(NOW + STALE_S))
  const none = merge(one, b, undefined, NOW)
  assert.equal(parse(none).get("status"), "")
  assert.equal(parse(none).get("until"), "")
})

test("a heartbeat renews every line; stale lines expire", () => {
  const a = sessionKey("ses_a")
  const b = sessionKey("ses_b")
  const old = mergeMany(HEAD, [[a, "working"], [b, "idle"]], NOW)
  const renewed = mergeMany(old, [[a, "working"]], NOW + 30)
  assert.equal(parse(renewed).get(a), `working|${NOW + 30}`)
  assert.equal(parse(renewed).get(b), `idle|${NOW}`)
  const later = mergeMany(renewed, [], NOW + STALE_S + 1)
  assert.equal(parse(later).get(a), `working|${NOW + 30}`)
  assert.equal(parse(later).get(b), undefined)
  const gone = mergeMany(later, [], NOW + 30 + STALE_S + 1)
  assert.equal(parse(gone).get(a), undefined)
  assert.equal(parse(gone).get("status"), "")
})

test("other processes' fresh lines survive our edits", () => {
  const mine = sessionKey("ses_mine")
  const theirs = sessionKey("ses_theirs")
  const text = mergeMany(HEAD, [[theirs, "working"]], NOW + 10)
  const next = merge(text, mine, "idle", NOW + 15)
  const kv = parse(next)
  assert.equal(kv.get(theirs), `working|${NOW + 10}`)
  assert.equal(kv.get(mine), `idle|${NOW + 15}`)
  assert.equal(kv.get("status"), "OpenCode ×2 · working")
})

test("status busy -> idle -> busy and retry", () => {
  const t = new StatusTracker()
  const sid = "ses_1"
  assert.deepEqual(t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "busy" } } }), [
    { sessionID: sid, state: "working" },
  ])
  assert.deepEqual(t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "idle" } } }), [
    { sessionID: sid, state: "idle" },
  ])
  assert.deepEqual(t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "retry" } } }), [
    { sessionID: sid, state: "retry" },
  ])
  assert.deepEqual(t.handle({ type: "session.retry.scheduled", data: { sessionID: sid } }), [])
  assert.deepEqual(t.handle({ type: "session.execution.started", data: { sessionID: sid } }), [
    { sessionID: sid, state: "working" },
  ])
})

test("permission asks wait until the last one is replied to", () => {
  const t = new StatusTracker()
  const sid = "ses_1"
  t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "busy" } } })
  assert.deepEqual(
    t.handle({ type: "permission.asked", id: "e1", data: { sessionID: sid, id: "perm_1" } }),
    [{ sessionID: sid, state: "waiting permission" }],
  )
  assert.deepEqual(
    t.handle({ type: "permission.asked", id: "e2", data: { sessionID: sid, id: "perm_2" } }),
    [],
  )
  // A busy status while waiting must not hide the approval prompt.
  assert.deepEqual(t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "busy" } } }), [])
  assert.deepEqual(
    t.handle({ type: "permission.replied", data: { sessionID: sid, requestID: "perm_1" } }),
    [],
  )
  assert.deepEqual(
    t.handle({ type: "permission.replied", data: { sessionID: sid, requestID: "perm_2" } }),
    [{ sessionID: sid, state: "working" }],
  )
})

test("permission ask, reply and idle on a fresh busy session", () => {
  const t = new StatusTracker()
  const sid = "ses_1"
  t.handle({ type: "session.execution.started", data: { sessionID: sid } })
  t.handle({ type: "permission.asked", data: { sessionID: sid, id: "perm" } })
  t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "idle" } } })
  assert.equal(t.entries().next().value?.[1], "waiting permission")
  assert.deepEqual(
    t.handle({ type: "permission.replied", data: { sessionID: sid, requestID: "perm" } }),
    [{ sessionID: sid, state: "working" }],
  )
})

test("errors are sticky until the next execution begins", () => {
  const t = new StatusTracker()
  const sid = "ses_1"
  t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "busy" } } })
  assert.deepEqual(t.handle({ type: "session.execution.failed", data: { sessionID: sid } }), [
    { sessionID: sid, state: "error" },
  ])
  assert.deepEqual(t.handle({ type: "session.status", data: { sessionID: sid, status: { type: "idle" } } }), [])
  assert.deepEqual(t.handle({ type: "session.execution.started", data: { sessionID: sid } }), [
    { sessionID: sid, state: "working" },
  ])
})

test("fresh sessions start on a prompt, not on an idle event", () => {
  const t = new StatusTracker()
  const idle = { type: "session.status", data: { sessionID: "ses_old", status: { type: "idle" } } }
  assert.deepEqual(t.handle(idle), [])
  assert.equal(t.size, 0)
  const fresh = { type: "permission.asked", data: { sessionID: "ses_new", id: "p" } }
  assert.deepEqual(t.handle(fresh), [{ sessionID: "ses_new", state: "waiting permission" }])
})

test("execution events show busy, idle and error; success clears error", () => {
  const t = new StatusTracker()
  const sid = "ses_exec"
  assert.deepEqual(t.handle({ type: "session.execution.started", data: { sessionID: sid } }), [
    { sessionID: sid, state: "working" },
  ])
  assert.deepEqual(t.handle({ type: "session.execution.succeeded", data: { sessionID: sid } }), [
    { sessionID: sid, state: "idle" },
  ])
  t.handle({ type: "session.execution.started", data: { sessionID: sid } })
  assert.deepEqual(t.handle({ type: "session.execution.failed", data: { sessionID: sid } }), [
    { sessionID: sid, state: "error" },
  ])
  assert.deepEqual(t.handle({ type: "session.execution.succeeded", data: { sessionID: sid } }), [
    { sessionID: sid, state: "idle" },
  ])
  t.handle({ type: "session.execution.started", data: { sessionID: sid } })
  assert.deepEqual(t.handle({ type: "session.execution.interrupted", data: { sessionID: sid } }), [
    { sessionID: sid, state: "idle" },
  ])
})

test("idle/error sessions age out after the stale window; active ones do not", () => {
  const t = new StatusTracker()
  const now = 1_800_000_000
  t.handle({ type: "session.execution.started", data: { sessionID: "ses_busy" } }, now)
  t.handle({ type: "session.execution.started", data: { sessionID: "ses_done" } }, now)
  t.handle({ type: "session.execution.succeeded", data: { sessionID: "ses_done" } }, now + 1)
  t.handle({ type: "session.execution.failed", data: { sessionID: "ses_err" } }, now)
  assert.equal(t.size, 3)
  t.reap(now + 1 + STALE_S)
  assert.deepEqual([...t.entries()], [["ses_busy", "working"]])
  t.reap(now + 1 + STALE_S + 10)
  assert.deepEqual([...t.entries()], [["ses_busy", "working"]])
})

test("interrupted sessions return to idle; deleted/archived sessions disappear", () => {
  const t = new StatusTracker()
  const sid = "ses_1"
  t.handle({ type: "session.execution.started", data: { sessionID: sid } })
  assert.deepEqual(t.handle({ type: "session.execution.interrupted", data: { sessionID: sid } }), [
    { sessionID: sid, state: "idle" },
  ])
  assert.deepEqual(t.handle({ type: "session.idle", data: { sessionID: sid } }), [])
  assert.deepEqual(t.handle({ type: "session.deleted", data: { sessionID: sid } }), [
    { sessionID: sid, state: null },
  ])
  assert.equal(t.size, 0)
  t.handle({ type: "session.execution.started", data: { sessionID: sid } })
  assert.deepEqual(t.handle({ type: "session.archived", data: { sessionID: sid } }), [
    { sessionID: sid, state: null },
  ])
})
