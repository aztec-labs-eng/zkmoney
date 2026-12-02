/** A split share's pay sheet: one send that pays the share, and each way it ends. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import { TxInFlightError, WalletError, type PaymentRequest } from "@obsidion/front-core/headless"
import type { PayStage } from "../../../src/flows/contacts/contactPay"
import { openSharePayFlow, type SharePayDeps } from "../../../src/flows/splits/sharePayFlow"

const SHARE: PaymentRequest = {
  id: "0xab",
  contactTag: "honk",
  amount: 31.5,
  amountAtomic: parseUnits("31.5", 18).toString(),
  tokenDecimals: 18,
  asset: "DAI",
  direction: "incoming",
  status: "pending",
  createdAt: 0,
  kind: "contact",
  note: "Dinner",
  splitShare: true,
}
const PASSKEY_CLOSED = new Error("prompt closed")

/** A send in flight, which the test moves through its stages and ends. */
interface Sending {
  args: Parameters<SharePayDeps["pay"]>[0]
  stage(stage: PayStage): void
  resolve(): void
  reject(error: unknown): void
}

function world() {
  const sends: Sending[] = []
  let closed = 0
  const deps: SharePayDeps = {
    ready: async () => {},
    self: () => "me",
    pay: (args, onStage) =>
      new Promise((resolve, reject) => {
        const stage = (s: PayStage) => {
          try {
            onStage(s)
          } catch (e) {
            reject(e)
          }
        }
        sends.push({ args, stage, resolve: () => resolve({ txHash: "0x1" }), reject })
      }),
    walletAsset: { logo: "dai.svg", price: 1 },
    platform: {
      telemetry: { event: () => {}, firstInPage: () => true },
      passkey: { isCancelled: (error: unknown) => error === PASSKEY_CLOSED },
    } as unknown as SharePayDeps["platform"],
    clock: { now: () => 0 },
  }
  const flow = openSharePayFlow(deps, () => ({
    share: SHARE,
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    close: () => void closed++,
  }))
  flow.start(new AbortController().signal)
  /** Starts a pay and waits for its send to reach the fake. */
  const pay = async () => {
    const paying = flow.pay()
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { paying, send: sends.at(-1)! }
  }
  return { flow, pay, closed: () => closed }
}

describe("a split share's pay sheet", () => {
  it("sends the share's exact amount to its requester as the request's payment, then is done", async () => {
    const { flow, pay } = world()
    const { paying, send } = await pay()
    expect(send.args).toMatchObject({ tag: "honk", amountDisplay: "31.5", request: { id: "0xab" } })
    send.stage("proving")
    expect(flow.state.get()).toEqual({ phase: "paying", stage: "proving" })
    send.resolve()
    await paying
    expect(flow.state.get()).toEqual({ phase: "done" })
  })

  it.each([
    ["the passkey prompt closes", (send: Sending) => send.reject(PASSKEY_CLOSED)],
    [
      "Cancel stops it before proving",
      (send: Sending, flow: ReturnType<typeof world>["flow"]) => {
        send.stage("resolving")
        flow.cancel()
        send.stage("proving")
      },
    ],
  ])("is back on the share with nothing failed when %s", async (_, end) => {
    const { flow, pay } = world()
    const { paying, send } = await pay()
    end(send, flow)
    await paying
    expect(flow.state.get()).toEqual({ phase: "idle" })
  })

  it("holds a failure for the sheet to word, and Pay again sends again", async () => {
    const { flow, pay } = world()
    const error = new WalletError("contact.unregistered")
    const first = await pay()
    first.send.reject(error)
    await first.paying
    expect(flow.state.get()).toEqual({ phase: "failed", error })
    const second = await pay()
    second.send.resolve()
    await second.paying
    expect(flow.state.get()).toEqual({ phase: "done" })
  })

  it("closes once the send reached the node with no outcome, for the bell to carry", async () => {
    const { flow, pay, closed } = world()
    const { paying, send } = await pay()
    send.reject(new TxInFlightError("0xabc", new Error("timeout")))
    await paying
    expect(closed()).toBe(1)
    expect(flow.state.get().phase).toBe("paying")
  })
})
