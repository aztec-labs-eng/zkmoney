// The balance the app is shown: Main's stored read, complete once read after the deposits settled.
// And what a deposit pass waits for before it reads the account's events.
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  createCatchUp,
  createMilestones,
  DEPOSITS_WAIT_MS,
  fixed,
  type BalanceEntry,
  type SipaDiscovery,
} from "@obsidion/front-core/headless"
import type { ContractService, ObsidionWallet } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  depositsReplayedOrWaited,
  depositsSettled,
  scanDiscovery,
  shownBalance,
} from "../src/app/session"

const DAI = { symbol: "DAI", decimals: 18 }
const read = (readAt?: number): BalanceEntry => ({ scope: "s", token: "t", atomic: 5n, readAt })

describe("shownBalance", () => {
  it("shows nothing before Main's first read", () => {
    expect(shownBalance(undefined, 10, DAI)).toBeUndefined()
  })

  it("is complete only for a read after the deposits settled", () => {
    expect(shownBalance(read(20), 10, DAI)).toEqual({ atomic: "5", ...DAI, complete: true })
    expect(shownBalance(read(10), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(5), 10, DAI)?.complete).toBe(false)
    expect(shownBalance(read(), 10, DAI)?.complete).toBe(false)
  })

  it("is incomplete while a deposit pass fell short or a sweep settles", () => {
    expect(shownBalance(read(20), undefined, DAI)?.complete).toBe(false)
  })
})

describe("depositsSettled", () => {
  const none = { records: [] }
  const waiting = { records: [{ phase: "claimed" }, { phase: "pendingClaim" }] }

  it("holds nothing until the claim replayed every deposit", () => {
    expect(depositsSettled(false, none, undefined)).toBeUndefined()
    expect(depositsSettled(true, none, undefined)).toBe(0)
  })

  it("holds nothing while a swept deposit waits on L2", () => {
    expect(depositsSettled(true, waiting, 30)).toBeUndefined()
  })

  it("dates from the claim's last balance read", () => {
    expect(depositsSettled(true, { records: [{ phase: "claimed" }] }, 30)).toBe(30)
  })
})

describe("depositsReplayedOrWaited", () => {
  const milestones = () => createMilestones({ catchUp: createCatchUp(), sinceLoad: () => 0 })

  it("ends once the replay runs", async () => {
    const m = milestones()
    m.mark("firstBalance")
    const over = depositsReplayedOrWaited(m, new AbortController().signal)
    m.mark("depositsReplayed")
    await expect(over).resolves.toBe(true)
    m.stop()
  })

  it("ends the web's wait after the first balance when no replay comes", async () => {
    vi.useFakeTimers()
    try {
      const m = milestones()
      let over: boolean | undefined
      void depositsReplayedOrWaited(m, new AbortController().signal).then((v) => (over = v))
      m.mark("firstBalance")
      await vi.advanceTimersByTimeAsync(DEPOSITS_WAIT_MS - 1)
      expect(over).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(over).toBe(true)
      m.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("scanDiscovery", () => {
  // Mainnet's table rows: Main's token and the two Savings share tokens.
  const OXDAI = "0x11d2bed21a36289fd6f6a6af93a546b5be7115caf957f0f700f42d56e25fe0a3"
  const OXSTEAKUSDC = "0x0860d00c9f0c9c2dbf4003c0c19dc0a3b372dd92234c0ec8c320de659bc03775"
  const OXSUSDS = "0x2905e147613fbf166db8a599524724b1fedce4d97caaf55a9d9b174ba2dc18ac"
  const FOUND = { broadcaster: {} } as SipaDiscovery

  /**
   * A PXE that holds each token's immutables once stored. A store waits for `held`, and
   * `failOnce`'s first store fails.
   */
  function pxe({ held, failOnce }: { held?: Promise<void>; failOnce?: string } = {}) {
    const stored = new Set<string>()
    let failed = false
    const wallet = {
      async ensureTokenImmutablesStored(_contracts: ContractService, token: AztecAddress) {
        await held
        const key = token.toString()
        if (key === failOnce && !failed) {
          failed = true
          throw new Error(`the immutables of ${key} could not be read`)
        }
        stored.add(key)
      },
    }
    const discovery = scanDiscovery({
      wallet: fixed("wallet", wallet as unknown as ObsidionWallet),
      contractService: fixed("contractService", {} as ContractService),
      rows: async () => [OXDAI, OXSTEAKUSDC, OXSUSDS].map((l2Token) => ({ l2Token })),
      discovery: () => fixed("sipaDiscovery", FOUND),
    })
    return { stored, discovery }
  }

  it("is ready only once every row's token holds its immutables", async () => {
    let release = () => {}
    const { stored, discovery } = pxe({ held: new Promise((resolve) => (release = resolve)) })
    let ready = false
    const found = discovery()
      .ready()
      .then((value) => ((ready = true), value))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(ready).toBe(false)
    release()
    await expect(found).resolves.toBe(FOUND)
    expect([...stored].sort()).toEqual([OXDAI, OXSTEAKUSDC, OXSUSDS].sort())
  })

  it("stores a token whose store failed again when the next pass asks", async () => {
    const { stored, discovery } = pxe({ failOnce: OXSUSDS })
    await expect(discovery().ready()).rejects.toThrow(OXSUSDS)
    await expect(discovery().ready()).resolves.toBe(FOUND)
    expect(stored.has(OXSUSDS)).toBe(true)
  })
})
