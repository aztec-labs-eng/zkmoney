/**
 * A ticket registration's burn tips the prover only when that is worth it and the note still covers
 * the burn with the tip; every other outcome, a failed or stalled quote included, commits none.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WithdrawalSpeedupEstimate, WithdrawalSpeedupNode } from "@obsidion/front-core"
import type { ProverTipQuote } from "@obsidion/sdk"
import {
  loadRegistrationOffer,
  registrationProverTip,
  useRegistrationProverTip,
} from "../src/features/paylink/registrationProverTip"
import type { FasterWithdrawal } from "../src/features/withdraw/useFasterWithdrawal"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const NODE = {} as WithdrawalSpeedupNode
const TICKET = { fee: dai(0.5), min: 0n }
const CUTS = { withdrawalCut: dai(0.1), depositCut: dai(0.1) }
/** The burn at these cuts with no tip. */
const BURN = dai(0.81)
const TIP = dai(0.4)
const offer = (worstSpeedupSeconds: number, proverTip = TIP): FasterWithdrawal => ({
  proverTip,
  standardEtaSeconds: 2_700,
  tippedEtaSeconds: 2_700 - worstSpeedupSeconds,
  worstSpeedupSeconds,
})
const loaded = (worstSpeedupSeconds: number, proverTip = TIP) => ({
  estimate: {
    epoch: 10,
    checkpointIndex: 3,
    standardEtaSeconds: 2_700,
    tippedEtaSeconds: 2_700 - worstSpeedupSeconds,
    worstSpeedupSeconds,
    speedupSeconds: worstSpeedupSeconds,
    confidence: "measured",
  } as unknown as WithdrawalSpeedupEstimate,
  quote: { proverTip, gasPriceWei: 1n, usdPerEth: 1n, subsidy: 0n } as ProverTipQuote,
})

describe("registrationProverTip", () => {
  it("tips when the speedup is worth it and the note covers the tipped burn", () => {
    expect(registrationProverTip(offer(600), dai(3), TICKET, CUTS)).toBe(TIP)
  })

  it("tips nothing when the speedup is not worth it", () => {
    expect(registrationProverTip(offer(30), dai(3), TICKET, CUTS)).toBe(0n)
  })

  it("tips nothing when the tip would leave the note short, though the burn alone is covered", () => {
    expect(registrationProverTip(offer(600), BURN + TIP, TICKET, CUTS)).toBe(0n)
    expect(registrationProverTip(offer(600), BURN + TIP + 1n, TICKET, CUTS)).toBe(TIP)
  })

  it("tips nothing without an offer or a note amount", () => {
    expect(registrationProverTip(undefined, dai(3), TICKET, CUTS)).toBe(0n)
    expect(registrationProverTip(offer(600), undefined, TICKET, CUTS)).toBe(0n)
  })
})

describe("loadRegistrationOffer", () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it("makes no offer when the quote fails or its tip is zero", async () => {
    expect(await loadRegistrationOffer(NODE, async () => loaded(600))).toEqual(offer(600))
    expect(await loadRegistrationOffer(NODE, async () => loaded(600, 0n))).toBeUndefined()
    expect(
      await loadRegistrationOffer(NODE, async () => Promise.reject(new Error("rpc down"))),
    ).toBeUndefined()
  })

  it("makes no offer when the quote stalls", async () => {
    vi.useFakeTimers()
    const pending = loadRegistrationOffer(NODE, () => new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(await pending).toBeUndefined()
  })
})

describe("useRegistrationProverTip", () => {
  let container: HTMLDivElement
  let root: Root
  let tip: bigint | undefined
  const onCommit = vi.fn((_tip: bigint) => {})

  function Harness(props: Partial<Parameters<typeof useRegistrationProverTip>[0]>) {
    tip = useRegistrationProverTip({
      active: true,
      node: NODE,
      noteAmount: dai(3),
      schedule: TICKET,
      cuts: CUTS,
      onCommit,
      ...props,
    })
    return null
  }
  const render = (props: Partial<Parameters<typeof useRegistrationProverTip>[0]>) =>
    act(async () => {
      root.render(<Harness {...props} />)
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    tip = undefined
    onCommit.mockClear()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it("quotes once, commits the decision, and holds it once inactive", async () => {
    const load = vi.fn(async () => loaded(600))
    await render({ load })
    expect(tip).toBe(TIP)
    expect(onCommit).toHaveBeenCalledOnce()
    expect(onCommit).toHaveBeenCalledWith(TIP)
    await render({ load, active: false })
    expect(tip).toBe(TIP)
    expect(load).toHaveBeenCalledOnce()
    expect(onCommit).toHaveBeenCalledOnce()
  })

  it("commits the same tip again once its target appears", async () => {
    const load = vi.fn(async () => loaded(600))
    await render({ load })
    await render({ load, commitKey: "account:tag" })
    expect(onCommit).toHaveBeenCalledTimes(2)
    expect(onCommit).toHaveBeenLastCalledWith(TIP)
    expect(load).toHaveBeenCalledOnce()
  })

  it("commits no tip when the offer is not worth it", async () => {
    await render({ load: async () => loaded(30) })
    expect(tip).toBe(0n)
    expect(onCommit).toHaveBeenCalledWith(0n)
  })

  it("decides nothing while the quote is out or the cuts are unread", async () => {
    await render({ load: () => new Promise(() => {}) })
    expect(tip).toBeUndefined()
    await render({ load: async () => loaded(600), cuts: undefined })
    expect(tip).toBeUndefined()
    expect(onCommit).not.toHaveBeenCalled()
  })

  it("reads nothing while inactive", async () => {
    const load = vi.fn(async () => loaded(600))
    await render({ load, active: false })
    expect(tip).toBeUndefined()
    expect(load).not.toHaveBeenCalled()
  })
})
