/** A rotation broadcast over records that do not read waits for a reload; it never fails or ends. */
import { describe, expect, it } from "vitest"
import { memoryBackend, type BackupRotations, type BroadcastJobOf } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  rotationExecutor,
  type ExecutorSession,
} from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import { OWNER, SIPA, signedRecord, testRotations } from "../../support/backupAdd"

const job = {
  address: SIPA.toLowerCase(),
  source: { type: "rotation", owner: OWNER },
} as unknown as BroadcastJobOf<"rotation">

describe("the rotation executor over records that do not read", () => {
  it("defers the send rather than failing it", async () => {
    const backend = memoryBackend()
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ ...signedRecord(), phase: "typo" }),
    )
    const backupRotations: BackupRotations = testRotations(backend)
    const executor = rotationExecutor(
      {} as ObsidionWallet,
      {
        backupRotations,
        page: { now: () => Date.now() },
      } as ExecutorSession,
    )
    const attempt = { onTxHash: async () => {} }
    await expect(executor.send(job, attempt)).resolves.toMatchObject({
      deferred: { until: expect.any(Number) },
    })
  })
})
