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

afterEach(() => {
  vi.unstubAllEnvs()
  sessionStorage.clear()
})

describe("openWalletEnter", () => {
  it("sends the user to this origin's wallet sign-in, carrying the intent this tab keeps", () => {
    withStubbedAssign((assign) => {
      openWalletEnter()
      const url = new URL(assign.mock.calls[0][0] as string, "http://localhost:3000")
      expect(assign.mock.calls[0][0]).toMatch(/^\/enter\?campaign=/)
      expect(url.pathname).toBe("/enter")
      const state = url.searchParams.get("campaign")
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(JSON.parse(sessionStorage.getItem("lcw.wallet-signin")!)).toMatchObject({ state })
    })
  })

  it("sends the user to a wallet served elsewhere when one is named", () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.staging.zk.money/")
    withStubbedAssign((assign) => {
      openWalletEnter()
      const url = new URL(assign.mock.calls[0][0] as string)
      expect(url.origin + url.pathname).toBe("https://wallet.staging.zk.money/enter")
      const state = url.searchParams.get("campaign")
      expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/)
      expect(JSON.parse(sessionStorage.getItem("lcw.wallet-signin")!)).toMatchObject({ state })
    })
  })

  it("mints a fresh intent for every sign-in", () => {
    vi.stubEnv("VITE_WALLET_URL", "https://wallet.staging.zk.money")
    const states = new Set<string | null>()
    withStubbedAssign((assign) => {
      openWalletEnter()
      openWalletEnter()
      for (const call of assign.mock.calls) {
        states.add(new URL(call[0] as string).searchParams.get("campaign"))
      }
    })
    expect(states.size).toBe(2)
  })
})
