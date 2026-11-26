// @vitest-environment node
/** The Settings recovery's check: what it found or why it failed, once at a time, and nothing after the modal closed. */
import { describe, expect, it, vi } from "vitest"
import type { Address } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { memoryStore, type SipaDeposit } from "@obsidion/front-core/headless"
import { openStrandedRecoveryFlow } from "../../../src/flows/deposit/strandedRecoveryFlow"
import type {
  OpenSourceChain,
  StrandedSession,
  StrandedToken,
} from "../../../src/flows/deposit/strandedToken"

const SIPA = `0x${"5a".repeat(20)}` as Address
const TOKEN = `0x${"7c".repeat(20)}` as Address
const FOUND: StrandedToken = {
  record: { sipaAddress: SIPA } as SipaDeposit,
  token: { address: TOKEN, symbol: "DAI", decimals: 18 },
  balance: "1.5",
}
const ASKED = { sipa: SIPA, token: TOKEN, previousVersion: false }

const OPENER: OpenSourceChain = async () => undefined as never

function world(networkKnown = true) {
  const reads: { resolve(found: StrandedToken): void; reject(e: unknown): void }[] = []
  const read = vi.fn(
    (..._args: unknown[]) =>
      new Promise<StrandedToken>((resolve, reject) => reads.push({ resolve, reject })),
  )
  const flow = openStrandedRecoveryFlow({
    session: {} as StrandedSession,
    networkId: memoryStore<string | undefined>(networkKnown ? "sepolia" : undefined).readonly,
    previousVersion: () => OPENER,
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

  it("looks on the previous version only when asked", () => {
    const current = world()
    void current.flow.check(ASKED)
    const previous = world()
    void previous.flow.check({ ...ASKED, previousVersion: true })
    expect(current.read.mock.calls[0]![4]).toBeUndefined()
    expect(previous.read.mock.calls[0]![4]).toBe(OPENER)
  })

  it("checks nothing before the network is known", async () => {
    const { flow, read } = world(false)
    await flow.check(ASKED)
    expect(flow.state.get()).toEqual({ checking: false })
    expect(read).not.toHaveBeenCalled()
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
