import { readStakePosition } from "@obsidion/sdk"
import type { Address, PublicClient } from "viem"
import type { WithdrawalRecord } from "../bridge/types"
import type { StakingPosition } from "./types"

/** AZTEC the finished stakes put in, at their quotes. Undefined until one finishes with a quote. */
export function stakeCostBasis(records: readonly WithdrawalRecord[]): bigint | undefined {
  let total: bigint | undefined
  for (const record of records) {
    const assets = record.stakeMove?.quotedAssets
    if (record.phase !== "done" || assets === undefined) continue
    total = (total ?? 0n) + BigInt(assets)
  }
  return total
}

export async function readStakingPosition(
  client: Pick<PublicClient, "readContract">,
  params: {
    stakeVault: Address
    account: Address
    records: readonly WithdrawalRecord[]
    now?: () => number
  },
): Promise<StakingPosition> {
  const { shares, assets } = await readStakePosition(client, {
    stakeVault: params.stakeVault,
    account: params.account,
  })
  const costBasis = stakeCostBasis(params.records)
  return {
    shares,
    assets,
    ...(costBasis === undefined ? {} : { costBasis }),
    readAt: (params.now ?? Date.now)(),
  }
}
