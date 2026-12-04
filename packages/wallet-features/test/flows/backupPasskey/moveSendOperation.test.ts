// @vitest-environment node
/**
 * One try of a backup add's move send, run as its Operation: the hash is on the Operation before the
 * move saves the try, and the runner leaves the Operation to the chain, never settling it on return,
 * so the move reads the try's fate by its hash.
 */
import { ProvingStage } from "@obsidion/core/types"
import {
  createOperations,
  createProver,
  memoryBackend,
  moveSendState,
  openDatabase,
  operationIndex,
  TxInFlightError,
  type MoveAttempt,
} from "@obsidion/front-core/headless"
import type { TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { runMoveSend } from "../../../src/flows/backupPasskey/moveSendOperation"

const HASH = `0x${"ab".padStart(64, "0")}`
const never = () => false

/** A session's Operations over memory, with a page's prover and clock. */
function openSession() {
  const now = () => 1000
  return {
    operations: createOperations({ db: openDatabase(memoryBackend()), now }),
    page: { prover: createProver({ now }), now },
  }
}
type RunSession = ReturnType<typeof openSession>

/** A node whose receipt for the hash is pending, or included and reverted. */
const nodeSaying = (receipt: "pending" | "reverted") => ({
  getTxReceipt: async () =>
    (receipt === "pending"
      ? { status: "pending" }
      : { status: "proposed", executionResult: "reverted" }) as never,
})

/** The try, each step noted in `steps` with the Operation's state at that step. */
function attemptOf(session: RunSession, prompt: boolean, steps: [string, unknown][] = []) {
  const state = () =>
    session.operations.view.get().records.find((r) => r.operationId === "op-move")?.state
  const attempt: Pick<MoveAttempt, "operationId" | "prompt" | "claim" | "onTxHash"> = {
    operationId: "op-move",
    prompt,
    claim: async () => void steps.push(["claim", state()]),
    onTxHash: async () => void steps.push(["saved", state()]),
  }
  return attempt
}

/** A send that hands its hash on, as the sdk does just before the node takes it, then `then`. */
const handing =
  (session: RunSession, then: () => Promise<void> = async () => undefined) =>
  async (onTxHash: TxHashCallback) => {
    await onTxHash(HASH, { expiresAtMs: 5000 })
    await session.page.prover.turn(async ({ stage }) => stage(ProvingStage.Mining, "op-move", HASH))
    await then()
  }

describe("runMoveSend", () => {
  it.each([
    ["the user's", true],
    ["a covered resume's", false],
  ])("leaves %s send to the chain once its hash is out", async (_, prompt) => {
    const session = openSession()
    const steps: [string, unknown][] = []
    const attempt = attemptOf(session, prompt, steps)
    await runMoveSend(session, never, nodeSaying("pending"), attempt, "", handing(session))
    expect(steps).toEqual([
      ["claim", "local"],
      ["saved", "sent"],
    ])
    const [op] = session.operations.view.get().records
    expect(op).toMatchObject({ state: "sent", txHash: HASH, flow: "backup-move" })
    expect(!!op?.background).toBe(!prompt)
  })

  it("leaves a send whose wait failed to the chain while its receipt says it may land", async () => {
    const session = openSession()
    const lost = handing(session, async () => {
      throw new Error("wait timed out")
    })
    await expect(
      runMoveSend(session, never, nodeSaying("pending"), attemptOf(session, true), "", lost),
    ).rejects.toBeInstanceOf(TxInFlightError)
    expect(session.operations.view.get().records).toMatchObject([{ state: "sent", txHash: HASH }])
  })

  it("fails a send the chain reverted after its hash, which the move still reads by that hash", async () => {
    const session = openSession()
    const reverted = new Error("reverted")
    const failing = handing(session, async () => {
      throw reverted
    })
    await expect(
      runMoveSend(session, never, nodeSaying("reverted"), attemptOf(session, true), "", failing),
    ).rejects.toBe(reverted)
    const ops = session.operations.view.get().records
    expect(ops).toMatchObject([{ state: "failed", txHash: HASH }])
    const send = { operationId: "op-move", expiresAtMs: 5000 }
    expect(moveSendState(send, operationIndex(ops))).toBe("submitted")
  })

  it("leaves no Operation for a try that stopped before its hash", async () => {
    const session = openSession()
    const declined = new Error("declined")
    await expect(
      runMoveSend(session, never, nodeSaying("pending"), attemptOf(session, true), "", async () => {
        throw declined
      }),
    ).rejects.toBe(declined)
    expect(session.operations.view.get().records).toEqual([])
  })
})
