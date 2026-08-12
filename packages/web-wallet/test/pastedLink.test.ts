import { describe, expect, it, vi } from "vitest"

// The codec is the sdk's (fail-closed, own tests); here it just accepts a marker fragment.
vi.mock("@obsidion/sdk", () => ({
  decodePaylinkInline: (fragment: string) => {
    if (fragment !== VALID) throw new Error("Invalid paylink link")
    return {}
  },
}))

const VALID = "AaBb123-_"

import { pastedLinkRoute } from "../src/features/paylink/pastedLink"

describe("pastedLinkRoute", () => {
  it("routes a mobile claim URL, a web link URL, and a bare fragment", () => {
    for (const text of [
      `https://paylink.zk.money/claim#${VALID}`,
      `https://wallet.zk.money/link#${VALID}`,
      ` ${VALID} `,
    ]) {
      expect(pastedLinkRoute(text)).toBe(`/link#${VALID}`)
    }
  })

  it("rejects text that does not decode as a paylink", () => {
    for (const text of ["", "   ", "hello", "https://paylink.zk.money/claim#garbage", "#"]) {
      expect(pastedLinkRoute(text)).toBeNull()
    }
  })
})
