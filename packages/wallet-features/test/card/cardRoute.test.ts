/** The built-in test program: only on a staging preview or a local page, never on a production host. */
import { describe, expect, it } from "vitest"
import {
  BUILT_IN_TEST_PROGRAM,
  cardProgramOf,
  isPreviewHost,
  type CardProgramRef,
} from "../../src/card/cardRoute"

const session = (cardProgram?: CardProgramRef) => ({
  page: { config: { features: { cardProgram } } },
})

describe("the card program of a page", () => {
  it.each(["wallet-pr-123.staging.zk.money", "localhost"])(
    "falls back to the test program on %s",
    (host) => {
      expect(cardProgramOf(session(), host)).toBe(BUILT_IN_TEST_PROGRAM)
      expect(BUILT_IN_TEST_PROGRAM).toEqual({
        cardApiUrl: "https://card-api.dev.zk.money",
        simUrl: "https://card-sim.dev.zk.money",
        l2: "test",
      })
    },
  )

  it.each([
    "zk.money",
    "wallet.zk.money",
    "wallet.staging.zk.money",
    "wallet-pr-1.staging.zk.money.evil.example",
    "evil-wallet-pr-1.staging.zk.money",
    "wallet-pr-1.zk.money",
    undefined,
  ])("has no program on %s", (host) => {
    expect(isPreviewHost(host)).toBe(false)
    expect(cardProgramOf(session(), host)).toBeUndefined()
  })

  it("prefers the profile's program on a preview host", () => {
    const own = { cardApiUrl: "https://card.example" }
    expect(cardProgramOf(session(own), "localhost")).toBe(own)
  })
})
