import { afterEach, describe, expect, it, vi } from "vitest"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { LazySyncTarget } from "@obsidion/sdk"
import { paymentWarmTargets } from "../../src/flows/sessionTasks"

/** Resolves each target in turn, as the wallet's warm-up does, and keeps the ones it syncs. */
async function warmed(targets: LazySyncTarget[]) {
  const synced: [string, string[]][] = []
  for (const next of targets) {
    const target = await next()
    if (target) synced.push([target.contractAddress.toString(), target.scopes.map(String)])
  }
  return synced
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("paymentWarmTargets", async () => {
  const [account, token, current, retired, payer] = await Promise.all(
    [1, 2, 3, 4, 5].map(() => AztecAddress.random()),
  )
  const s = (a: AztecAddress) => a.toString()

  it("syncs the account, then the ClaimFPC the account last used, for the account alone", async () => {
    const railFpc = vi.fn(async () => current)
    const targets = paymentWarmTargets({
      account,
      token,
      lastFeeSponsor: () => ({ fpcAddress: retired }),
      railFpc,
    })
    expect(await warmed(targets())).toEqual([
      [s(account), [s(account)]],
      [s(retired), [s(account)]],
    ])
    expect(railFpc).not.toHaveBeenCalled()
  })

  it("syncs each contract, the token too, for a payer beside the account", async () => {
    const targets = paymentWarmTargets({
      account,
      token,
      lastFeeSponsor: () => ({ fpcAddress: retired, payer }),
      railFpc: async () => current,
    })
    const scopes = [s(payer), s(account)]
    expect(await warmed(targets())).toEqual([
      [s(account), scopes],
      [s(retired), scopes],
      [s(token), scopes],
    ])
  })

  it("syncs the registered rail's current ClaimFPC before any sponsored batch, reading it again only after a failed read", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {})
    const railFpc = vi
      .fn<() => Promise<AztecAddress>>()
      .mockRejectedValueOnce(new Error("manifest unreachable"))
      .mockResolvedValue(current)
    const targets = paymentWarmTargets({ account, token, lastFeeSponsor: () => undefined, railFpc })

    expect(await warmed(targets())).toEqual([[s(account), [s(account)]]])
    expect(warn).toHaveBeenCalledTimes(1)
    const synced = [
      [s(account), [s(account)]],
      [s(current), [s(account)]],
    ]
    expect(await warmed(targets())).toEqual(synced)
    expect(await warmed(targets())).toEqual(synced)
    expect(railFpc).toHaveBeenCalledTimes(2)
  })
})
