import { expect, it } from "vitest"
import { Tx, TxExecutionResult, TxStatus } from "@aztec-labs/stdlib/tx"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { userRecordStateHash } from "@obsidion/l1-contracts/account_metadata_registry.js"
import type { Address, Hex } from "viem"
import type { InterRollupFixture } from "./interRollupMetadata.test"

export function submittedTransactionCases(
  fixture: () => InterRollupFixture & {
    chain: { recurring: boolean; attestationBlock?: bigint; received: Set<string> }
    field(n: number): Hex
    addr(n: number): Address
  },
) {
  it.each([
    "matching",
    "no payload",
    "wrong rollup",
    "changed binding",
    "different hash",
    "changed inputs",
  ] as const)("checks %s evidence before releasing a legacy setup", async (evidence) => {
    const f = fixture()
    const tx = Tx.random()
    tx.data.constants.txContext.chainId = new Fr(31337)
    tx.data.constants.txContext.version = new Fr(60001)
    tx.data.expirationTimestamp = 200n
    const hash = (await tx.recomputeHash()).toString()
    if (evidence === "changed inputs") tx.data.expirationTimestamp--
    const reopen = () => f.make({ external: true }).controller
    await reopen().advance(true)
    const saved = JSON.parse((await f.storage.getItem())!)
    await f.storage.setItem(
      "future-rollup",
      JSON.stringify({
        ...saved,
        binding: evidence === "changed binding" ? f.field(7) : saved.binding,
        bootstrapTx: evidence === "different hash" ? f.field(9) : hash,
        bootstrapExpiry: undefined,
      }),
    )
    let pending = true
    if (evidence === "wrong rollup") f.state.rollup = f.addr(99)
    Object.assign(f.wallet.node, {
      getTxByHash: async () => (pending && evidence !== "no payload" ? tx : undefined),
      getTxReceipt: async () => ({ status: pending ? TxStatus.PENDING : TxStatus.DROPPED }),
    })
    const observe = () => reopen().advance(false, undefined, { observeOnly: true })
    expect((await observe())?.phase).toBe("waiting")
    pending = false
    f.state.finalized = 200n
    if (evidence === "matching") {
      expect((await observe())?.phase).toBe("waiting")
      f.state.finalized++
      expect((await observe())?.phase).toBe("needsApproval")
      f.state.expiry = 500n
      await Promise.all([reopen().advance(true), reopen().advance(true)])
      expect(f.sends).toHaveLength(2)
    } else {
      f.state.finalized = 100_000n
      expect(await reopen().advance(true)).toMatchObject({ halt: "submission" })
      expect(f.sends).toHaveLength(1)
    }
  })
  it.each(["bootstrap", "subscription"] as const)(
    "replaces an expired %s once across two reopened controllers",
    async (setup) => {
      const f = fixture()
      const reopen = () => f.make({ external: true }).controller
      f.state.interruptBeforePublish = setup === "bootstrap"
      expect(await reopen().advance(true)).toMatchObject({ bootstrapTx: f.field(80) })
      f.state.interruptBeforePublish = false
      if (setup === "subscription") {
        f.state.hash = userRecordStateHash(f.options.record)
        f.chain.attestationBlock = 1n
        expect(await reopen().advance(true)).toMatchObject({ subscriptionTx: f.field(81) })
      }
      const before = setup === "bootstrap" ? 0 : 2
      expect(f.sends).toHaveLength(before)
      Object.assign(f.wallet.node, { getTxReceipt: async () => ({ status: TxStatus.DROPPED }) })
      const observe = () => reopen().advance(false, undefined, { observeOnly: true })
      const advance = () => (setup === "bootstrap" ? reopen().advance(true) : observe())
      f.state.finalized = f.state.expiry!
      expect((await observe())?.phase).toBe("waiting")
      expect(f.sends).toHaveLength(before)
      f.state.finalized++
      f.state.expiry = 500n
      await Promise.all([advance(), advance()])
      expect(f.sends).toHaveLength(before + 1)
      const saved = JSON.parse((await f.storage.getItem())!)
      expect(saved[`${setup}Tx`]).toBe(f.field(setup === "bootstrap" ? 81 : 82))
      expect(saved[`${setup}Expiry`].timestamp).toBe(500)
    },
  )

  it.each([
    [undefined, 90, false, undefined],
    [200n, 91, false, undefined],
    [200n, 90, true, undefined],
    [200n, 90, false, TxExecutionResult.SUCCESS],
    [200n, 90, false, TxExecutionResult.REVERTED],
  ] as const)(
    "keeps a dropped bootstrap with expiry=%s, rollup=%d, spent=%s, reread=%s",
    async (expiry, rollup, spent, landed) => {
      const f = fixture()
      f.state.expiry = expiry
      const reopen = () => f.make({ external: true }).controller
      const live = reopen()
      await live.advance(true)
      Object.assign(f.state, { finalized: 201n, rollup: f.addr(rollup), bootstrapSpent: spent })
      let reads = 0
      Object.assign(f.wallet.node, {
        getTxReceipt: async () =>
          landed && reads++ % 2 === 1
            ? { status: TxStatus.PROVEN, executionResult: landed }
            : { status: TxStatus.DROPPED },
      })
      expect((await live.advance())?.halt).toBeUndefined()
      const phase = landed ? "waiting" : "needsAttention"
      expect(await reopen().advance(true)).toMatchObject({ phase, bootstrapTx: f.field(80) })
      expect(f.sends).toHaveLength(1)
    },
  )

  it.each([0, 1])(
    "resumes a tab closed before the next refund hash, with %i already sent",
    async (sent) => {
      const f = fixture()
      f.state.hash = userRecordStateHash(f.options.record)
      f.chain.recurring = true
      let checkpoint = ""
      if (sent) f.wallet.sendTx.mockImplementationOnce(f.wallet.sendTx.getMockImplementation()!)
      f.wallet.sendTx.mockImplementationOnce(async () => {
        checkpoint = (await f.storage.getItem())!
        throw new Error("tab closed before publication")
      })
      const landRefunds = () => {
        for (const batch of f.batches.values()) {
          if (!batch.broadcastTx) continue
          for (const id of batch.sourceSelection!) f.spent.add(id)
          f.chain.received.add(batch.direct!.recipientCommitment)
        }
      }
      await f.controller.advance(true)
      expect(JSON.parse(checkpoint)).toMatchObject({ fundsSent: true })
      const hashes = () =>
        [...f.batches.values()].flatMap((b) => (b.broadcastTx ? [b.broadcastTx] : []))
      const original = hashes()
      expect(original).toHaveLength(sent)
      landRefunds()
      await f.storage.setItem("future-rollup", checkpoint)
      const reopened = f.make().controller
      await reopened.advance(false, undefined, { observeOnly: true })
      expect(f.sends).toHaveLength(sent)
      await reopened.advance(true)
      expect(hashes()).toEqual([f.field(80), f.field(81)])
      expect(hashes().slice(0, sent)).toEqual(original)
      landRefunds()
      await expect(
        f.make().controller.advance(false, undefined, { observeOnly: true }),
      ).resolves.toMatchObject({ phase: "done" })
      expect(f.sends).toHaveLength(2)
    },
  )
}
