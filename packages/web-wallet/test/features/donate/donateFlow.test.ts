/** The donate page's flow: the amount, the confirm sheet, and the donation's burn. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { passThroughScreener } from "@obsidion/front-core"
import type { DonationLink } from "@obsidion/sdk"
import {
  openDonateFlow,
  type DonateFlowDeps,
} from "../../../src/features/donate/DonateScreen/donateScreenFlow"
import {
  amountParam,
  donationMaxDollars,
  initialChoice,
  type DonateState,
} from "../../../src/features/donate/DonateScreen/donateTransition"
import type { WithdrawStage } from "@obsidion/wallet-features/engine/withdraw/withdrawGateway"

const LINK: DonationLink = { recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866", title: "SEAL" }
const dai = (amount: string) => parseUnits(amount, 18)
const FEE = dai("0.5")
const CANCELLED = new Error("the user closed the prompt")

function flowWith(
  send: (burn: bigint, onStage: (stage: WithdrawStage) => void) => Promise<unknown>,
  initial: Partial<DonateState> = {},
  /** Null while the fee is unpriced. */
  fee: bigint | null = FEE,
) {
  const sent: { link: DonationLink; burn: bigint }[] = []
  const windows: string[] = []
  const deps: DonateFlowDeps = {
    initial: { choice: initialChoice(undefined), confirming: false, failed: false, ...initial },
    send: async (link, burn, _screener, onStage) => {
      sent.push({ link, burn })
      return send(burn, onStage)
    },
    auth: {
      beginSigning: () => {
        windows.push("open")
        return new AbortController()
      },
      endSigning: () => void windows.push("closed"),
    },
    cancelled: (e) => e === CANCELLED,
  }
  const flow = openDonateFlow(deps, () => ({
    link: LINK,
    feeAtomic: fee ?? undefined,
    screener: passThroughScreener,
  }))
  return { flow, sent, windows }
}

describe("donate flow", () => {
  it("burns the donation plus the fee to the link's address, then shows it donated", async () => {
    const stages: (WithdrawStage | undefined)[] = []
    const { flow, sent, windows } = flowWith(async (_burn, onStage) => {
      onStage("proving")
      stages.push(flow.state.get().stage)
      expect(flow.state.get().confirming).toBe(false)
    })
    flow.preset(100)
    flow.confirm()
    await flow.submit()
    expect(sent).toEqual([{ link: LINK, burn: dai("100") + FEE }])
    expect(stages).toEqual(["proving"])
    expect(flow.state.get()).toMatchObject({ donated: 100, stage: undefined, confirming: false })
    expect(windows).toEqual(["open", "closed"])
  })

  it("donates Other's whole dollars, and opens no sheet while Other holds none", async () => {
    const { flow, sent } = flowWith(async () => undefined)
    flow.other("")
    flow.confirm()
    expect(flow.state.get().confirming).toBe(false)
    flow.other("250")
    flow.confirm()
    await flow.submit()
    expect(sent.map((s) => s.burn)).toEqual([dai("250") + FEE])
  })

  it("sends nothing until the fee is priced", async () => {
    const { flow, sent } = flowWith(async () => undefined, { confirming: true }, null)
    await flow.submit()
    expect(sent).toEqual([])
    expect(flow.state.get().donated).toBeUndefined()
  })

  it("keeps the sheet up after a cancelled passkey prompt", async () => {
    const { flow, windows } = flowWith(() => Promise.reject(CANCELLED), { confirming: true })
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ confirming: true, stage: undefined, failed: false })
    expect(windows).toEqual(["open", "closed"])
  })

  it("marks a failed donation, and Try again clears it", async () => {
    const { flow } = flowWith(() => Promise.reject(new Error("refused")), { confirming: true })
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ failed: true, confirming: false, stage: undefined })
    flow.retry()
    flow.confirm()
    expect(flow.state.get()).toMatchObject({ failed: false, confirming: true })
  })

  it("holds the sheet open while the burn is under way", async () => {
    let release = () => {}
    const { flow } = flowWith(
      () => new Promise<void>((resolve) => (release = resolve)),
      { confirming: true },
    )
    const submitting = flow.submit()
    flow.close()
    expect(flow.state.get()).toMatchObject({ confirming: true, stage: "building" })
    release()
    await submitting
  })
})

describe("donation amounts", () => {
  it("caps a donation at the limit less its fee, in whole dollars", () => {
    expect(donationMaxDollars(dai("5000"), FEE)).toBe(4999)
    expect(donationMaxDollars(undefined, FEE)).toBeUndefined()
    expect(donationMaxDollars(dai("5000"), undefined)).toBeUndefined()
  })

  it("opens on the preset or the Other amount a link names", () => {
    expect(initialChoice(amountParam("100"))).toEqual({ kind: "preset", dollars: 100 })
    expect(initialChoice(amountParam("75"))).toEqual({ kind: "other", text: "75" })
    expect(initialChoice(amountParam("1.5"))).toEqual({ kind: "preset", dollars: 50 })
    expect(initialChoice(amountParam("0"))).toEqual({ kind: "preset", dollars: 50 })
  })
})
