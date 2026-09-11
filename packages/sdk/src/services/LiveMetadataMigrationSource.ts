import { NO_FROM } from "@aztec/aztec.js/account"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import { TxHash, TxExecutionResult } from "@aztec/stdlib/tx"
import type { ViemClient } from "@aztec/ethereum/types"
import { OxidePortalContract } from "@oxide/l1-contracts"
import { keccak256, toHex, type Address, type PublicClient } from "viem"
import type { MigrationFundingBatch } from "@obsidion/core/types"
import type { ObsidionAccount } from "../obsidion/alpha/account/ObsidionAccount.js"
import type {
  MetadataMigrationSource,
  MetadataMigrationServiceOptions,
} from "./MetadataMigrationService.js"
import type { TokenService } from "./TokenService.js"
import type { ClaimSponsorContext } from "./claimSponsor.js"
import type { SipaSelfResolver, SelfResolvedSipa } from "./sipaSelfResolve.js"
import { readDepositFee, readSweepEvents, readDepositMessageKey } from "./sipaClaim.js"
import { buildSipaBroadcast, readDepositSIPAImplementation } from "./sipaIntents.js"
import { buildClaimSponsorPayload } from "../feePaymentMethod/claimSponsoredCall.js"
import { claimFpcSponsoredFee } from "../feePaymentMethod/claimFpcBatchGas.js"

export interface LiveMetadataMigrationSourceOptions {
  client: PublicClient
  wallet: MetadataMigrationServiceOptions["wallet"]
  account: ObsidionAccount
  source: { portal: Address; pool: Address; tokenService: TokenService }
  destination: {
    portal: Address
    pool: Address
    factory: Address
    rollupVersion: bigint
    tokenService: TokenService
  }
  selfResolver: SipaSelfResolver
  broadcaster: MetadataMigrationServiceOptions["broadcaster"]
  registered: MetadataMigrationServiceOptions["registered"]
  sourceSponsor(): Promise<ClaimSponsorContext>
  /** Source execution quote, in the common underlying token, including its subsidy policy. */
  quoteProcessorTip(): Promise<bigint>
  /** front-core owns persistence; the controller holds the account-scoped lock. */
  batches: {
    get(id: string): Promise<MigrationFundingBatch | undefined>
    set(id: string, batch: MigrationFundingBatch): Promise<void>
  }
}

/** Same-rollup live withdrawals. Frozen sources must use their own versioned proof adapter. */
export class LiveMetadataMigrationSource implements MetadataMigrationSource {
  readonly identity: string

  constructor(private readonly options: LiveMetadataMigrationSourceOptions) {
    const o = options
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          sourcePortal: o.source.portal.toLowerCase(),
          sourcePool: o.source.pool.toLowerCase(),
          sourceToken: o.source.tokenService.tokenAddress.toString(),
          account: o.account.getAddress().toString(),
          destinationPortal: o.destination.portal.toLowerCase(),
          destinationPool: o.destination.pool.toLowerCase(),
          destinationFactory: o.destination.factory.toLowerCase(),
          destinationRollup: String(o.destination.rollupVersion),
          recipient: o.registered.user.toString(),
        }),
      ),
    )
  }

  private portal(address: Address) {
    return new OxidePortalContract(this.options.client as unknown as ViemClient, address)
  }

  private async validateRoute() {
    const o = this.options
    const source = this.portal(o.source.portal)
    const destination = this.portal(o.destination.portal)
    const [
      info,
      sourceToken,
      destinationToken,
      sourcePool,
      destinationPool,
      fromAsset,
      toAsset,
      sourceRollup,
      destinationRollup,
    ] = await Promise.all([
      o.wallet.node.getNodeInfo(),
      source.getL2Portal(),
      destination.getL2Portal(),
      source.getPool(),
      destination.getPool(),
      source.getUnderlying(),
      destination.getUnderlying(),
      source.getRollup(),
      destination.getRollup(),
    ])
    if (
      BigInt(info.rollupVersion) !== o.destination.rollupVersion ||
      !sourceRollup.equals(destinationRollup) ||
      !destinationRollup.equals(info.l1ContractAddresses.rollupAddress) ||
      !sourceToken.equals(o.source.tokenService.tokenAddress) ||
      !destinationToken.equals(o.destination.tokenService.tokenAddress) ||
      sourcePool.toString().toLowerCase() !== o.source.pool.toLowerCase() ||
      destinationPool.toString().toLowerCase() !== o.destination.pool.toLowerCase()
    ) {
      throw new Error("The source or destination deployment no longer matches this migration")
    }
    // No conversion is implied by the metadata SIPA. Only use a route whose refunded asset
    // is the destination's underlying; other funding tokens need an explicit settlement quote.
    if (!fromAsset.equals(toAsset))
      throw new Error("Migration requires a quoted asset conversion route")
    if (await destination.isFrozen()) throw new Error("The destination portal is frozen")
    return source
  }

  async state(): Promise<"live" | "empty"> {
    const source = await this.validateRoute()
    if (await source.isFrozen())
      throw new Error("Use this source deployment's frozen refund adapter")
    return (await this.options.source.tokenService.getBalance(this.options.account)) > 0n
      ? "live"
      : "empty"
  }

  private async ordinaryFee() {
    const o = this.options
    const implementation = await readDepositSIPAImplementation(
      o.client,
      o.destination.factory,
      o.destination.pool,
    )
    return readDepositFee(o.client, implementation)
  }

  private async read(id: string, recipient?: Address) {
    const batch = await this.options.batches.get(id)
    if (
      !batch ||
      batch.binding !== this.identity ||
      (recipient && batch.recipient.toLowerCase() !== recipient.toLowerCase()) ||
      BigInt(batch.amount) <= BigInt(batch.processorTip) ||
      BigInt(batch.processorTip) < 0n
    ) {
      throw new Error("Stored source batch does not match this migration")
    }
    return batch
  }

  async prepare(recipient: Address, minimumNetAmount: bigint) {
    const o = this.options
    if ((await this.state()) !== "live") throw new Error("No live source funds remain")
    const [balance, processorTip, remainingFee] = await Promise.all([
      o.source.tokenService.getBalance(o.account),
      o.quoteProcessorTip(),
      this.ordinaryFee(),
    ])
    if (processorTip < 0n || balance < minimumNetAmount + processorTip) {
      throw new Error(
        "Source funds do not cover execution, the metadata fee, and a positive deposit",
      )
    }
    let amount = minimumNetAmount + processorTip
    // Avoid leaving a remainder which cannot cover its own ordinary deposit and source tip.
    if (balance - amount <= remainingFee + processorTip) amount = balance
    const id = keccak256(
      toHex(`${this.identity}/${recipient.toLowerCase()}/${amount}/${processorTip}`),
    )
    const existing = await o.batches.get(id)
    if (!existing)
      await o.batches.set(id, {
        binding: this.identity,
        recipient,
        amount: String(amount),
        processorTip: String(processorTip),
        fromBlock: String(await o.client.getBlockNumber()),
      })
    return { id, ...(await this.restore(id, recipient)) }
  }

  async restore(id: string, recipient: Address) {
    const batch = await this.read(id, recipient)
    await this.validateRoute()
    return { netAmount: BigInt(batch.amount) - BigInt(batch.processorTip) }
  }

  /** A saved hash is never burned again, even if the node no longer recognizes it. */
  async fund(id: string, recipient: Address): Promise<void> {
    const o = this.options
    const batch = await this.read(id, recipient)
    if (batch.burnTx) {
      await this.requireIncluded(batch.burnTx, "Source withdrawal")
      return
    }
    if ((await this.state()) !== "live") throw new Error("Source funds are no longer available")
    if ((await o.quoteProcessorTip()) > BigInt(batch.processorTip)) {
      throw new Error("Source execution quote increased; the saved batch needs attention")
    }
    await o.source.tokenService.exitToL1PrivateSponsored(
      EthAddress.fromString(recipient),
      batch.amount,
      await o.sourceSponsor(),
      {
        userAccount: o.account,
        useRawAmount: true,
        processorTip: BigInt(batch.processorTip),
        beforeSubmit: async (hash) => {
          batch.burnTx = hash
          await o.batches.set(id, batch)
        },
      },
    )
  }

  private async requireIncluded(hash: string, label: string): Promise<void> {
    const receipt = await this.options.wallet.node.getTxReceipt(TxHash.fromString(hash))
    if (receipt.executionResult === TxExecutionResult.REVERTED)
      throw new Error(`${label} reverted; do not repeat its spend`)
    if (receipt.executionResult !== TxExecutionResult.SUCCESS)
      throw new Error(
        `${label} is awaiting confirmation; its saved transaction will not be sent again`,
      )
  }

  private resolve(batch: Pick<MigrationFundingBatch, "day" | "nonce">): Promise<SelfResolvedSipa> {
    const o = this.options
    if (batch.day === undefined || batch.nonce === undefined)
      throw new Error("Remaining-funds derivation coordinates are missing")
    return o.selfResolver.resolveAddress({
      user: o.registered.user,
      day: batch.day,
      nonce: batch.nonce,
      publicClient: o.client,
      sipaFactory: o.destination.factory,
      depositPool: o.destination.pool,
      rollupVersion: o.destination.rollupVersion,
    })
  }

  private async nextRemaining() {
    for (let index = 0; ; index++) {
      // Retain the original key so an already published batch survives this upgrade.
      const id = index === 0 ? "remaining" : `remaining-${index}`
      const batch = await this.options.batches.get(id)
      if (batch) await this.read(id)
      if (!batch?.received) return { id, batch }
    }
  }

  async recoverRemaining(): Promise<void> {
    const o = this.options
    const { id, batch: saved } = await this.nextRemaining()
    let batch = saved
    if (!batch) {
      if ((await this.state()) === "empty") return
      const [amount, tip, fee] = await Promise.all([
        o.source.tokenService.getBalance(o.account),
        o.quoteProcessorTip(),
        this.ordinaryFee(),
      ])
      if (tip < 0n || amount <= tip + fee)
        throw new Error("Remaining funds do not currently cover their execution and deposit fees")
      const resolution = await o.selfResolver.resolve(
        o.registered.user,
        Math.floor(Date.now() / 86_400_000),
      )
      const resolved = await this.resolve(resolution)
      batch = {
        binding: this.identity,
        recipient: resolved.sipaAddress,
        amount: String(amount),
        processorTip: String(tip),
        fromBlock: String(await o.client.getBlockNumber()),
        day: resolution.day,
        nonce: resolution.nonce,
      }
      await o.batches.set(id, batch)
    }
    batch = await this.read(id)
    const resolved = await this.resolve(batch)
    if (resolved.sipaAddress.toLowerCase() !== batch.recipient.toLowerCase())
      throw new Error("Remaining-funds recipient changed")
    if (!batch.broadcastTx) {
      const innerCalls = (
        await buildSipaBroadcast(o.broadcaster, {
          recipient: o.registered.user,
          sharedSecretSalt: resolved.resolution.messageSecret,
          implementation: EthAddress.fromString(resolved.sipaArgs.implementation),
          recoveryAddress: resolved.resolution.recoveryAddress,
          depositPool: EthAddress.fromString(o.destination.pool),
          resweepable: true,
          intent: resolved.intent,
        }).request()
      ).calls
      const payload = await buildClaimSponsorPayload({ ...o.registered, innerCalls })
      await o.wallet.sendTx(payload, {
        from: NO_FROM,
        sendMessagesAs: o.registered.user,
        additionalScopes: [o.registered.user],
        fee: claimFpcSponsoredFee(o.registered.policy, innerCalls),
        beforeSubmit: async (hash) => {
          batch!.broadcastTx = hash
          await o.batches.set(id, batch!)
        },
      })
      return
    }
    await this.requireIncluded(batch.broadcastTx, "Remaining-funds broadcast")
    if (!batch.burnTx) {
      await this.fund(id, resolved.sipaAddress)
      return
    }
    // Sweep and message evidence survives source tx pruning, so receipt import does not depend
    // on the source node continuing to serve an old withdrawal receipt.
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
    await o.batches.set(id, { ...batch, received: true })
  }

  async remainingComplete(): Promise<boolean> {
    if ((await this.nextRemaining()).batch) return false
    return (await this.state()) === "empty"
  }
}
