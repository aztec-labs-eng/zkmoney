// @vitest-environment node
/** A move chunk whose send failed after the node took its hash. */
import { TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import type { TxHashCallback } from "@obsidion/sdk"
import { describe, expect, it, vi } from "vitest"
import {
  moveRotation,
  UNHEARD_MS,
  type RotationFlowDeps,
} from "../../../src/core/rotation/backupRotationFlow"
import { createBackupRotations } from "../../../src/engine/backup/backupRotations"
import { openDatabase } from "../../../src/engine/store/database"
import { memoryBackend } from "../../../src/engine/store/memoryBackend"
import { OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"

const DAI = 10n ** 18n
const NODE_DOWN = new Error("node down")

/** The deps a move from `rerooted` reads; `send` takes its hash, then fails. */
function moveDeps() {
  const store = createBackupRotations({ db: openDatabase(memoryBackend()) })
  const clock = { t: 2000 }
  let sends = 0
  const send = vi.fn(async (_token: string, _amount: bigint, onTxHash: TxHashCallback) => {
    await onTxHash(word(0x101 + sends++), { expiresAtMs: clock.t + MAX_TX_LIFETIME_MS })
    if (sends === 1) throw NODE_DOWN
  })
  const deps = {
    store,
    now: () => clock.t,
    // The node never took the first send.
    node: {
      getTxReceipt: async () => ({
        status: TxStatus.DROPPED,
        executionResult: TxExecutionResult.SUCCESS,
      }),
      finalizedTimestampMs: async () => 0,
    },
    mintAttemptId: () => "send-1",
    session: "life-1",
    move: {
      tokens: async () => ["tok"],
      shape: async () => ({ notes: [DAI], depositTotal: 0n, balance: DAI }),
      deposits: async () => ({ kind: "exact" as const, amounts: [] }),
      cap: async () => 2n * DAI,
      usesLeft: async () => true,
      links: async () => [],
      send,
      declined: () => false,
    },
  } as unknown as RotationFlowDeps
  return { deps, store, send, clock }
}

describe("a move chunk whose send fails after its hash", () => {
  it("keeps the chunk submitted under that hash, and hands the failure to the caller", async () => {
    const { deps, store, send } = moveDeps()
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(NODE_DOWN)
    expect(send).toHaveBeenCalledTimes(1)
    expect((await store.get(OWNER))?.move?.runs[0]?.chunks[0]).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
    expect((await store.get(OWNER))?.move?.runs[0]?.chunks[0]?.claim).toBeUndefined()
  })

  it("sends the chunk again once the node still has no record of that hash", async () => {
    const { deps, store, send, clock } = moveDeps()
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(NODE_DOWN)

    clock.t += UNHEARD_MS
    const waiting = await moveRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("chunk")
    expect(send).toHaveBeenCalledTimes(1)

    clock.t += 1
    await moveRotation(deps, (await store.get(OWNER))!)
    expect(send).toHaveBeenCalledTimes(2)
    expect((await store.get(OWNER))?.move?.runs[0]?.chunks[0]).toMatchObject({
      state: "submitted",
      txHash: word(0x102),
    })
  })

  it("sends a chunk saved before its send time was recorded again, timed from its first read", async () => {
    const { deps, store, send, clock } = moveDeps()
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(NODE_DOWN)
    await store.update(OWNER, (c) => {
      const chunk = c!.move!.runs[0]!.chunks[0]!
      expect(chunk.expiresAtMs).toBe(2000 + MAX_TX_LIFETIME_MS)
      const { submittedAt: _sent, ...legacy } = chunk
      return { ...c!, move: { runs: [{ ...c!.move!.runs[0]!, chunks: [legacy] }] } }
    })

    clock.t += 2 * UNHEARD_MS
    expect((await moveRotation(deps, (await store.get(OWNER))!)).wait).toBe("chunk")
    expect(send).toHaveBeenCalledTimes(1)

    clock.t += UNHEARD_MS
    expect((await moveRotation(deps, (await store.get(OWNER))!)).wait).toBe("chunk")
    expect(send).toHaveBeenCalledTimes(1)

    clock.t += 1
    await moveRotation(deps, (await store.get(OWNER))!)
    expect(send).toHaveBeenCalledTimes(2)
  })
})
