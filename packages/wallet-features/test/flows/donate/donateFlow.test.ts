/** The donate page's flows: the amount, the sheet, and the donation's burn and its outcome. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { passThroughScreener } from "@obsidion/front-core/headless"
import type { DonationLink } from "@obsidion/sdk"
import {
  openDonateChoiceFlow,
  openDonateFlow,
  type DonateFlowDeps,
  type DonateInputs,
} from "../../../src/flows/donate/donateFlow"
import { donateStart, type DonateState } from "../../../src/flows/donate/donateTransition"
import type { WithdrawStage } from "../../../src/flows/withdraw/withdrawGateway"

const LINK: DonationLink = {
  recipient: "0x12f61AB980C463C3eCf53fAD0611eA385d15B866",
  title: "SEAL",
}
const DECIMALS = 18
const dai = (amount: string) => parseUnits(amount, DECIMALS)
const FEE = dai("0.5")
const CANCELLED = new Error("the user closed the prompt")

type Send = (burn: bigint, onStage: (stage: WithdrawStage) => void) => Promise<unknown>

function flowWith(
  send: Send,
  initial: Partial<DonateState> = {},
  inputs: Partial<DonateInputs["limits"]> & { account?: DonateInputs["limits"]["account"] } = {},
  /** The operation's hash once the send rejects. */
  txHash?: string,
) {
  const sent: { link: DonationLink; burn: bigint; operationId: string }[] = []
  const windows: string[] = []
  const reports: string[] = []
  const deps: DonateFlowDeps = {
    initial: donateStart(undefined, DECIMALS, initial),
    decimals: DECIMALS,
    send: async (link, burn, _screener, onStage, operationId) => {
      sent.push({ link, burn, operationId })
      return send(burn, onStage)
    },
    operationId: () => "withdraw_1",
    operation: async () => (txHash ? { txHash } : undefined),
    auth: {
      beginSigning: () => {
        windows.push("open")
        return new AbortController()
      },
      endSigning: () => void windows.push("closed"),
    },
    cancelled: (e) => e === CANCELLED,
    errors: { report: (_e, context) => void reports.push(context) },
  }
  const limits: DonateInputs["limits"] = {
    terms: false,
    maxAtomic: dai("4999"),
    account: { feeAtomic: FEE, balanceAtomic: dai("1000") },
    ...inputs,
  }
  const flow = openDonateFlow(deps, () => ({ link: LINK, limits, screener: passThroughScreener }))
  return { flow, sent, windows, reports }
}

describe("donate flow", () => {
  it("burns the donation plus the fee to the link's address, then shows it donated", async () => {
    const stages: (WithdrawStage | undefined)[] = []
    const { flow, sent, windows } = flowWith(async (_burn, onStage) => {
      onStage("proving")
      stages.push(flow.state.get().stage)
      expect(flow.state.get().confirming).toBe(false)
    })
    flow.preset(dai("100"))
    flow.confirm()
    await flow.submit()
    expect(sent).toEqual([{ link: LINK, burn: dai("100") + FEE, operationId: "withdraw_1" }])
    expect(stages).toEqual(["proving"])
    expect(flow.state.get()).toMatchObject({ donated: dai("100"), stage: undefined })
    expect(windows).toEqual(["open", "closed"])
  })

  it("parses Other once into base units, and opens no sheet while Other holds none", async () => {
    const { flow, sent } = flowWith(async () => undefined)
    flow.other("")
    flow.confirm()
    expect(flow.state.get().confirming).toBe(false)
    flow.other("$2,50")
    expect(flow.state.get().choice).toEqual({ kind: "other", text: "250", atomic: dai("250") })
    flow.confirm()
    await flow.submit()
    expect(sent.map((s) => s.burn)).toEqual([dai("250") + FEE])
  })

  it.each([
    ["over the limit", { maxAtomic: dai("40") }],
    ["above the balance", { account: { feeAtomic: FEE, balanceAtomic: dai("50") } }],
    ["before the fee is priced", { account: { feeAtomic: undefined, balanceAtomic: dai("1000") } }],
    ["before the balance is read", { account: { feeAtomic: FEE, balanceAtomic: undefined } }],
    ["without the terms accepted", { terms: true }],
  ])("neither confirms nor sends %s", async (_case, limits) => {
    const { flow, sent } = flowWith(async () => undefined, {}, limits)
    flow.confirm()
    expect(flow.state.get().confirming).toBe(false)
    const confirmed = flowWith(async () => undefined, { confirming: true }, limits)
    await confirmed.flow.submit()
    expect([...sent, ...confirmed.sent]).toEqual([])
  })

  it("confirms with the terms accepted", () => {
    const { flow } = flowWith(async () => undefined, {}, { terms: true })
    flow.accept(true)
    flow.confirm()
    expect(flow.state.get().confirming).toBe(true)
  })

  it("keeps the sheet up after a cancelled passkey prompt, and reports nothing", async () => {
    const { flow, windows, reports } = flowWith(() => Promise.reject(CANCELLED), {
      confirming: true,
    })
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ confirming: true, stage: undefined })
    expect(flow.state.get().failure).toBeUndefined()
    expect(windows).toEqual(["open", "closed"])
    expect(reports).toEqual([])
  })

  it("keeps a failure's code and reports it once; Donate again retries in one step", async () => {
    const { flow, reports } = flowWith(
      () => Promise.reject(new WalletError("timeout", "the prover timed out")),
      { confirming: true },
    )
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ failure: { code: "timeout" }, confirming: false })
    expect(reports).toEqual(["donate:submit"])
    flow.confirm()
    expect(flow.state.get()).toMatchObject({ failure: undefined, confirming: true })
  })

  it("treats a rejection after the hash is saved as sent, never as nothing moved", async () => {
    const { flow, reports } = flowWith(
      () => Promise.reject(new Error("the receipt read failed")),
      { confirming: true },
      {},
      "0xabc",
    )
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ donated: dai("50"), stage: undefined })
    expect(flow.state.get().failure).toBeUndefined()
    expect(reports).toEqual([])
  })

  it("holds the sheet open while the burn is under way, and sends once", async () => {
    let release = () => {}
    const { flow, sent } = flowWith(() => new Promise<void>((resolve) => (release = resolve)), {
      confirming: true,
    })
    const submitting = flow.submit()
    flow.close()
    await flow.submit()
    expect(flow.state.get()).toMatchObject({ confirming: true, stage: "building" })
    release()
    await submitting
    expect(sent).toHaveLength(1)
  })

  it("stops changing its state once the screen is gone", async () => {
    let release = () => {}
    const { flow, reports } = flowWith(
      () => new Promise<void>((_resolve, reject) => (release = () => reject(new Error("no")))),
      { confirming: true },
    )
    const ended = new AbortController()
    flow.start(ended.signal)
    const submitting = flow.submit()
    ended.abort()
    release()
    await submitting
    expect(flow.state.get()).toMatchObject({ stage: "building" })
    expect(flow.state.get().failure).toBeUndefined()
    expect(reports).toEqual([])
  })
})

describe("visitor flow", () => {
  it("opens the log-in choice only for an amount within the limit, with the terms accepted", () => {
    let limits = { terms: true, maxAtomic: dai("4999") as bigint | undefined }
    const flow = openDonateChoiceFlow(
      { initial: donateStart(undefined, DECIMALS), decimals: DECIMALS },
      () => ({ limits }),
    )
    flow.choose()
    expect(flow.state.get().confirming).toBe(false)
    flow.accept(true)
    limits = { ...limits, maxAtomic: dai("10") }
    flow.choose()
    expect(flow.state.get().confirming).toBe(false)
    limits = { ...limits, maxAtomic: dai("4999") }
    flow.choose()
    expect(flow.state.get().confirming).toBe(true)
  })
})
