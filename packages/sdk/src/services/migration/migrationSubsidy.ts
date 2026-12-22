import {
  canMigrate,
  MigrationFlow,
  migrationSubsidyStatus,
  readMigrationSubsidyState,
  readMigrationSubsidyTerms,
  type MigrationSubsidyStatus,
  type MigrationSubsidyTerms,
} from "@obsidion/l1-contracts/migration.js"
import { MigrationExecutorAbi } from "@obsidion/l1-contracts/artifacts.js"
import { migratedAmount } from "@obsidion/l1-contracts/migration_executor.js"
import type { FrozenRefundKind } from "@obsidion/core/types"
import { keccak256, type Address, type PublicClient } from "viem"
import { sameAddress } from "../../oxide/address.js"
import {
  MigrationSubsidyNotReadyError,
  type MigrationExecutorRoute,
} from "./FrozenMetadataMigrationSource.js"

export function migrationFlowOf(kind: FrozenRefundKind): MigrationFlow {
  switch (kind) {
    case "frozen-deposit":
      return MigrationFlow.FrozenDepositsRefund
    case "unprocessed-deposit":
      return MigrationFlow.UnprocessedDepositRefund
    default:
      return MigrationFlow.FrozenNotesRefund
  }
}

export class MigrationSubsidyReader {
  private terms?: Promise<MigrationSubsidyTerms>
  private status?: Promise<MigrationSubsidyStatus>
  private codeHash?: Promise<string>
  private executorTerms?: Promise<{
    subsidy: Address
    sourcePortal: Address
    destinationPortal: Address
  }>

  constructor(
    private readonly client: Pick<
      PublicClient,
      "readContract" | "getBlock" | "getGasPrice" | "getCode"
    > &
      Partial<Pick<PublicClient, "multicall" | "chain">>,
    private readonly subsidy: Address,
  ) {}

  private stateClient(): Parameters<typeof readMigrationSubsidyState>[0] {
    const client = this.client
    if (client.multicall && client.chain?.contracts?.multicall3) return client
    return { readContract: client.readContract.bind(client) }
  }

  async assertServes(route: MigrationExecutorRoute): Promise<void> {
    const terms = await this.readTerms()
    if (
      !sameAddress(terms.executor, route.executor) ||
      !sameAddress(terms.sourcePortal, route.sourcePortal) ||
      !sameAddress(terms.destinationPortal, route.destinationPortal) ||
      !sameAddress(terms.token, route.payoutToken)
    )
      throw new Error("The migration subsidy does not serve this source and destination")
    const executor = await this.readExecutorTerms(route.executor)
    if (
      !sameAddress(executor.subsidy, this.subsidy) ||
      !sameAddress(executor.sourcePortal, route.sourcePortal) ||
      !sameAddress(executor.destinationPortal, route.destinationPortal)
    )
      throw new Error("The migration executor does not use this subsidy, source and destination")
    if (!this.codeHash) {
      const pending = this.client
        .getCode({ address: route.operationExecutor })
        .then((code) => (code && code !== "0x" ? keccak256(code) : "0x"))
      pending.catch(() => {
        if (this.codeHash === pending) this.codeHash = undefined
      })
      this.codeHash = pending
    }
    if (!sameAddress(await this.codeHash, terms.operationExecutorCodeHash))
      throw new Error("The migration subsidy does not pay the relayer of this deployment")
  }

  private readExecutorTerms(executor: Address) {
    if (!this.executorTerms) {
      const read = (functionName: "SUBSIDY" | "SOURCE_PORTAL" | "DESTINATION_PORTAL") =>
        this.client.readContract({
          address: executor,
          abi: MigrationExecutorAbi,
          functionName,
        }) as Promise<Address>
      const pending = Promise.all([
        read("SUBSIDY"),
        read("SOURCE_PORTAL"),
        read("DESTINATION_PORTAL"),
      ]).then(([subsidy, sourcePortal, destinationPortal]) => ({
        subsidy,
        sourcePortal,
        destinationPortal,
      }))
      pending.catch(() => {
        if (this.executorTerms === pending) this.executorTerms = undefined
      })
      this.executorTerms = pending
    }
    return this.executorTerms
  }

  private readTerms(): Promise<MigrationSubsidyTerms> {
    if (!this.terms) {
      const pending = readMigrationSubsidyTerms(this.client, this.subsidy)
      pending.catch(() => {
        if (this.terms === pending) this.terms = undefined
      })
      this.terms = pending
    }
    return this.terms
  }

  read(): Promise<MigrationSubsidyStatus> {
    if (!this.status) this.keep(this.fresh())
    return this.status!
  }

  async fresh(): Promise<MigrationSubsidyStatus> {
    const terms = await this.readTerms()
    const status = migrationSubsidyStatus(
      terms,
      await readMigrationSubsidyState(this.stateClient(), terms),
    )
    this.keep(Promise.resolve(status))
    return status
  }

  async check(kind: FrozenRefundKind, amount: bigint, fresh: boolean): Promise<void> {
    const [status, block, gasPriceWei] = await Promise.all([
      fresh ? this.fresh() : this.read(),
      this.client.getBlock({ blockTag: "latest" }),
      this.client.getGasPrice(),
    ])
    const evaluate = (s: MigrationSubsidyStatus) =>
      canMigrate(s, {
        flow: migrationFlowOf(kind),
        migratedAmount: migratedAmount(amount, 0n),
        gasPriceWei,
        ...(block.baseFeePerGas == null ? {} : { baseFeeWei: block.baseFeePerGas }),
        nowSeconds: block.timestamp,
      })
    let result = evaluate(status)
    if (!result.ok && !fresh) result = evaluate(await this.fresh())
    if (!result.ok) throw new MigrationSubsidyNotReadyError(result.reasons)
  }

  private keep(pending: Promise<MigrationSubsidyStatus>) {
    pending.catch(() => {
      if (this.status === pending) this.status = undefined
    })
    this.status = pending
  }
}
