import assert from "node:assert/strict"
import { test } from "node:test"
import { sessionCalls, sessionNames } from "./sessionAccessor.mjs"

test("counts calls through a static import, an alias and a dynamic import", () => {
  const text = [
    'import { session, useSession } from "../../session/session"',
    'import { session as current } from "../session/session"',
    'const { session: open } = await import("../../src/session/session")',
    "session(); current(); current(); open()",
    '(await import("../../src/session/session")).session()',
  ].join("\n")
  assert.deepEqual(sessionNames(text), ["session", "current", "open"])
  assert.equal(sessionCalls(text), 5)
})

test("counts reads through the whole module and calls spaced apart", () => {
  const text = [
    'import * as current from "../../session/session"',
    'const mod = await import("../../src/session/session")',
    'import { session } from "../session/session"',
    "current.session(); current.openedSession.get(); mod . session ( )",
    '(await import("../../src/session/session")).openedSession.get()',
    "session ()",
  ].join("\n")
  assert.equal(sessionCalls(text), 5)
})

test("counts openedSession reads outside React, not its subscription", () => {
  const text = [
    'import { openedSession } from "../../session/session"',
    "const a = openedSession.get()?.milestones",
    "const b = openedSession\n  .get()",
    "const c = useStore(openedSession)",
  ].join("\n")
  assert.equal(sessionCalls(text), 2)
})

test("ignores a type import, another module's session and a function of that name", () => {
  const text = [
    'import type { Session } from "../session/session"',
    'import { session } from "../dev/demoFlag"',
    'import { useSession, type Session } from "./session"',
    "session()",
  ].join("\n")
  assert.equal(sessionCalls(text), 0)
})
