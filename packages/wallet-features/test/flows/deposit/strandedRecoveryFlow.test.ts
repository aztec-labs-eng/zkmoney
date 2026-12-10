// @vitest-environment node
/** The Settings recovery's check: what it found or why it failed, once at a time, and nothing after the modal closed. */
import { describe, expect, it, vi } from "vitest"
import { ContractFunctionZeroDataError, HttpRequestError, type Address } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type SipaDeposit } from "@obsidion/front-core/headless"
import { openStrandedRecoveryFlow } from "../../../src/flows/deposit/strandedRecoveryFlow"
import type { StrandedSession, StrandedToken } from "../../../src/flows/deposit/strandedToken"

const SIPA = `0x${"5a".repeat(20)}` as Address
const TOKEN = `0x${"7c".repeat(20)}` as Address
const FOUND: StrandedToken = {
  record: { sipaAddress: SIPA } as SipaDeposit,
  token: { address: TOKEN, symbol: "DAI", decimals: 18 },
  balance: "1.5",
}
const ASKED = { sipa: SIPA, token: TOKEN, previousVersion: false }

function world(networkKnown = true) {
  const reads: { resolve(found: StrandedToken): void; reject(e: unknown): void }[] = []
  const read = vi.fn(
    () => new Promise<StrandedToken>((resolve, reject) => reads.push({ resolve, reject })),
  )
  const flow = openStrandedRecoveryFlow({
    session: {} as StrandedSession,
    networkId: memoryStore<string | undefined>(networkKnown ? "sepolia" : undefined).readonly,
    previousVersion: () => async () => undefined as never,
    read,
  })
  const modal = new AbortController()
  flow.start(modal.signal)
  return { flow, reads, read, modal }
}

describe("the stranded token check", () => {
  it("shows what the check found", async () => {
    const { flow, reads } = world()
    const checked = flow.check(ASKED)
    expect(flow.state.get()).toEqual({ checking: true })
    reads[0]!.resolve(FOUND)
    await checked
    expect(flow.state.get()).toEqual({ checking: false, found: FOUND })
  })

  it("shows a failure until the next check starts, and runs one check at a time", async () => {
    const { flow, reads, read } = world()
    const failure = new WalletError("recovery.noDeposit")
    const first = flow.check(ASKED)
    reads[0]!.reject(failure)
    await first
    expect(flow.state.get()).toEqual({ checking: false, failure })

    void flow.check(ASKED)
    void flow.check(ASKED)
    expect(flow.state.get()).toEqual({ checking: true })
    expect(read).toHaveBeenCalledTimes(2)
  })

  it("checks nothing before the network is known", async () => {
    const { flow, read } = world(false)
    await flow.check(ASKED)
    expect(flow.state.get()).toEqual({ checking: false })
    expect(read).not.toHaveBeenCalled()
  })

  it("picks up a previous version search where it stopped, for the same address only", async () => {
    // A search that holds the address at daily nonce 300 and covers 130 nonces a pass.
    const read = vi.fn(
      async (_s: unknown, sipa: Address, _t: unknown, _n: unknown, _o: unknown, from = 0) => {
        const next = from + 130
        if (sipa === SIPA && from <= 300 && 300 < next) return FOUND
        throw new WalletError("recovery.searchIncomplete", undefined, {
          data: { next: String(next), count: String(next) },
        })
      },
    )
    const flow = openStrandedRecoveryFlow({
      session: {} as StrandedSession,
      networkId: memoryStore<string | undefined>("sepolia").readonly,
      previousVersion: () => async () => undefined as never,
      read,
    })
    flow.start(new AbortController().signal)
    const asked = { ...ASKED, previousVersion: true }
    const stopped = () => (flow.state.get().failure as WalletError).data?.next

    await flow.check(asked)
    await flow.check({ ...asked, sipa: `0x${"6b".repeat(20)}` as Address })
    expect(stopped()).toBe("130")
    await flow.check(asked)
    await flow.check(asked)
    expect(stopped()).toBe("260")
    await flow.check(asked)
    expect(flow.state.get().found).toBe(FOUND)
  })

  it("drops a result that lands after the modal closed", async () => {
    const { flow, reads, modal } = world()
    const checked = flow.check(ASKED)
    modal.abort()
    reads[0]!.resolve(FOUND)
    await checked
    expect(flow.state.get().found).toBeUndefined()
  })
})

describe("the stranded token's balance read", () => {
  /** A session holding the address's record, over an L1 whose balance read fails with `failure`. */
  function check(failure: Error) {
    const session = {
      identity: memoryStore({ value: null, loaded: true, failed: false }).readonly,
      sipaDeposits: {
        get: async () => ({ sipaAddress: SIPA, l1ChainId: 1, messageSecret: "0x01" }),
      },
      sipaKeys: null,
      sipaAddresses: null,
      page: {
        config: { l1ChainId: 1 },
        chain: { l1Client: () => ({ readContract: () => Promise.reject(failure) }) },
      },
    } as unknown as StrandedSession
    const flow = openStrandedRecoveryFlow({
      session,
      networkId: memoryStore<string | undefined>("sepolia").readonly,
      previousVersion: () => async () => undefined as never,
    })
    flow.start(new AbortController().signal)
    return flow.check(ASKED).then(() => flow.state.get().failure)
  }

  it("fails with recovery.tokenUnread when the node doesn't answer", async () => {
    const failure = await check(new HttpRequestError({ url: "http://rpc.test" }))
    expect(failure).toMatchObject({ code: "recovery.tokenUnread" })
  })

  it("fails with recovery.notErc20 when the address answers without a balance", async () => {
    const failure = await check(new ContractFunctionZeroDataError({ functionName: "balanceOf" }))
    expect(failure).toMatchObject({ code: "recovery.notErc20" })
  })
})
