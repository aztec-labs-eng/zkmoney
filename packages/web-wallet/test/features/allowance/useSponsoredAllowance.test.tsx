/**
 * The allowance belongs to the signed-in account on the current deployment. Switching account shows
 * nothing of the previous one's, even for the render before the new read starts.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WebWalletConfig } from "../../../src/config/env"

const { readSponsoredAllowance } = vi.hoisted(() => ({
  readSponsoredAllowance: vi.fn(),
}))
vi.mock("../../../src/features/allowance/readAllowance", () => ({ readSponsoredAllowance }))
vi.mock("../../../src/features/allowance/readAllowanceUsage", () => ({
  readAllowanceUsage: vi.fn(async () => undefined),
}))

const { useSponsoredAllowance } = await import(
  "../../../src/features/allowance/useSponsoredAllowance"
)
const { closeSession } = await import("../../../src/session/session")
const { openTestSession } = await import("../../support/session")
const { setIdentity } = await import("../../support/identity")

const config = {
  network: "sandbox",
  oxideProfile: { portal: "0xportal" },
  claimFpcAddress: "0xfpc",
} as WebWalletConfig

/** The session the account at `address` is signed in to, its identity saved. */
const signIn = async (address: string) => {
  closeSession()
  openTestSession({ wallet: {}, contractService: {}, account: account(address), config })
  await setIdentity({ address })
}

const account = (address: string) => ({ getAddress: () => ({ toString: () => address }) })
const legacy = (uses: number) => ({
  fpcAddress: "0xfpc",
  railId: 1,
  allowance: { subscribed: true, uses, maxTx: 100, refillPeriod: 86_400 },
})

const seen: string[] = []
function Probe({ active = true }: { active?: boolean }) {
  const { snapshot } = useSponsoredAllowance(active)
  seen.push(
    snapshot.status === "ready" && snapshot.state.kind === "available"
      ? `${snapshot.scope}:${snapshot.state.available}`
      : snapshot.status,
  )
  return null
}

let root: Root
beforeEach(() => {
  seen.length = 0
  root = createRoot(document.createElement("div"))
})
afterEach(async () => {
  await act(async () => root.unmount())
})

describe("useSponsoredAllowance", () => {
  it("never renders one account's allowance under another", async () => {
    await signIn("0xalice")
    readSponsoredAllowance.mockResolvedValueOnce(legacy(7))
    await act(async () => root.render(<Probe />))
    expect(seen.at(-1)).toBe("0xalice|sandbox|0xportal|0xfpc:7")

    seen.length = 0
    await signIn("0xbob")
    readSponsoredAllowance.mockReturnValueOnce(new Promise(() => {}))
    await act(async () => root.render(<Probe />))
    expect(seen).not.toContain("0xalice|sandbox|0xportal|0xfpc:7")
    expect(seen.at(-1)).toBe("loading")
  })
})
