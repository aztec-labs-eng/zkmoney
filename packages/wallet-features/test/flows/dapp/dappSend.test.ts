// @vitest-environment node
/**
 * A connected dapp's transaction runs as one user Operation: the Operation is its only record, so
 * Activity lists it and a reload finds it.
 */
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  memoryBackend,
  openDatabase,
} from "@obsidion/front-core/headless"
import { describe, expect, it } from "vitest"
import { runDappSend, type DappSendHooks } from "../../../src/flows/dapp/dappSend"

const HASH = `0x${"cd".padStart(64, "0")}`
const never = () => false
const CALL = {
  networkId: "sandbox",
  origin: "https://app.example",
  calls: [{ contract: `0x${"0a".repeat(32)}`, functionName: "swap" }],
}

function openSession() {
  const now = () => 1000
  return {
    operations: createOperations({ db: openDatabase(memoryBackend()), now }),
    page: { prover: createProver({ now }), now },
  }
}
type Session = ReturnType<typeof openSession>

const nodeSaying = (receipt: "pending" | "reverted") => ({
  getTxReceipt: async () =>
    (receipt === "pending"
      ? { status: "pending" }
      : { status: "proposed", executionResult: "reverted" }) as never,
})

/** The sdk's part: the hash goes on the Operation, then the proof reports it under the Operation's id. */
const submit = async (session: Session, { operationId, onTxHash }: DappSendHooks) => {
  await onTxHash(HASH)
  await session.page.prover.turn(async ({ stage }) => stage(ProvingStage.Mining, operationId, HASH))
}

const only = (session: Session) => session.operations.view.get().records

describe("runDappSend", () => {
  it("records the dapp call and settles it once its receipt is in", async () => {
    const session = openSession()
    const sent = await runDappSend(session, never, nodeSaying("pending"), CALL, async (hooks) => {
      await submit(session, hooks)
      return { txHash: HASH, settled: true }
    })
    expect(sent).toEqual({ txHash: HASH, settled: true })
    expect(only(session)).toEqual([
      expect.objectContaining({
        flow: "dapp-call",
        kind: "dapp-call",
        payload: CALL,
        state: "settled",
        txHash: HASH,
      }),
    ])
  })

  it("leaves a send that returned at submit to the chain", async () => {
    const session = openSession()
    await runDappSend(session, never, nodeSaying("pending"), CALL, async (hooks) => {
      await submit(session, hooks)
      return { txHash: HASH, settled: false }
    })
    expect(only(session)).toEqual([expect.objectContaining({ state: "sent", txHash: HASH })])
  })

  it("gives the dapp the hash of a send that failed past submit but may still land", async () => {
    const session = openSession()
    const sent = await runDappSend(session, never, nodeSaying("pending"), CALL, async (hooks) => {
      await submit(session, hooks)
      throw new Error("socket closed")
    })
    expect(sent).toEqual({ txHash: HASH, settled: false })
    expect(only(session)).toEqual([expect.objectContaining({ state: "sent", txHash: HASH })])
  })

  it("fails the record when the receipt says the send reverted", async () => {
    const session = openSession()
    const reverted = new Error("reverted")
    const run = runDappSend(session, never, nodeSaying("reverted"), CALL, async (hooks) => {
      await submit(session, hooks)
      throw reverted
    })
    await expect(run).rejects.toBe(reverted)
    expect(only(session)).toEqual([expect.objectContaining({ state: "failed", txHash: HASH })])
  })

  it("keeps no record when the user closed the passkey prompt", async () => {
    const session = openSession()
    const closed = new Error("passkey closed")
    const run = runDappSend(
      session,
      () => true,
      nodeSaying("pending"),
      CALL,
      async () => {
        throw closed
      },
    )
    await expect(run).rejects.toBe(closed)
    expect(only(session)).toEqual([])
  })

  it("keeps a failure before the proof as the call's history, quietly", async () => {
    const session = openSession()
    const unread = new Error("sponsor unread")
    const run = runDappSend(session, never, nodeSaying("pending"), CALL, async () => {
      throw unread
    })
    await expect(run).rejects.toBe(unread)
    expect(only(session)).toEqual([expect.objectContaining({ state: "failed", kind: "dapp-call" })])
  })
})
