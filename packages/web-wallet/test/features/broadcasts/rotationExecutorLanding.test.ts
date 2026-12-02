/** A rotation broadcast's landing: the block its receipt names is what a republish is judged against. */
import { describe, expect, it } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { BroadcastJobOf } from "@obsidion/front-core"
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

/** The executor over a published record, on a node whose receipts name block 77. */
async function landing() {
  const backupRotations = testRotations()
  await backupRotations.put(signedRecord({ phase: "published" }))
  const wallet = {
    node: { getTxReceipt: async () => ({ status: TxStatus.PROPOSED, blockNumber: 77 }) },
  } as unknown as ObsidionWallet
  const session = { backupRotations, page: { now: () => 1_000 } } as unknown as ExecutorSession
  return { executor: rotationExecutor(wallet, session), backupRotations }
}

describe("the rotation executor's landing", () => {
  it("records the block the receipt names, which a republish is judged against", async () => {
    const { executor, backupRotations } = await landing()
    expect(await executor.landed(job)).toBe(false)
    await executor.onLanded!(job, word(0x77))
    expect((await backupRotations.get(OWNER))?.publish?.history).toMatchObject([{ l2Block: 77 }])
    expect(await executor.landed(job)).toBe(true)
  })

  it("records nothing for a landing that names no hash", async () => {
    const { executor, backupRotations } = await landing()
    await executor.onLanded!(job, undefined)
    expect((await backupRotations.get(OWNER))?.publish).toBeUndefined()
    expect(await executor.landed(job)).toBe(false)
  })
})
