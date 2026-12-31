/** A rotation broadcast's landing: the block its receipt names is what a republish is judged against. */
import { describe, expect, it } from "vitest"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import type { BroadcastJobOf } from "@obsidion/front-core"
import type { ObsidionWallet } from "@obsidion/sdk"
import {
  rotationExecutor,
  type ExecutorSession,
} from "@obsidion/wallet-features/flows/broadcasts/rotationBroadcastExecutor"
import {
  OWNER,
  SIPA,
  signedRecord,
  storedRotation,
  testRotations,
  word,
} from "../../support/backupAdd"

const job = {
  address: SIPA.toLowerCase(),
  source: { type: "rotation", owner: OWNER },
} as unknown as BroadcastJobOf<"rotation">

/** The executor over a published record, on a node whose receipts name block 77 by default. */
async function landing(
  receipt: { status: TxStatus; blockNumber?: number } = {
    status: TxStatus.PROPOSED,
    blockNumber: 77,
  },
  record = signedRecord({ phase: "published" }),
) {
  const backupRotations = testRotations()
  await backupRotations.put(record)
  const wallet = { node: { getTxReceipt: async () => receipt } } as unknown as ObsidionWallet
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

  it("forgets the landing a reorg dropped, and keeps the one before the republish", async () => {
    const { executor, backupRotations } = await landing(
      undefined,
      signedRecord({
        phase: "published",
        publish: { count: 1, l2Block: 12, history: [{ l2Block: 12, at: 1 }] },
      }),
    )
    const republish = { ...job, republishSince: 40 }
    await executor.onLanded!(republish, word(0x77))
    expect(await executor.landed(republish)).toBe(true)

    await executor.onDropped!(republish)
    expect((await backupRotations.get(OWNER))?.publish).toMatchObject({
      l2Block: 12,
      history: [{ l2Block: 12 }],
    })
    expect(await executor.landed(republish)).toBe(false)
  })

  it("records nothing for a landing that names no hash", async () => {
    const { executor, backupRotations } = await landing()
    await executor.onLanded!(job, undefined)
    expect((await backupRotations.get(OWNER))?.publish).toBeUndefined()
    expect(await executor.landed(job)).toBe(false)
  })

  it("refuses a receipt that shows no block as a dropped broadcast, and records no landing", async () => {
    const { executor, backupRotations } = await landing({ status: TxStatus.DROPPED })
    await expect(executor.onLanded!(job, word(0x77))).rejects.toMatchObject({
      code: "deposit.broadcastDropped",
    })
    expect((await backupRotations.get(OWNER))?.publish).toBeUndefined()
    expect(await executor.landed(job)).toBe(false)
  })
})

describe("the rotation executor's send", () => {
  it("retires the address of a finished record whose change lost its salt, so the broadcast is dropped", async () => {
    const { executor } = await landing(
      undefined,
      signedRecord({ phase: "done", rotation: storedRotation({ sharedSecretSalt: undefined }) }),
    )
    await expect(executor.send(job, { onTxHash: async () => {} })).rejects.toMatchObject({
      code: "deposit.addressRetired",
    })
  })
})
