// @vitest-environment node
/**
 * A dapp's transaction through the adapter, over in-memory fakes of the sdk's planner and sender:
 * what each approval card shows, and what a rejection or a disconnect stops.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { FunctionSelector, FunctionType } from "@aztec-labs/stdlib/abi"
import { ExecutionPayload } from "@aztec-labs/stdlib/tx"
import type {
  DappTxContext,
  DappTxPlan,
  ObsidionAccount,
  ObsidionWallet,
  planDappTx,
  sendDappTx,
} from "@obsidion/sdk"
import { ReadGrants } from "@obsidion/wallet-features/flows/dapp/readGrants"
import { createDappWallet, DappRequests, type PendingRequest } from "../../src/dapp/dappWallet"

const USER = AztecAddress.fromStringUnsafe(`0x${"01".repeat(32)}`)
const DEX = AztecAddress.fromStringUnsafe(`0x${"0b".repeat(32)}`)
const HASH = `0x${"0a".repeat(32)}`
const SECRET = "balance of note 0x77 is 12"

const PLAN: DappTxPlan = {
  intents: [new Fr(1n), new Fr(2n)],
  calls: [{ contract: DEX.toString(), selector: "0x01020304", args: [], fields: [] }],
  authorizations: [
    { contract: DEX.toString(), selector: "0x0a0b0c0d", args: [], fields: ["5"], caller: "0xfpc" },
    { contract: DEX.toString(), selector: "0x0e0f1011", args: [], fields: ["6"], caller: "0xdex" },
  ],
}

async function payload() {
  const call = {
    name: "swap",
    to: DEX,
    selector: await FunctionSelector.fromSignature("swap(Field)"),
    type: FunctionType.PRIVATE,
    isStatic: false,
    hideMsgSender: false,
    args: [new Fr(3n)],
    returnTypes: [],
  }
  return new ExecutionPayload([call as never], [], [])
}

/** A connected adapter whose planner and sender are fakes; `seen` is what the user and sdk saw. */
/** A receipt as the node returns it, with the checks `waitForTx` makes. */
const receipt = (state: "pending" | "mined" | "dropped") => ({
  txHash: HASH,
  status: state === "mined" ? "checkpointed" : state,
  isPending: () => state === "pending",
  isDropped: () => state === "dropped",
  isMined: () => state === "mined",
  hasExecutionSucceeded: () => true,
})

function connect(
  opts: {
    planFails?: boolean
    duringPlan?: () => void
    /** The send comes back unsettled, then the node reports these receipts in turn. */
    unsettled?: ("pending" | "mined" | "dropped")[]
  } = {},
) {
  const requests = new DappRequests()
  const ended = new AbortController()
  const seen = { cards: [] as PendingRequest["request"][], planned: 0, sent: 0, receipts: 0 }
  let answer: (p: PendingRequest) => void = (p) => p.approve()
  requests.subscribe((pending) => {
    for (const p of pending) {
      seen.cards.push(p.request)
      answer(p)
    }
  })
  const tx = {
    plan: (() => {
      seen.planned++
      opts.duringPlan?.()
      return opts.planFails ? Promise.reject(new Error(SECRET)) : Promise.resolve(PLAN)
    }) as unknown as typeof planDappTx,
    send: (() => {
      seen.sent++
      return Promise.resolve({ txHash: HASH })
    }) as unknown as typeof sendDappTx,
  }
  const wallet = {
    node: {
      getContract: () => Promise.resolve(undefined),
      getTxReceipt: () => {
        seen.receipts++
        // The last receipt repeats, as a node's does.
        const next = opts.unsettled
          ? opts.unsettled.length > 1
            ? opts.unsettled.shift()!
            : opts.unsettled[0] ?? "mined"
          : "mined"
        return Promise.resolve(receipt(next))
      },
    },
  } as unknown as ObsidionWallet
  const account = { getAddress: () => USER } as unknown as ObsidionAccount
  const dapp = createDappWallet("https://dapp.example", "app", {
    wallet,
    account,
    txContext: () => Promise.resolve({} as DappTxContext),
    requests,
    log: () => {},
    signal: ended.signal,
    tx,
    grants: new ReadGrants(),
    runSend: async (_call, send) => {
      const sent = await send({ operationId: "op-1", onTxHash: () => Promise.resolve() })
      return opts.unsettled ? { ...sent, settled: false } : sent
    },
  })
  /** What the screen does on a disconnect: stop the adapter, and reject its open cards. */
  const disconnect = () => {
    ended.abort()
    requests.rejectAll()
  }
  const send = async () => dapp.sendTx(await payload(), { from: USER } as never)
  return { send, seen, disconnect, answerWith: (a: (p: PendingRequest) => void) => (answer = a) }
}

describe("a dapp transaction in the adapter", () => {
  it("shows the sign card with exactly the planned authorizations, then sends once", async () => {
    const c = connect()
    await c.send()
    expect(c.seen.cards.map((r) => r.kind)).toEqual(["prepare", "send"])
    const sign = c.seen.cards[1] as Extract<PendingRequest["request"], { kind: "send" }>
    expect(sign.authorizations).toEqual(PLAN.authorizations)
    expect(sign.calls).toEqual(PLAN.calls)
    expect(sign.token).toBeUndefined()
    expect(c.seen.sent).toBe(1)
  })

  it("plans nothing when the user rejects the prepare card", async () => {
    const c = connect()
    c.answerWith((p) => p.reject())
    await expect(c.send()).rejects.toThrow()
    expect(c.seen.planned).toBe(0)
    expect(c.seen.sent).toBe(0)
  })

  it("sends nothing when the user rejects the sign card", async () => {
    const c = connect()
    c.answerWith((p) => (p.request.kind === "send" ? p.reject() : p.approve()))
    await expect(c.send()).rejects.toThrow()
    expect(c.seen.planned).toBe(1)
    expect(c.seen.sent).toBe(0)
  })

  it("shows no sign card when the dapp disconnects during planning", async () => {
    let disconnect = () => {}
    const c = connect({ duringPlan: () => disconnect() })
    disconnect = c.disconnect
    await expect(c.send()).rejects.toThrow()
    expect(c.seen.cards.map((r) => r.kind)).toEqual(["prepare"])
    expect(c.seen.sent).toBe(0)
  })

  it("sends nothing when the dapp disconnects while the sign card is open", async () => {
    const c = connect()
    c.answerWith((p) => (p.request.kind === "send" ? c.disconnect() : p.approve()))
    await expect(c.send()).rejects.toThrow()
    expect(c.seen.cards.map((r) => r.kind)).toEqual(["prepare", "send"])
    expect(c.seen.sent).toBe(0)
  })

  it("waits for the chain when a waiting dapp's send comes back unsettled", async () => {
    const c = connect({ unsettled: ["pending", "mined"] })
    const result = (await c.send()) as { receipt: { status: string } }
    expect(result.receipt.status).toBe("checkpointed")
    expect(c.seen.receipts).toBe(2)
  })

  // aztec.js waits out a dropped receipt's grace period (5 s) before it believes it.
  it("fails a waiting dapp's request when its unsettled send is dropped", async () => {
    const c = connect({ unsettled: ["dropped"] })
    await expect(c.send()).rejects.toThrow()
  }, 15_000)

  it("tells the dapp nothing of why planning failed", async () => {
    const c = connect({ planFails: true })
    await expect(c.send()).rejects.not.toThrow(SECRET)
    expect(c.seen.sent).toBe(0)
  })
})
