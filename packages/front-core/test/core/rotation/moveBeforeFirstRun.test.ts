// @vitest-environment node
/**
 * From the switch to the two-key account until the move plans its first run, Home counts what the
 * one-key account held: the session's balance has only what reached the two-key account.
 */
import { describe, expect, it, vi } from "vitest"
import {
  rerootRotation,
  resumeRotation,
} from "../../../src/core/rotation/backupRotationFlow"
import { balanceToMove } from "../../../src/engine/backupRotations"
import { OWNER, TWO_KEY, signedRecord } from "../../__test-helpers__/backupRotation"
import { DAI, harness } from "./rotationFlowHarness"

const ANCHOR = 60

describe("the balance a backup add still has to move, before its first run", () => {
  it("counts the one-key account's balance from the switch while a paylink refund waits on approval", async () => {
    const { deps, store } = harness({ links: ["link-1"] })
    const owed = async () => balanceToMove([(await store.get(OWNER))!], TWO_KEY, "tok", ANCHOR)
    await store.put(signedRecord("swept"))

    await rerootRotation(deps, (await store.get(OWNER))!)
    expect(await owed()).toBe(3n * DAI)

    const waiting = await resumeRotation(deps, (await store.get(OWNER))!)
    expect(waiting.wait).toBe("approval")
    expect(waiting.record.move).toBeUndefined()
    expect(await owed()).toBe(3n * DAI)
  })

  it("lets the switch go on when the one-key balance cannot be read", async () => {
    const { deps, store } = harness()
    deps.move.shape = vi.fn(async () => {
      throw new Error("node down")
    })
    await store.put(signedRecord("swept"))
    const rerooted = await rerootRotation(deps, (await store.get(OWNER))!)
    expect(rerooted).toMatchObject({ phase: "rerooted", reroot: { switched: true } })
    expect(balanceToMove([rerooted], TWO_KEY, "tok", ANCHOR)).toBe(0n)
  })
})
