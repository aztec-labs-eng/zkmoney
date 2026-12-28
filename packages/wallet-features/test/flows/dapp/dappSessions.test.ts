// @vitest-environment node
import { describe, expect, it } from "vitest"
import { DappSessions } from "../../../src/flows/dapp/dappSessions"

const adapter = () => ({ ended: new AbortController() })
const A = { sessionId: "s1", appId: "app-a", origin: "https://a.example" }
const B = { sessionId: "s2", appId: "app-b", origin: "https://b.example" }

describe("DappSessions", () => {
  it("gives a message an adapter only when it names the live session's app", () => {
    const sessions = new DappSessions<ReturnType<typeof adapter>>()
    const a = adapter()
    sessions.start(A, a)
    expect(sessions.adapterFor("app-a")).toBe(a)
    expect(sessions.adapterFor("app-b")).toBeUndefined()
  })

  it("ends the session before a new one, so the two never run together", () => {
    const sessions = new DappSessions<ReturnType<typeof adapter>>()
    const a = adapter()
    const b = adapter()
    sessions.start(A, a)
    expect(sessions.start(B, b)).toEqual(A)
    expect(a.ended.signal.aborted).toBe(true)
    expect(sessions.adapterFor("app-a")).toBeUndefined()
    // The replaced session's own end changes nothing for the live one.
    expect(sessions.end(A.sessionId)).toBe(false)
    expect(sessions.adapterFor("app-b")).toBe(b)
  })

  it("stops the live adapter when its session ends", () => {
    const sessions = new DappSessions<ReturnType<typeof adapter>>()
    const a = adapter()
    sessions.start(A, a)
    expect(sessions.end(A.sessionId)).toBe(true)
    expect(a.ended.signal.aborted).toBe(true)
    expect(sessions.current()).toBeUndefined()
  })
})
