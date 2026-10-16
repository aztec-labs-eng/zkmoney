import { act } from "react"
import { createRoot } from "react-dom/client"
import { expect, it, vi } from "vitest"
const state = vi.hoisted(() => ({ sign: vi.fn(), claim: vi.fn() }))
vi.mock("@obsidion/front-core", () => ({
  useAccountContext: () => ({ obsidionAccount: { getAddress: () => "owner" } }),
}))
vi.mock("../src/features/deposit/l1Wallet", () => ({ isWalletRejection: () => false }))
vi.mock("../src/features/onboarding/pastUserClaim", () => ({
  claimPastUser: state.claim,
  provePastUserForGrant: vi.fn(),
  PastUserAlreadyUsedError: class extends Error {},
}))
vi.mock("../src/features/onboarding/pastUserProver", () => ({
  signPastUserMessage: state.sign,
  NotPastUserError: class extends Error {},
}))
const { usePastUserCheck } = await import("../src/features/onboarding/usePastUserCheck")
it("starts only one signature and proof when the verify action repeats before it finishes", async () => {
  let sign!: (signature: string) => void
  state.sign.mockReturnValueOnce(
    new Promise((resolve) => {
      sign = resolve
    }),
  )
  state.claim.mockResolvedValue(undefined)
  const el = document.createElement("div")
  const root = createRoot(el)
  let check!: ReturnType<typeof usePastUserCheck>["check"]
  function Probe() {
    const result = usePastUserCheck()
    check = result.check
    return <output>{result.state.step}</output>
  }
  try {
    await act(async () => root.render(<Probe />))
    await act(async () => {
      check("0xaa")
      check("0xaa")
    })
    expect(state.sign).toHaveBeenCalledTimes(1)
    await act(async () => sign("0xbb"))
    expect(state.claim).toHaveBeenCalledTimes(1)
    expect(el.textContent).toBe("confirmed")
  } finally {
    await act(async () => root.unmount())
    sessionStorage.clear()
  }
})
