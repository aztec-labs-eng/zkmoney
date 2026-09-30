import { describe, expect, it } from "vitest"
import { readWalletPresence, walletPresenceCookie } from "../src/bridge/walletPresence.js"

const jar = (assignment: string) => assignment.split(";")[0]!

describe("wallet presence cookie", () => {
  it("carries the wallet's tag to a host on the shared domain", () => {
    const cookie = walletPresenceCookie("Alice", "zk.money", true)
    expect(cookie).toContain("Domain=zk.money")
    expect(cookie).toContain("Secure")
    expect(readWalletPresence(`other=1; ${jar(cookie)}`, true)).toBe("alice")
    expect(readWalletPresence(jar(walletPresenceCookie("bob", "", false)), false)).toBe("bob")
  })

  it("deletes, and reads nothing it did not write", () => {
    expect(walletPresenceCookie(null, "", true)).toContain("Max-Age=0")
    expect(() => walletPresenceCookie("a;b", "", true)).toThrow()
    expect(readWalletPresence("__Secure-zkm_wallet=", true)).toBeNull()
    expect(readWalletPresence("__Secure-zkm_wallet=a.b", true)).toBeNull()
    // A plain-http page's cookie never stands in for the https one.
    expect(readWalletPresence("zkm_wallet=alice", true)).toBeNull()
  })
})
