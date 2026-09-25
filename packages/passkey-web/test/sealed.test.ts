import { describe, expect, it } from "vitest"
import {
  handoffCookie,
  isHandoffKeyMessage,
  openHandoff,
  readHandoffCookie,
  sealHandoff,
} from "../src/bridge/sealed.js"

describe("sealed hand-off", () => {
  it("opens only with its own key and untampered ciphertext", async () => {
    const message = { v: 1, candidates: { first: `0x${"11".repeat(32)}` } }
    const { key, sealed } = await sealHandoff(message)
    expect(await openHandoff(key, sealed)).toEqual(message)
    expect(await openHandoff((await sealHandoff(message)).key, sealed)).toBeNull()
    const flipped = sealed.slice(0, -2) + (sealed.endsWith("A") ? "BB" : "AA")
    expect(await openHandoff(key, flipped)).toBeNull()
    expect(await openHandoff("short", sealed)).toBeNull()
  })

  it("writes and reads the host-only key cookie", () => {
    expect(handoffCookie("k", true)).toBe(
      "__Host-zkm_handoff=k; Path=/; Max-Age=600; SameSite=Strict; Secure",
    )
    expect(handoffCookie("", false, 0)).toBe("zkm_handoff=; Path=/; Max-Age=0; SameSite=Strict")
    expect(readHandoffCookie("a=1; __Host-zkm_handoff=abc_-; b=2", true)).toBe("abc_-")
    // An unprefixed cookie of the same name is another host's, tossed onto the shared domain.
    expect(readHandoffCookie("zkm_handoff=abc", true)).toBeNull()
    expect(readHandoffCookie("__Host-zkm_handoff=", true)).toBeNull()
  })

  it("recognizes the key frame's message", () => {
    expect(isHandoffKeyMessage({ v: 1, type: "handoff-key", key: "k" })).toBe(true)
    expect(isHandoffKeyMessage({ v: 1, type: "handoff-key", key: null })).toBe(true)
    expect(isHandoffKeyMessage({ v: 1, type: "handoff-material", key: "k" })).toBe(false)
  })
})
