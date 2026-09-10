import type { AztecNode } from "@aztec/aztec.js/node"
import type { Contract } from "@aztec/aztec.js/contracts"
import type { AztecAddress } from "@aztec/aztec.js/addresses"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import type { OxidePortalContract } from "@oxide/l1-contracts"
import { getRefundableFrozenNotes } from "@oxide/oxide-client/frozen_notes.js"
import type { SpendMetadataResolver } from "@oxide/oxide-client/token_operations_collector.js"
import { computeNoteNullifier } from "@oxide/oxide-lib/hash.js"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"
import { MAX_FROZEN_NOTES_PER_REFUND } from "@oxide/refund-proof/frozen_notes_refund/types.js"
import { keccak256, toHex, type Address } from "viem"
import { MigrationService } from "./MigrationService.js"
import {
  FrozenMetadataMigrationSource,
  type FrozenMigrationRuntime,
} from "./FrozenMetadataMigrationSource.js"

interface Options {
  node: AztecNode
  token: Contract
  portal: OxidePortalContract
  pool: Address
  rollup: Address
  rollupVersion: bigint
  owner: AztecAddress
  resolveSpendMetadata: SpendMetadataResolver
  teeSigner: TeeSigner
  subsidyManager: Address
  sourcePoolAbi: "current" | "legacy-floors"
}

/** Current-generation refund adapter. Older source generations must run their own SDK realm. */
export class FrozenNotesMigrationRuntime implements FrozenMigrationRuntime {
  readonly identity: string
  private readonly migration: MigrationService

  constructor(private readonly o: Options) {
    this.identity = keccak256(
      toHex(
        JSON.stringify({
          generation: "aztec-5.2.0/oxide-7289520966f026140e1c56158142658b1de7522d",
          portal: o.portal.address.toString(),
          pool: o.pool,
          rollup: o.rollup,
          version: String(o.rollupVersion),
          token: o.token.address.toString(),
          owner: o.owner.toString(),
          subsidyManager: o.subsidyManager,
          sourcePoolAbi: o.sourcePoolAbi,
        }),
      ),
    )
    this.migration = new MigrationService({
      node: o.node,
      token: o.token,
      exit: {
        portal: o.portal,
        teeSigner: o.teeSigner,
        owner: o.owner,
        resolveSpendMetadata: o.resolveSpendMetadata,
      },
    })
  }

  async validate(destinationAsset: Address): Promise<void> {
    const o = this.o
    const [info, pool, token, rollup, version, asset, frozen] = await Promise.all([
      o.node.getNodeInfo(),
      o.portal.getPool(),
      o.portal.getL2Portal(),
      o.portal.getRollup(),
      o.portal.getRollupVersion(),
      o.portal.getUnderlying(),
      o.portal.isFrozen(),
    ])
    if (
      info.nodeVersion.replace(/^v/, "") !== "5.2.0" ||
      !frozen ||
      pool.toString().toLowerCase() !== o.pool.toLowerCase() ||
      !token.equals(o.token.address) ||
      rollup.toString().toLowerCase() !== o.rollup.toLowerCase() ||
      !rollup.equals(info.l1ContractAddresses.rollupAddress) ||
      version !== o.rollupVersion ||
      BigInt(info.rollupVersion) !== version ||
      asset.toString().toLowerCase() !== destinationAsset.toLowerCase()
    ) {
      throw new Error(
        "Frozen source does not match its pinned proof generation or destination funding asset",
      )
    }
  }

  private async notes() {
    const o = this.o
    const notes = await getRefundableFrozenNotes(
      o.portal,
      o.token,
      o.node,
      o.owner,
      o.resolveSpendMetadata,
    )
    return Promise.all(
      notes.map(async (note) => ({
        note,
        id: (
          await computeNoteNullifier(
            note.provenNoteHash,
            o.token.address,
            (
              await o.resolveSpendMetadata(note)
            ).masterNullifierHidingKey,
          )
        ).toString(),
      })),
    )
  }

  async candidates() {
    return {
      maxBatchSize: MAX_FROZEN_NOTES_PER_REFUND,
      notes: (await this.notes()).map(({ id, note }) => ({
        id,
        amount: String(note.amount.toBigInt()),
      })),
    }
  }

  async build(selection: string[], recipient: Address, processorTip: bigint) {
    if (
      !selection.length ||
      selection.length > MAX_FROZEN_NOTES_PER_REFUND ||
      new Set(selection).size !== selection.length
    ) {
      throw new Error("Invalid frozen refund selection")
    }
    const candidates = await this.notes()
    const available = new Map<string, (typeof candidates)[number]["note"]>(
      candidates.map(({ id, note }) => [id, note]),
    )
    const notes = selection.map((id) => {
      const note = available.get(id)
      if (!note) throw new Error("A selected frozen note is no longer refundable")
      return note
    })
    const amount = notes.reduce((sum, note) => sum + note.amount.toBigInt(), 0n)
    if (processorTip < 0n || amount <= processorTip)
      throw new Error("Frozen refund cannot cover its execution quote")
    const operation = await this.migration.emitExitL1Operation({
      notes,
      l1Recipient: EthAddress.fromString(recipient),
      processorTip,
      sourcePoolAbi: this.o.sourcePoolAbi,
      exitSubsidyManager: this.o.subsidyManager,
    })
    return { amount, operation }
  }

  async refunded(selection: string[]): Promise<boolean> {
    return (
      selection.length > 0 &&
      (
        await Promise.all(
          selection.map((id) => this.o.portal.isRefundNullifierSpent(Fr.fromString(id))),
        )
      ).every(Boolean)
    )
  }
}

/** Select from actual portal state; never freezes a live source to reuse the refund path. */
export async function createLocalMetadataMigrationSource(
  options: import("./LiveMetadataMigrationSource.js").LiveMetadataMigrationSourceOptions & {
    teeSigner: TeeSigner
    sourcePoolAbi: "current" | "legacy-floors"
    subsidyManager: Address
  },
) {
  const { OxidePortalContract } = await import("@oxide/l1-contracts")
  const portal = new OxidePortalContract(options.client as never, options.source.portal)
  if (!(await portal.isFrozen())) {
    const { LiveMetadataMigrationSource } = await import("./LiveMetadataMigrationSource.js")
    return new LiveMetadataMigrationSource(options)
  }
  const info = await options.wallet.node.getNodeInfo()
  const destination = new OxidePortalContract(options.client as never, options.destination.portal)
  return new FrozenMetadataMigrationSource({
    ...options,
    destinationAsset: (await destination.getUnderlying()).toString() as Address,
    runtime: new FrozenNotesMigrationRuntime({
      node: options.wallet.node,
      token: await options.source.tokenService.getTokenContract(),
      portal,
      pool: options.source.pool,
      rollup: info.l1ContractAddresses.rollupAddress.toString() as Address,
      rollupVersion: BigInt(info.rollupVersion),
      owner: options.account.getAddress(),
      resolveSpendMetadata: await options.account.makeSpendMetadataResolver(),
      teeSigner: options.teeSigner,
      subsidyManager: options.subsidyManager,
      sourcePoolAbi: options.sourcePoolAbi,
    }),
  })
}
