import { NO_FROM } from "@aztec/aztec.js/account"
import { TxHash, TxExecutionResult } from "@aztec/stdlib/tx"
import { broadcastL1Operation } from "@oxide/oxide-client/broadcaster_calls.js"
import type { BroadcastL1Operation } from "@oxide/oxide-lib/l1_operation_calldata.js"
import { WITHDRAW_RELAYER_TIP } from "@obsidion/core/constants"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import { keccak256, toHex, type Address } from "viem"
import type { MetadataMigrationSource } from "./MetadataMigrationService.js"
import type { LiveMetadataMigrationSourceOptions } from "./LiveMetadataMigrationSource.js"
import { buildClaimSponsorPayload } from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"
import { readDepositSIPAImplementation } from "./sipaIntents.js"
import { readQuotedDepositFee } from "./metadataMigration.js"
import {
  migrationDepositCalls,
  migrationSipaCoordinates,
  receiveMigrationSweeps,
  resolveMigrationDeposit,
  type MigrationDestinationContext,
} from "./migrationDeposit.js"

/** Implemented inside the source generation. No source Aztec objects cross this boundary. */
export interface FrozenMigrationRuntime {
  /** Pins the source account, chain, portal, asset, executor and proof generation. */
  identity: string
  /** Validate the source deployment, freeze state, and destination funding asset on chain. */
  validate(destinationAsset: Address): Promise<void>
  /** Fresh source data, excluding nullifiers already refunded on L1. Errors must propagate. */
  candidates(): Promise<{ maxBatchSize: number; notes: Array<{ id: string; amount: string }> }>
  /** Prove this exact selection. The runtime validates recipient, tip, and source spentness. */
  build(
    selection: string[],
    recipient: Address,
    relayerTip: bigint,
  ): Promise<{
    amount: bigint
    operation: BroadcastL1Operation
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
  | "token"
  | "tokenService"
  | "broadcaster"
  | "registered"
  | "owner"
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
            o.destination.factory,
            String(o.destination.rollupVersion),
            o.destinationAsset,
            o.registered.user.toString(),
          ],
        }),
      ),
    )
  }

  private get deposits(): MigrationDestinationContext {
    const o = this.o
    return { ...o, node: o.wallet.node, recipient: o.registered.user, recoveryAccount: o.owner }
  }

  async state(): Promise<"frozen" | "empty"> {
    await this.o.runtime.validate(this.o.destinationAsset)
    return (await this.o.runtime.candidates()).notes.length ? "frozen" : "empty"
  }

  /** Keys a proof by what it commits to, so a batch stored under another id reuses it. */
  private proofKey(recipient: Address, selection: string[], tip: string) {
    return keccak256(
      toHex(JSON.stringify([this.identity, recipient.toLowerCase(), selection, tip])),
    )
  }

  private async read(id: string, recipient?: Address) {
    const batch = await this.o.batches.get(id)
    if (
      !batch ||
      batch.binding !== this.identity ||
      !batch.sourceSelection?.length ||
      (recipient && batch.recipient.toLowerCase() !== recipient.toLowerCase()) ||
      BigInt(batch.exitFee) < 0n ||
      BigInt(batch.amount) <= BigInt(batch.exitFee)
    ) {
      throw new Error("Stored frozen batch does not match this migration")
    }
    return batch
  }

  async prepare(recipient: Address, minimumNetAmount: bigint) {
    const o = this.o
    await o.runtime.validate(o.destinationAsset)
    // A frozen portal takes no funding cut; the refund pays only the relayer tip.
    const tip = WITHDRAW_RELAYER_TIP
    const candidates = await o.runtime.candidates()
    if (
      !Number.isSafeInteger(candidates.maxBatchSize) ||
      candidates.maxBatchSize < 1 ||
      minimumNetAmount <= 0n
    ) {
      throw new Error("Invalid frozen-source batch limit or funding quote")
    }
    const notes = [...candidates.notes].sort((a, b) =>
      BigInt(a.amount) > BigInt(b.amount) ? -1 : 1,
    )
    const selection: string[] = []
    let amount = 0n
    const take = (note: (typeof notes)[number]) => {
      if (BigInt(note.amount) <= 0n || selection.includes(note.id))
        throw new Error("Invalid frozen-source note")
      selection.push(note.id)
      amount += BigInt(note.amount)
    }
    for (const note of notes.slice(0, candidates.maxBatchSize)) {
      take(note)
      if (amount >= minimumNetAmount + tip) break
    }
    if (amount < minimumNetAmount + tip)
      throw new Error(
        "No single frozen batch covers source execution and a positive destination deposit",
      )
    // Avoid leaving a remainder which cannot cover its own refund and ordinary deposit.
    const rest = notes.slice(selection.length)
    if (
      rest.length &&
      selection.length + rest.length <= candidates.maxBatchSize &&
      rest.reduce((sum, note) => sum + BigInt(note.amount), 0n) <= (await this.ordinaryFee()) + tip
    )
      rest.forEach(take)
    const id = this.proofKey(recipient, selection, String(tip))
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
        exitFee: String(tip),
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
    if (WITHDRAW_RELAYER_TIP > BigInt(batch.exitFee))
      throw new Error("The frozen refund relayer tip increased")
    const key = this.proofKey(recipient, batch.sourceSelection!, batch.exitFee)
    const built =
      this.prepared.get(key) ??
      (await this.o.runtime.build(batch.sourceSelection!, recipient, BigInt(batch.exitFee)))
    if (built.amount !== BigInt(batch.amount))
      throw new Error("Restored source proof amount changed")
    await this.validateOperation(built.operation, recipient)
    this.prepared.set(key, built)
    return { netAmount: built.amount - BigInt(batch.exitFee), operation: built.operation }
  }

  private async validateOperation(
    operation: Awaited<ReturnType<FrozenMigrationRuntime["build"]>>["operation"],
    recipient: Address,
  ) {
    // Verify against the deployed source portal and verifier before consuming destination
    // sponsorship. eth_call discards all effects.
    await this.o.client.call({
      account: recipient,
      to: operation.target.toString() as Address,
      data: `0x${operation.calldata.toString("hex")}`,
    })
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

  private async ordinaryFee() {
    const { client, destination } = this.o
    return readQuotedDepositFee(
      client,
      destination.portal,
      await readDepositSIPAImplementation(client, destination.factory, destination.portal),
    )
  }


  async recoverRemaining(): Promise<void> {
    const o = this.o
    const next = await this.nextRemaining()
    let batch = next.batch
    if (!batch) {
      if ((await this.state()) === "empty") return
      const coordinates = migrationSipaCoordinates()
      const resolved = await this.resolve(coordinates)
      const selected = await this.prepare(resolved.sipaAddress, (await this.ordinaryFee()) + 1n)
      batch = { ...(await this.read(selected.id)), ...coordinates }
      await o.batches.set(next.id, batch)
    }
    batch = await this.read(next.id)
    const resolved = await this.resolve(batch)
    if (resolved.sipaAddress.toLowerCase() !== batch.recipient.toLowerCase())
      throw new Error("Remaining-funds SIPA changed")
    if (!batch.broadcastTx) {
      const { operation } = await this.restore(next.id, resolved.sipaAddress)
      const innerCalls = [
        ...(await broadcastL1Operation(o.broadcaster, operation).request()).calls,
        ...(await migrationDepositCalls(this.deposits, resolved)),
      ]
      const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
      await o.wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: o.registered.user,
        additionalScopes: [o.registered.user],
        fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
        onTxHash: async (hash) => {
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
    if (
      await receiveMigrationSweeps(
        this.deposits,
        resolved.sipaAddress,
        BigInt(batch.fromBlock),
        resolved.resolution.messageSecret,
      )
    )
      await o.batches.set(next.id, { ...batch, received: true })
  }

  private resolve(batch: Pick<MigrationFundingBatch, "day" | "nonce">) {
    if (batch.day === undefined || batch.nonce === undefined)
      throw new Error("Missing remaining-funds coordinates")
    return resolveMigrationDeposit(this.deposits, batch.day, batch.nonce)
  }

  async remainingComplete(): Promise<boolean> {
    if ((await this.nextRemaining()).batch) return false
    return (await this.state()) === "empty"
  }
}
