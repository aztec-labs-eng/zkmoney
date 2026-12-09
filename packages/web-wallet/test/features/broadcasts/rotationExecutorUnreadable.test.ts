/** A rotation broadcast over records that do not read waits for a reload; it never fails or ends. */
import { describe, expect, it } from "vitest"
import { memoryBackend, type BackupRotations, type BroadcastJobOf } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  rotationExecutor,
  type ExecutorSession,
} from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import { OWNER, SIPA, signedRecord, testRotations, word } from "../../support/backupAdd"

const job = {
  address: SIPA.toLowerCase(),
  source: { type: "rotation", owner: OWNER },
} as unknown as BroadcastJobOf<"rotation">

/** The executor over a saved record that does not read. */
function unreadable() {
  const backend = memoryBackend()
  backend.entries.set(
    `acct/backupRotations/${OWNER.toLowerCase()}`,
    JSON.stringify({ ...signedRecord(), phase: "typo" }),
  )
  const backupRotations: BackupRotations = testRotations(backend)
  return rotationExecutor(
    {} as ObsidionWallet,
    {
      backupRotations,
      page: { now: () => Date.now() },
    } as ExecutorSession,
  )
}

describe("the rotation executor over records that do not read", () => {
  it("answers that the broadcast has not landed rather than failing the check", async () => {
    await expect(unreadable().landed(job)).resolves.toBe(false)
  })

  it("defers the send rather than failing it", async () => {
    const attempt = { onTxHash: async () => {} }
    await expect(unreadable().send(job, attempt)).resolves.toMatchObject({
      deferred: { until: expect.any(Number) },
    })
  })

  it("defers recording a landing rather than failing it", async () => {
    await expect(unreadable().onLanded!(job, word(0x77))).resolves.toMatchObject({
      deferred: { until: expect.any(Number) },
    })
  })
})
