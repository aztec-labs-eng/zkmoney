import { Fr } from "@aztec-labs/aztec.js/fields"
import type { MigrationDirectDeposit } from "@obsidion/core/types"
import type { Address, Hex } from "viem"
import { directDepositKey, type SipaDeposits } from "../engine/deposits/sipaDeposits"
import type { UpgradeBatchItem } from "../core/migration/upgradeActivity"
import { bestEffort, WalletError } from "../engine/errors"
import { sipaRowByPortal, type SipaRow } from "./sipaRows"

type DirectBatch = Pick<UpgradeBatchItem, "run" | "direct" | "fromBlock" | "amount">

export interface DirectMigrationDepositDeps {
  now: () => number
  store: Pick<SipaDeposits, "get" | "apply">
  batches(): Promise<readonly DirectBatch[]>
  rows: readonly SipaRow[]
  destinationPortal(batch: DirectBatch): Address | undefined
  recipient: string
  l1ChainId: number
  networkId: string
  secret(
    direct: MigrationDirectDeposit,
  ): Promise<{ recipientCommitment: Hex; sharedSecret: bigint }>
}

export async function ensureDirectMigrationDepositRecords(
  deps: DirectMigrationDepositDeps,
): Promise<number> {
  let written = 0
  for (const batch of await deps.batches()) {
    const direct = batch.direct
    if (!direct) continue
    const key = directDepositKey(direct.recipientCommitment)
    const created = await bestEffort(
      "storage.unavailable",
      (async () => {
        const existing = await deps.store.get(key)
        if (!existing) return ensure(deps, batch, direct)
        if (existing.direct && existing.direct.expected === undefined) {
          await deps.store.apply(key, {
            type: "directBatch",
            fields: {
              ...existing,
              networkId: deps.networkId,
              direct: { ...existing.direct, expected: batch.amount },
            },
          })
        }
        return false
      })().catch((error: unknown) => {
        throw new WalletError("storage.unavailable", direct.recipientCommitment, { cause: error })
      }),
    )
    if (created) written += 1
  }
  return written
}

async function ensure(
  deps: DirectMigrationDepositDeps,
  batch: DirectBatch,
  direct: MigrationDirectDeposit,
): Promise<boolean> {
  const commitment = direct.recipientCommitment.toLowerCase() as Hex
  const portal = deps.destinationPortal(batch)
  const row = portal && sipaRowByPortal(deps.rows, portal)
  if (!row)
    throw new WalletError("config.invalid", `no rail row for the destination portal ${portal}`)
  const { recipientCommitment, sharedSecret } = await deps.secret(direct)
  if (recipientCommitment.toLowerCase() !== commitment)
    throw new WalletError(
      "migration.batchMismatch",
      "the batch's commitment does not derive from its coordinates",
    )
  const from = BigInt(batch.fromBlock ?? 0).toString()
  const key = directDepositKey(commitment)
  if (await deps.store.get(key)) return false
  const fields = {
    sipaAddress: key,
    phase: "broadcast" as const,
    recipientL2Address: deps.recipient,
    messageSecret: new Fr(sharedSecret).toString(),
    recipientHash: commitment,
    recoveryAddress: "",
    l1ChainId: deps.l1ChainId,
    networkId: deps.networkId,
    amountAtomic: "0",
    tokenSymbol: row.token.symbol,
    tokenAddress: row.token.address,
    tokenDecimals: row.token.decimals,
    startTime: deps.now(),
    direct: { recipientCommitment: commitment, executor: direct.executor, expected: batch.amount },
    fee: "0",
    observedFrom: from,
    rescanFrom: from,
  }
  return !!(await deps.store.apply(key, { type: "directBatch", fields }))
}
