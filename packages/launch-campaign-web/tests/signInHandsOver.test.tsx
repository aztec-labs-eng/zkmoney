// @vitest-environment jsdom
/**
 * The campaign signs nobody back in: an account lives in the wallet, so every "Sign in" here
 * hands over to it.
 */
import { afterEach, describe, expect, it, vi } from "vitest"

const { openWalletEnter } = await import("../src/registration/handoff")

const withStubbedAssign = (run: (assign: ReturnType<typeof vi.fn>) => void) => {
  const assign = vi.fn()
  const real = window.location
  Object.defineProperty(window, "location", { configurable: true, value: { ...real, assign } })
  try {
    run(assign)
  } finally {
    Object.defineProperty(window, "location", { configurable: true, value: real })
  }
}

afterEach(() => vi.unstubAllEnvs())

describe("openWalletEnter", () => {
  it("sends the user to the wallet's own sign-in", () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.staging.zk.money/")
    withStubbedAssign((assign) => {
      openWalletEnter()
      expect(assign).toHaveBeenCalledWith("https://wallet.staging.zk.money/enter")
    })
  })

  it("names the tag it knows, so the wallet asks for nothing", () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.staging.zk.money")
    withStubbedAssign((assign) => {
      openWalletEnter("alice")
      expect(assign).toHaveBeenCalledWith("https://wallet.staging.zk.money/enter?handle=alice")
    })
  })
})
