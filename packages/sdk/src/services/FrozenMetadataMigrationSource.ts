import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { TxHash, TxExecutionResult } from "@aztec/stdlib/tx"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import type { L1Operation } from "@oxide/l1-contracts"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { keccak256, toHex, type Address } from "viem"
import type { MetadataMigrationSource } from "./MetadataMigrationService.js"
import type { LiveMetadataMigrationSourceOptions } from "./LiveMetadataMigrationSource.js"
import { buildClaimSponsorPayload } from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { buildSipaBroadcast, readDepositSIPAImplementation } from "./sipaIntents.js"
import { readDepositFee, readDepositMessageKey, readSweepEvents } from "./sipaClaim.js"

/** Implemented inside the source generation. No source Aztec objects cross this boundary. */
export interface FrozenMigrationRuntime {
  /** Pins the source account, chain, portal, Pool, asset, verifier and proof generation. */
  identity: string
  /** Validate the source deployment, freeze state, and destination funding asset on chain. */
  validate(destinationAsset: Address): Promise<void>
  /** Fresh source data, excluding nullifiers already refunded on L1. Errors must propagate. */
  candidates(): Promise<{ maxBatchSize: number; notes: Array<{ id: string; amount: string }> }>
  /** Prove this exact selection. The runtime validates recipient, quote, and source spentness. */
  build(
    selection: string[],
    recipient: Address,
    processorTip: bigint,
  ): Promise<{
    amount: bigint
    operation: L1Operation
  }>
  /** Positive on-chain refund evidence for every selected identifier. */
  refunded(selection: string[]): Promise<boolean>
}

type Options = Pick<
  LiveMetadataMigrationSourceOptions,
  | "client"
  | "wallet"
  | "destination"
  | "selfResolver"
  | "broadcaster"
  | "registered"
  | "quoteProcessorTip"
  | "batches"
> & {
  runtime: FrozenMigrationRuntime
  destinationAsset: Address
}

/** Frozen funds are released only by broadcasts on the destination; no old-L2 transaction. */
export class FrozenMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string
  private prepared = new Map<string, Awaited<ReturnType<FrozenMigrationRuntime["build"]>>>()

  constructor(private readonly o: Options) {
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          source: o.runtime.identity,
          destination: [
            o.destination.portal,
            o.destination.pool,
            o.destination.factory,
            String(o.destination.rollupVersion),
            o.destinationAsset,
            o.registered.user.toString(),
          ],
        }),
      ),
    )
  }

  async state(): Promise<"frozen" | "empty"> {
    await this.o.runtime.validate(this.o.destinationAsset)
    return (await this.o.runtime.candidates()).notes.length ? "frozen" : "empty"
  }

  private async read(id: string, recipient?: Address) {
    const batch = await this.o.batches.get(id)
    if (
      !batch ||
      batch.binding !== this.identity ||
      !batch.sourceSelection?.length ||
      (recipient && batch.recipient.toLowerCase() !== recipient.toLowerCase()) ||
      BigInt(batch.processorTip) < 0n ||
      BigInt(batch.amount) <= BigInt(batch.processorTip)
    ) {
      throw new Error("Stored frozen batch does not match this migration")
    }
    return batch
  }

  async prepare(recipient: Address, minimumNetAmount: bigint) {
    const o = this.o
    await o.runtime.validate(o.destinationAsset)
    const [candidates, tip] = await Promise.all([o.runtime.candidates(), o.quoteProcessorTip()])
    if (
      !Number.isSafeInteger(candidates.maxBatchSize) ||
      candidates.maxBatchSize < 1 ||
      tip < 0n ||
      minimumNetAmount <= 0n
    ) {
      throw new Error("Invalid frozen-source batch limit or funding quote")
    }
    const notes = [...candidates.notes].sort((a, b) =>
      BigInt(a.amount) > BigInt(b.amount) ? -1 : 1,
    )
    const selection: string[] = []
    let amount = 0n
    for (const note of notes.slice(0, candidates.maxBatchSize)) {
      if (BigInt(note.amount) <= 0n || selection.includes(note.id))
        throw new Error("Invalid frozen-source note")
      selection.push(note.id)
      amount += BigInt(note.amount)
      if (amount >= minimumNetAmount + tip) break
    }
    if (amount < minimumNetAmount + tip)
      throw new Error(
        "No single frozen batch covers source execution and a positive destination deposit",
      )
    const id = keccak256(
      toHex(JSON.stringify([this.identity, recipient.toLowerCase(), selection, String(tip)])),
    )
    const built = await o.runtime.build(selection, recipient, tip)
    if (built.amount !== amount)
      throw new Error("Source proof amount differs from the selected notes")
    await this.validateOperation(built.operation, recipient)
    this.prepared.set(id, built)
    if (!(await o.batches.get(id)))
      await o.batches.set(id, {
        binding: this.identity,
        recipient,
        amount: String(amount),
        processorTip: String(tip),
        sourceSelection: selection,
        fromBlock: String(await o.client.getBlockNumber()),
      })
    return { id, netAmount: amount - tip, operation: built.operation }
  }

  async restore(id: string, recipient: Address) {
    const batch = await this.read(id, recipient)
    await this.o.runtime.validate(this.o.destinationAsset)
    if (await this.o.runtime.refunded(batch.sourceSelection!))
      throw new Error("The selected frozen batch has already been refunded")
    // A cached proof must not bypass fresh spentness checks when only part of a selection was
    // refunded elsewhere. The aggregate refunded() check above proves only that ALL were spent.
    const candidates = await this.o.runtime.candidates()
    const available = new Map(candidates.notes.map((note) => [note.id, BigInt(note.amount)]))
    if (
      batch.sourceSelection!.length > candidates.maxBatchSize ||
      new Set(batch.sourceSelection).size !== batch.sourceSelection!.length ||
      batch.sourceSelection!.some((id) => !available.has(id))
    ) {
      throw new Error("A selected source note is no longer refundable")
    }
    if (
      batch.sourceSelection!.reduce((sum, id) => sum + available.get(id)!, 0n) !==
      BigInt(batch.amount)
    ) {
      throw new Error("Restored source selection amount changed")
    }
    if ((await this.o.quoteProcessorTip()) > BigInt(batch.processorTip))
      throw new Error("The frozen refund execution quote increased")
    const built =
      this.prepared.get(id) ??
      (await this.o.runtime.build(batch.sourceSelection!, recipient, BigInt(batch.processorTip)))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    await this.validateOperation(built.operation, recipient)
    return { netAmount: built.amount - BigInt(batch.processorTip), operation: built.operation }
  }

  private async validateOperation(
    operation: Awaited<ReturnType<FrozenMigrationRuntime["build"]>>["operation"],
    recipient: Address,
  ) {
    // Verify against the DEPLOYED source Pool/verifier before consuming destination sponsorship.
    // eth_call discards all effects; a nonzero caller lets the source Pool simulate tip payment.
    await this.o.client.call({ account: recipient, to: operation.target, data: operation.calldata })
  }

  async fund(): Promise<void> {
    /* The destination broadcast carries the signed refund. */
  }

  private async nextRemaining() {
    for (let index = 0; ; index++) {
      const id = `remaining-${index}`
      const batch = await this.o.batches.get(id)
      if (batch) await this.read(id)
      if (!batch?.received) return { id, batch }
    }
  }

  async recoverRemaining(): Promise<void> {
    const o = this.o
    const next = await this.nextRemaining()
    let batch = next.batch
    if (!batch) {
      if ((await this.state()) === "empty") return
      const day = Math.floor(Date.now() / 86_400_000)
      const resolution = await o.selfResolver.resolve(o.registered.user, day)
      const resolved = await this.resolve(resolution)
      const fee = await readDepositFee(
        o.client,
        await readDepositSIPAImplementation(o.client, o.destination.factory, o.destination.pool),
      )
      const selected = await this.prepare(resolved.sipaAddress, fee + 1n)
      batch = { ...(await this.read(selected.id)), day, nonce: resolution.nonce }
      await o.batches.set(next.id, batch)
    }
    batch = await this.read(next.id)
    const resolved = await this.resolve(batch)
    if (resolved.sipaAddress.toLowerCase() !== batch.recipient.toLowerCase())
      throw new Error("Remaining-funds SIPA changed")
    if (!batch.broadcastTx) {
      const { operation } = await this.restore(next.id, resolved.sipaAddress)
      const innerCalls = [
        ...(
          await broadcastL1Operation(
            o.broadcaster,
            EthAddress.fromString(operation.target),
            EthAddress.fromString(operation.payoutToken),
            Buffer.from(operation.calldata.slice(2), "hex"),
          ).request()
        ).calls,
        ...(
          await buildSipaBroadcast(o.broadcaster, {
            recipient: o.registered.user,
            sharedSecretSalt: resolved.resolution.messageSecret,
            implementation: EthAddress.fromString(resolved.sipaArgs.implementation),
            recoveryAddress: resolved.resolution.recoveryAddress,
            depositPool: EthAddress.fromString(o.destination.pool),
            resweepable: true,
            intent: resolved.intent,
          }).request()
        ).calls,
      ]
      const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
      await o.wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: o.registered.user,
        additionalScopes: [o.registered.user],
        fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
        beforeSubmit: async (hash) => {
          batch!.broadcastTx = hash
          await o.batches.set(next.id, batch!)
        },
      })
      return
    }
    const receipt = await o.wallet.node.getTxReceipt(TxHash.fromString(batch.broadcastTx))
    if (receipt.executionResult === TxExecutionResult.REVERTED)
      throw new Error("Remaining-funds broadcast reverted; its saved refund requires attention")
    // Actual source refund and destination receipt remain authoritative after tx-history pruning.
    if (!(await o.runtime.refunded(batch.sourceSelection!))) return
    const sweeps = await readSweepEvents(o.client, resolved.sipaAddress, BigInt(batch.fromBlock))
    if (!sweeps.length) return
    for (const sweep of sweeps) {
      const key = await readDepositMessageKey(
        o.client,
        o.destination.portal,
        sweep.txHash,
        sweep.index,
      )
      if (!key || !(await isL1ToL2MessageReady(o.wallet.node, key))) return
      await o.destination.tokenService.ensureSweptDeposit({
        inboxIndex: sweep.index,
        amount: sweep.amount,
        recipient: o.registered.user,
        sharedSecretSalt: resolved.resolution.messageSecret,
      })
    }
    await o.batches.set(next.id, { ...batch, received: true })
  }

  private resolve(batch: Pick<MigrationFundingBatch, "day" | "nonce">) {
    if (batch.day === undefined || batch.nonce === undefined)
      throw new Error("Missing remaining-funds coordinates")
    return this.o.selfResolver.resolveAddress({
      user: this.o.registered.user,
      day: batch.day,
      nonce: batch.nonce,
      publicClient: this.o.client,
      sipaFactory: this.o.destination.factory,
      depositPool: this.o.destination.pool,
      rollupVersion: this.o.destination.rollupVersion,
    })
  }

  async remainingComplete(): Promise<boolean> {
    if ((await this.nextRemaining()).batch) return false
    return (await this.state()) === "empty"
  }
}
