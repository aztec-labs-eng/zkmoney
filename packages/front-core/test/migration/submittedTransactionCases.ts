import { expect, it } from "vitest"
import { TxExecutionResult, TxStatus, type TxHash } from "@aztec-labs/stdlib/tx"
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
  // Only the saved hash was dropped: the node holds whatever replaced it.
  const dropOnly = (f: InterRollupFixture, dropped: Hex) =>
    Object.assign(f.wallet.node, {
      getTxReceipt: async (hash: TxHash) => ({
        status: hash.toString() === dropped ? TxStatus.DROPPED : TxStatus.PENDING,
      }),
    })

  it.each(["bootstrap", "subscription"] as const)(
    "replaces a dropped %s once across two reopened controllers",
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
      dropOnly(f, f.field(setup === "bootstrap" ? 80 : 81))
      const advance = () =>
        setup === "bootstrap"
          ? reopen().advance(true)
          : reopen().advance(false, undefined, { observeOnly: true })
      await Promise.all([advance(), advance()])
      expect(f.sends).toHaveLength(before + 1)
      const saved = JSON.parse((await f.storage.getItem())!)
      expect(saved[`${setup}Tx`]).toBe(f.field(setup === "bootstrap" ? 81 : 82))
    },
  )

  it.each([false, true])(
    "sends a dropped bootstrap again in a live run only while its allowance is unspent: spent=%s",
    async (spent) => {
      const f = fixture()
      const live = f.make({ external: true }).controller
      await live.advance(true)
      expect(f.sends).toHaveLength(1)
      f.state.bootstrapSpent = spent
      dropOnly(f, f.field(80))
      expect(await live.advance()).toMatchObject({ bootstrapTx: f.field(spent ? 80 : 81) })
      expect(f.sends).toHaveLength(spent ? 1 : 2)
      expect(f.signRecordUpdate).toHaveBeenCalledTimes(1)
    },
  )

  it("follows a replaced bootstrap that landed after all until its record update ran", async () => {
    const f = fixture()
    const reopen = () =>
      f.make({ external: true }).controller.advance(false, undefined, { observeOnly: true })
    const live = f.make({ external: true }).controller
    await live.advance(true)
    dropOnly(f, f.field(80))
    expect(await live.advance()).toMatchObject({ bootstrapTx: f.field(81) })
    // The first send lands and spends the allowance, so its replacement drops.
    f.state.bootstrapSpent = true
    Object.assign(f.wallet.node, {
      getTxReceipt: async (hash: TxHash) =>
        hash.toString() === f.field(80)
          ? { status: TxStatus.FINALIZED, executionResult: TxExecutionResult.SUCCESS }
          : { status: TxStatus.DROPPED },
    })
    expect(await reopen()).toMatchObject({ phase: "waiting", halt: undefined })
    // Its record update used the nonce, yet the record is not the upgrade's.
    f.state.nonce += 1n
    expect(await reopen()).toMatchObject({ phase: "needsAttention", halt: "submission" })
    expect(f.sends).toHaveLength(2)
  })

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
