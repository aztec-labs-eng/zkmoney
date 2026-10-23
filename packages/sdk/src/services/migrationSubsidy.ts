import {
  canMigrate,
  MigrationFlow,
  readMigrationSubsidyStatus,
  type MigrationSubsidyStatus,
} from "@oxide/l1-contracts/migration.js"
import { migratedAmount } from "@oxide/oxide-lib/migration_executor.js"
import type { FrozenRefundKind } from "@obsidion/core/types"
import type { Address, PublicClient } from "viem"
import { MigrationSubsidyNotReadyError } from "./FrozenMetadataMigrationSource.js"

/**
 * The one read of a migration subsidy. Today oxide reads the terms and the state in one call; the
 * next oxide release splits them (`readMigrationSubsidyTerms`, `readMigrationSubsidyState`), and
 * only this function changes then.
 */
export function readMigrationSubsidy(
  client: Pick<PublicClient, "readContract">,
  subsidy: Address,
): Promise<MigrationSubsidyStatus> {
  return readMigrationSubsidyStatus(client, subsidy)
}

/** What changes on a subsidy after its deployment. Every other field is a fixed term. */
type MigrationSubsidyState = Pick<
  MigrationSubsidyStatus,
  "balance" | "config" | "sourceFrozen" | "priceFeed"
>

/** The executor flow of a refund of `kind`. */
export function migrationFlowOf(kind: FrozenRefundKind): MigrationFlow {
  switch (kind) {
    case "frozen-deposit":
      return MigrationFlow.FrozenDepositRefund
    case "unprocessed-deposit":
      return MigrationFlow.UnprocessedDepositRefund
    default:
      return MigrationFlow.FrozenNotesRefund
  }
}

/**
 * One runtime's view of a migration subsidy. It keeps the first status it reads. A fresh read
 * replaces only the state (balance, config, frozen flag, price feed answer) and keeps the terms.
 */
export class MigrationSubsidyReader {
  private status?: Promise<MigrationSubsidyStatus>

  constructor(
    private readonly client: Pick<PublicClient, "readContract" | "getBlock" | "getGasPrice">,
    private readonly subsidy: Address,
  ) {}

  /** The status the runtime keeps, read on first use. */
  read(): Promise<MigrationSubsidyStatus> {
    if (!this.status) this.keep(readMigrationSubsidy(this.client, this.subsidy))
    return this.status!
  }

  /** The kept terms with the state read now, as before a broadcast. */
  async fresh(): Promise<MigrationSubsidyStatus> {
    const [terms, now] = await Promise.all([
      this.read(),
      readMigrationSubsidy(this.client, this.subsidy),
    ])
    const state: MigrationSubsidyState = {
      balance: now.balance,
      config: now.config,
      sourceFrozen: now.sourceFrozen,
      priceFeed: {
        ...terms.priceFeed,
        answer: now.priceFeed.answer,
        updatedAt: now.priceFeed.updatedAt,
      },
    }
    const status = { ...terms, ...state }
    this.keep(Promise.resolve(status))
    return status
  }

  /**
   * Throws {@link MigrationSubsidyNotReadyError} with oxide's `canMigrate` reasons unless the
   * subsidy pays the relayer of a refund of `kind` and `amount`, at the latest block's gas price
   * and time. `fresh` reads the state again first.
   */
  async check(kind: FrozenRefundKind, amount: bigint, fresh: boolean): Promise<void> {
    const [status, block, gasPriceWei] = await Promise.all([
      fresh ? this.fresh() : this.read(),
      this.client.getBlock({ blockTag: "latest" }),
      this.client.getGasPrice(),
    ])
    const { ok, reasons } = canMigrate(status, {
      flow: migrationFlowOf(kind),
      migratedAmount: migratedAmount(amount, 0n),
      gasPriceWei,
      ...(block.baseFeePerGas == null ? {} : { baseFeeWei: block.baseFeePerGas }),
      nowSeconds: block.timestamp,
    })
    if (!ok) throw new MigrationSubsidyNotReadyError(reasons)
  }

  private keep(pending: Promise<MigrationSubsidyStatus>) {
    pending.catch(() => {
      if (this.status === pending) this.status = undefined
    })
    this.status = pending
  }
}
