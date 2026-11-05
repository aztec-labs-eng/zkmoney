/**
 * A ticket registration's speed starts on Faster, and its burn tips the prover only when that is
 * worth it and the note still covers the burn with the tip; Standard, a failed or a stalled quote, or
 * a tap that goes ahead before the quote, decides none.
 */
import { act } from "react"
import { createRoot, type Root } from "react-dom/client"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import type { WithdrawalSpeedupEstimate, WithdrawalSpeedupNode } from "@obsidion/front-core"
import type { ProverTipQuote } from "@obsidion/sdk"
import {
  afterGate,
  REGISTRATION_TIP_BLOCKED_COPY,
  useRegistrationSpeed,
  type RegistrationSpeed,
} from "../../../src/features/paylink/registrationProverTip"
import { closeSession } from "../../../src/session/session"
import { openTestSession } from "../../support/session"

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean
}

const dai = (n: number) => BigInt(Math.round(n * 100)) * 10n ** 16n
const NODE = {} as WithdrawalSpeedupNode
const TICKET = { fee: dai(0.5), min: 0n }
/** The source executor's withdrawal fee. */
const FEE = dai(0.1)
/** The burn with no tip. */
const BURN = dai(0.71)
const TIP = dai(0.4)
const loaded = (worstSpeedupSeconds: number, proverTip = TIP) => ({
  estimate: {
    epoch: 10,
    checkpointIndex: 3,
    standardEtaSeconds: 2_700,
    tippedEtaSeconds: 2_700 - worstSpeedupSeconds,
    worstSpeedupSeconds,
    speedupSeconds: worstSpeedupSeconds,
    confidence: "measured",
    pastTipCutoff: false,
  } as unknown as WithdrawalSpeedupEstimate,
  quote: { proverTip, gasPriceWei: 1n, usdPerEth: 1n, subsidy: 0n } as ProverTipQuote,
})

describe("useRegistrationSpeed", () => {
  let container: HTMLDivElement
  let root: Root
  let seen: RegistrationSpeed

  function Harness(props: Partial<Parameters<typeof useRegistrationSpeed>[0]>) {
    seen = useRegistrationSpeed({
      active: true,
      node: NODE,
      noteAmount: dai(4),
      schedule: TICKET,
      withdrawalFee: FEE,
      ...props,
    })
    return null
  }
  const render = (props: Partial<Parameters<typeof useRegistrationSpeed>[0]>) =>
    act(async () => {
      root.render(<Harness {...props} />)
    })

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    openTestSession()
    container = document.createElement("div")
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    closeSession()
  })

  it("falls back to Standard when the note cannot cover the tip", async () => {
    await render({ load: async () => loaded(600), noteAmount: BURN + TIP })
    expect(seen.outcome.blocked).toBe(REGISTRATION_TIP_BLOCKED_COPY)
    expect(seen.choice.speed).toBe("standard")
    expect(seen.proverTip).toBe(0n)
  })

  it("decides the shown tip with its speed and the fee it was priced with", async () => {
    await render({ load: async () => loaded(600) })
    expect(seen.decision).toEqual({ tip: TIP, speed: "faster", withdrawalFee: FEE, picks: 0 })
    expect(seen.settle()).toEqual(seen.decision)
  })

  it("settles a tap before the quote on Standard, and a later quote keeps it", async () => {
    let answer: (value: ReturnType<typeof loaded>) => void = () => {}
    await render({ load: () => new Promise((resolve) => (answer = resolve)) })
    expect(seen.decision).toBeUndefined()
    let settled: unknown
    await act(async () => void (settled = seen.settle()))
    expect(settled).toEqual({ tip: 0n, speed: "standard", withdrawalFee: FEE, picks: 0 })
    expect(seen.choice.speed).toBe("standard")
    await act(async () => answer(loaded(600)))
    expect(seen.choice.offer?.proverTip).toBe(TIP)
    expect(seen.decision).toEqual({ tip: 0n, speed: "standard", withdrawalFee: FEE, picks: 0 })
  })

  it("counts the user's picks, but not a tap that settles before the quote", async () => {
    let answer: (value: ReturnType<typeof loaded>) => void = () => {}
    await render({ load: () => new Promise((resolve) => (answer = resolve)) })
    await act(async () => void seen.settle())
    await act(async () => answer(loaded(600)))
    expect(seen.decision?.picks).toBe(0)
    await act(async () => seen.choice.setSpeed("faster"))
    await act(async () => seen.choice.setSpeed("standard"))
    expect(seen.decision).toMatchObject({ speed: "standard", picks: 2 })
  })

  it("decides nothing while the schedule is unread, or while inactive", async () => {
    await render({ load: async () => loaded(600), schedule: undefined })
    expect(seen.decision).toBeUndefined()
    await render({ load: async () => loaded(600), active: false })
    expect(seen.decision).toBeUndefined()
  })
})

describe("afterGate", () => {
  const noted = { tip: 40n, speed: "faster" as const, withdrawalFee: 7n, picks: 0 }

  it("keeps the tap's decision through a quote that refreshed while the gate was open", () => {
    expect(afterGate(noted, { ...noted, tip: 90n })).toBe(noted)
    expect(afterGate(noted, undefined)).toBe(noted)
  })

  it("takes the user's latest pick at the gate, even back to the same speed", () => {
    const standard = { tip: 0n, speed: "standard" as const, withdrawalFee: 7n, picks: 1 }
    expect(afterGate(noted, standard)).toBe(standard)
    const backToFaster = { ...noted, tip: 20n, picks: 2 }
    expect(afterGate(noted, backToFaster)).toBe(backToFaster)
  })
})
