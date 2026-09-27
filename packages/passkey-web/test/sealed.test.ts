import { describe, expect, it } from "vitest"
import {
  handoffCookie,
  openHandoff,
  readHandoffCookie,
  sealHandoff,
  sharedCookieDomain,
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

  it("names the domain both hosts share", () => {
    expect(sharedCookieDomain("launch.zk.money", "wallet.zk.money")).toBe("zk.money")
    expect(sharedCookieDomain("pr-7.launch.staging.zk.money", "wallet-pr-7.staging.zk.money")).toBe(
      "staging.zk.money",
    )
    expect(sharedCookieDomain("localhost", "localhost")).toBe("")
    expect(sharedCookieDomain("a.example.com", "b.other.com")).toBeNull()
  })

  it("writes and reads the key cookie", () => {
    expect(handoffCookie("k", "zk.money", true)).toBe(
      "__Secure-zkm_handoff=k; Path=/; Max-Age=600; SameSite=Strict; Domain=zk.money; Secure",
    )
    expect(handoffCookie("", "", false, 0)).toBe("zkm_handoff=; Path=/; Max-Age=0; SameSite=Strict")
    expect(readHandoffCookie("a=1; __Secure-zkm_handoff=abc_-; b=2", true)).toBe("abc_-")
    expect(readHandoffCookie("zkm_handoff=abc", true)).toBeNull()
    expect(readHandoffCookie("__Secure-zkm_handoff=", true)).toBeNull()
  })
})
