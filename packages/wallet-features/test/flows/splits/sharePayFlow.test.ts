/** A split share's pay sheet: one send that pays the share, and each way it ends. */
import { describe, expect, it } from "vitest"
import { parseUnits } from "viem"
import {
  requestAmountBucket,
  TxInFlightError,
  WalletError,
  type PaymentRequest,
} from "@obsidion/front-core/headless"
import type { PayStage } from "../../../src/flows/contacts/contactPay"
import {
  openSharePayFlow,
  type PayableShare,
  type ShareLink,
  type SharePayDeps,
  linkShareSavesRequester,
} from "../../../src/flows/splits/sharePayFlow"

const SHARE: PaymentRequest = {
  id: "0xab",
  contactTag: "honk",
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
const { splitShare: _split, ...REQUEST } = SHARE
const PASSKEY_CLOSED = new Error("prompt closed")

/** A send in flight, which the test moves through its stages and ends. */
interface Sending {
  args: Parameters<SharePayDeps["pay"]>[0]
  stage(stage: PayStage): void
  resolve(result?: { contactUnsaved?: boolean }): void
  reject(error: unknown): void
}

function world(
  link?: ShareLink,
  savesRequester?: boolean,
  share: PayableShare = SHARE,
  claim?: { method: number; at: number },
) {
  const sends: Sending[] = []
  const said: { id: string; method: number; answer(at: number): void }[] = []
  const events: [string, Record<string, unknown>?][] = []
  const reported: unknown[] = []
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
        sends.push({
          args,
          stage,
          resolve: (result) => resolve({ txHash: "0x1", ...result }),
          reject,
        })
      }),
    sayPaid: (s, method) =>
      new Promise((resolve) => said.push({ id: s.id, method, answer: resolve })),
    walletAsset: { logo: "dai.svg" },
    platform: {
      telemetry: {
        event: (name: string, props?: Record<string, unknown>) => void events.push([name, props]),
        firstInPage: () => true,
      },
      errors: { report: (error: unknown) => void reported.push(error) },
      passkey: { isCancelled: (error: unknown) => error === PASSKEY_CLOSED },
    } as unknown as SharePayDeps["platform"],
    clock: { now: () => 0 },
  }
  const flow = openSharePayFlow(deps, () => ({
    share,
    ...(link && { link }),
    ...(savesRequester !== undefined && { savesRequester }),
    ...(claim && { claim }),
    outcome: { start() {}, updateStage() {}, finish() {}, cancel() {} },
    close: () => void closed++,
    toWallet: () => {},
  }))
  flow.start(new AbortController().signal)
  /** Starts a pay and waits for its send to reach the fake. */
  const pay = async () => {
    const paying = flow.pay()
    await new Promise((resolve) => setTimeout(resolve, 0))
    return { paying, send: sends.at(-1)! }
  }
  /** Where each request event says the share came from, its amount bucket and its split mark. */
  const told = () =>
    events.flatMap(([name, props]) =>
      name === "request_opened" || name === "request_paid"
        ? [[name, props?.source, props?.amount_bucket, props?.split]]
        : [],
    )
  return { flow, pay, closed: () => closed, told, reported, said }
}

describe("a link's pay sheet for a payment said to be made another way", () => {
  it("says it again on Remind, once at a time, and keeps when it was last said", async () => {
    const { flow, said } = world({}, false, SHARE, { method: 2, at: 5 })
    expect(flow.reminder.get()).toEqual({ at: 5, report: { kind: "idle" } })
    flow.remind()
    flow.remind()
    expect(said.map(({ id, method }) => [id, method])).toEqual([["0xab", 2]])
    expect(flow.reminder.get()?.report).toEqual({ kind: "sending" })
    said[0]!.answer(9)
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(flow.reminder.get()).toEqual({ at: 9, report: { kind: "idle" } })
  })

  it("has nothing to remind for a share nobody said was paid", () => {
    const { flow, said } = world()
    flow.remind()
    expect(flow.reminder.get()).toBeUndefined()
    expect(said).toEqual([])
  })
})

describe("a split share's pay sheet", () => {
  it("sends the share's exact amount to its requester as the request's payment, then is done", async () => {
    const { flow, pay, told } = world()
    const { paying, send } = await pay()
    expect(send.args).toMatchObject({ tag: "honk", amountDisplay: "31.5" })
    expect(send.args.request).toEqual({ id: "0xab" })
    expect(send.args).not.toHaveProperty("saveUnsavedRequester")
    send.stage("proving")
    expect(flow.state.get()).toEqual({ phase: "paying", stage: "proving" })
    send.resolve()
    await paying
    expect(flow.state.get()).toEqual({ phase: "done" })
    const bucket = requestAmountBucket(BigInt(SHARE.amountAtomic), SHARE.tokenDecimals)
    expect(told()).toEqual([
      ["request_opened", "contact", bucket, true],
      ["request_paid", "contact", bucket, true],
    ])
  })

  it("leaves the split mark off a request that is no split's share", async () => {
    const { pay, told } = world(undefined, undefined, REQUEST)
    const { paying, send } = await pay()
    send.resolve()
    await paying
    expect(told().map(([name, , , split]) => [name, split])).toEqual([
      ["request_opened", undefined],
      ["request_paid", undefined],
    ])
  })

  it("pays a share from its split's link to the address the link pins, and saves its requester", async () => {
    const { flow, pay, told, reported } = world({ requesterPin: "0x2c" }, true)
    const { paying, send } = await pay()
    expect(send.args).toMatchObject({ tag: "honk", saveUnsavedRequester: true })
    expect(send.args.request).toEqual({ id: "0xab", source: "link", requesterPin: "0x2c" })
    send.resolve({ contactUnsaved: true })
    await paying
    expect(flow.state.get()).toEqual({ phase: "done" })
    expect(told().map(([name, source]) => [name, source])).toEqual([
      ["request_opened", "link"],
      ["request_paid", "link"],
    ])
    expect(reported).toEqual([expect.objectContaining({ code: "contact.unsaved" })])
  })

  it("saves a link share's requester only when the sheet says it will", async () => {
    const { pay } = world({ requesterPin: "0x2c" }, false)
    const { send } = await pay()
    expect(send.args).not.toHaveProperty("saveUnsavedRequester")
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

const PIN = "0x2c"
it.each([
  { records: [], loaded: false, failed: false, saves: false },
  { records: [], loaded: false, failed: true, saves: false },
  { records: [], loaded: true, failed: false, saves: true },
  { records: [{ tag: "@Brave-Otter-42" }], loaded: true, failed: false, saves: false },
  {
    records: [{ tag: "brave-otter-42", autoAdded: true }],
    loaded: true,
    failed: false,
    saves: true,
  },
  { records: [{ tag: "honk" }, {}], loaded: true, failed: false, saves: true },
  { records: [{ tag: "old-otter", address: "0x2C9f" }], loaded: true, failed: false, saves: false },
  {
    records: [{ tag: "old-otter", address: "0x2c9f", autoAdded: true }],
    loaded: true,
    failed: false,
    saves: true,
  },
])(
  "paying a link share adds its requester unless a saved contact holds their tag or pinned address: $records",
  ({ records, loaded, failed, saves }) => {
    expect(linkShareSavesRequester({ records, loaded, failed }, "brave-otter-42", PIN)).toBe(saves)
  },
)
