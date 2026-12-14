// @vitest-environment node
/** The Settings recovery's check: what it found or why it failed, once at a time, and nothing after the modal closed. */
import { describe, expect, it, vi } from "vitest"
import { ContractFunctionZeroDataError, HttpRequestError, type Address } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type SipaDeposit } from "@obsidion/front-core/headless"
import {
  openStrandedRecoveryFlow,
  type StrandedRecoveryDeps,
} from "../../../src/flows/deposit/strandedRecoveryFlow"
import type { StrandedSession, StrandedToken } from "../../../src/flows/deposit/strandedToken"

const SIPA = `0x${"5a".repeat(20)}` as Address
const TOKEN = `0x${"7c".repeat(20)}` as Address
const FOUND: StrandedToken = {
  record: { sipaAddress: SIPA } as SipaDeposit,
  token: { address: TOKEN, symbol: "DAI", decimals: 18 },
  balance: "1.5",
}
const ASKED = { sipa: SIPA, token: TOKEN, previousVersion: false }

function world(networkKnown = true, search?: StrandedRecoveryDeps["read"]) {
  const reads: { resolve(found: StrandedToken): void; reject(e: unknown): void }[] = []
  const read = vi.fn(
    search ??
      (() => new Promise<StrandedToken>((resolve, reject) => reads.push({ resolve, reject }))),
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

  /**
   * A previous version search that holds the address at daily nonce 300 and covers 130 nonces a
   * pass. With `blip`, the first pass after the first one fails.
   */
  function search(blip: boolean): NonNullable<StrandedRecoveryDeps["read"]> {
    let blipped = !blip
    return async (_session, sipa, _token, _network, previousVersion, from = 0) => {
      if (!previousVersion) throw new WalletError("recovery.noDeposit")
      if (from > 0 && !blipped) {
        blipped = true
        throw new WalletError("recovery.previousVersionUnreadable")
      }
      const searched = from + 130
      if (sipa.toLowerCase() === SIPA && from <= 300 && 300 < searched) return FOUND
      throw new WalletError("recovery.searchIncomplete", undefined, {
        data: { searched: String(searched) },
      })
    }
  }

  const PREVIOUS = { ...ASKED, previousVersion: true }
  const OTHER = `0x${"6b".repeat(20)}` as Address
  it.each([
    ["the same check", true, PREVIOUS, false],
    ["a pass that failed", true, PREVIOUS, true],
    [
      "the address in capitals",
      true,
      { ...PREVIOUS, sipa: `0x${"5A".repeat(20)}` as Address },
      false,
    ],
    ["another address", false, { ...PREVIOUS, sipa: OTHER }, false],
    ["another token", false, { ...PREVIOUS, token: OTHER }, false],
    ["the switch off", false, ASKED, false],
  ])(
    "after %s, a previous version search that stopped resumes: %s",
    async (_, resumes, between, blip) => {
      const { flow } = world(true, search(blip))
      await flow.check(PREVIOUS)
      await flow.check(between)
      await flow.check(PREVIOUS)
      await flow.check(PREVIOUS)
      expect(flow.state.get().found).toBe(resumes ? FOUND : undefined)
    },
  )

  it("resumes a current version search that stopped, from where it stopped", async () => {
    const froms: number[] = []
    const { flow } = world(true, async (_session, _sipa, _token, _network, _previous, from = 0) => {
      froms.push(from)
      if (from <= 300 && 300 < from + 130) return FOUND
      throw new WalletError("recovery.currentSearchIncomplete", undefined, {
        data: { searched: String(from + 130) },
      })
    })

    await flow.check(ASKED)
    await flow.check(ASKED)
    await flow.check(ASKED)

    expect(froms).toEqual([0, 130, 260])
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
