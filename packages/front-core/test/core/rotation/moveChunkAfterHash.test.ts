// @vitest-environment node
/** A move chunk whose send failed after the node took its hash. */
import { MAX_TX_LIFETIME_MS } from "@obsidion/core/constants"
import { describe, expect, it, vi } from "vitest"
import { moveRotation } from "../../../src/core/rotation/backupRotationFlow"
import { OWNER, signedRecord, word } from "../../__test-helpers__/backupRotation"
import { DAI, harness } from "./rotationFlowHarness"

const NODE_DOWN = new Error("node down")

/** A move from `rerooted` of one chunk, whose first send takes its hash, then fails. */
function moveDeps() {
  // The node never took the first send: it has no receipt for any hash.
  const run = harness({ shape: { notes: [DAI], depositTotal: 0n, balance: DAI } })
  const clock = run.world.clock
  let sends = 0
  const send = vi.fn(
    run.asSend(async (_token, _amount, onTxHash) => {
      await onTxHash(word(0x101 + sends++), { expiresAtMs: clock.t + MAX_TX_LIFETIME_MS })
      if (sends === 1) throw NODE_DOWN
    }),
  )
  run.deps.move.send = send
  return { ...run, send, clock }
}

describe("a move chunk whose send fails after its hash", () => {
  it("keeps the chunk submitted under that hash, and hands the failure to the caller", async () => {
    const { deps, store, send, joined } = moveDeps()
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(NODE_DOWN)
    expect(send).toHaveBeenCalledTimes(1)
    expect(await joined((await store.get(OWNER))!.move!.runs[0]!.chunks[0]!)).toMatchObject({
      state: "submitted",
      txHash: word(0x101),
    })
  })

  it("keeps a send the node never heard of pending until its expiry, under the same hash", async () => {
    const { deps, store, send, clock, joined } = moveDeps()
    await store.put(signedRecord("rerooted"))
    await expect(moveRotation(deps, (await store.get(OWNER))!)).rejects.toBe(NODE_DOWN)
    const submitted = (await store.get(OWNER))?.move?.runs[0]?.chunks[0]
    expect(submitted?.expiresAtMs).toBe(2000 + MAX_TX_LIFETIME_MS)

    clock.t += MAX_TX_LIFETIME_MS / 2
    expect((await moveRotation(deps, (await store.get(OWNER))!)).wait).toBe("chunk")
    expect(send).toHaveBeenCalledTimes(1)
    expect((await store.get(OWNER))?.move?.runs[0]?.chunks).toEqual([submitted])
    expect(await joined(submitted!)).toMatchObject({ state: "submitted", txHash: word(0x101) })
  })
})
