/**
 * Settings recovery for a previous version's deposit address whose sweep is stuck in its frozen
 * portal: the refund proof for that address's deposits alone, paid to an Ethereum address the user
 * picks. The user's L1 wallet submits it and pays the gas.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { erc20Abi, toHex, type Address, type Hex } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import type { FrozenDepositDescriptor, OxideEnvTuple } from "@obsidion/core/types"
import {
  deploymentScanRange,
  scanSweptDeposits,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import {
  ContractService,
  TokenService,
  type FrozenRefundCandidate,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getOxideTuple, getRetiredRollupSources, l1PublicClient } from "../../config/oxideTuple"
import { createWebMetadataMigration } from "../migration/createWebMetadataMigration"
import {
  noteOldVersionWithdrawn,
  openOldVersionExit,
  type WithdrawableSource,
} from "../migration/oldVersionWithdraw"
import { portalContract } from "../token/oxideToken"
import type { L1ExitChannel } from "./sipaRecovery"

type Active = { wallet: ObsidionWallet; account: ObsidionAccount }

/** One deposit address's sweeps that a frozen old version's portal still holds. */
export interface FrozenDeposit {
  source: Pick<WithdrawableSource, "source" | "open">
  /** Inbox leaf indexes of the address's sweeps, decimal. */
  leafIndexes: string[]
  amount: bigint
  symbol: string
  decimals: number
}

/**
 * `record`'s sweeps into a frozen old version's portal, or null when no such portal holds any. The
 * migration check may not know the address, so its sweeps go to the refund runtime with it.
 */
export async function findFrozenDeposit(
  record: SIPADepositRecord,
  active: Active,
): Promise<FrozenDeposit | null> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const [sources, head] = await Promise.all([
    getRetiredRollupSources(config),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ])
  for (const tuple of sources) {
    // A deployment without SIPAs, such as Sky savings, handed out no deposit address.
    if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) continue
    if (!(await portalContract(publicClient, tuple.portal as Address).isFrozen())) continue
    const range = await deploymentScanRange(publicClient, tuple, head)
    const { descriptors } = await scanSweptDeposits(
      {
        publicClient,
        portal: tuple.portal as Address,
        token: tuple.token as Address,
        fromBlock: range.fromBlock,
        head: range.toBlock,
      },
      [
        {
          sipaAddress: record.sipaAddress,
          recipientL2Address: record.recipientL2Address,
          messageSecret: record.messageSecret,
          recipientCommitment: record.recipientHash,
        },
      ],
    )
    if (!descriptors.length) continue
    const token = { address: bridgeUnderlying(tuple) as Address, abi: erc20Abi } as const
    const [symbol, decimals] = await Promise.all([
      publicClient.readContract({ ...token, functionName: "symbol" }),
      publicClient.readContract({ ...token, functionName: "decimals" }),
    ])
    return {
      source: {
        source: tuple,
        open: (tipRecipient) => withdrawalSession(active, tuple, descriptors, tipRecipient),
      },
      leafIndexes: descriptors.map((d) => d.messageLeafIndex),
      amount: descriptors.reduce((sum, d) => sum + BigInt(d.amount), 0n),
      symbol,
      decimals,
    }
  }
  return null
}

/** `historic`'s withdrawal session into the pinned deployment, as the migration check opens one. */
async function withdrawalSession(
  active: Active,
  historic: OxideEnvTuple,
  extraDeposits: FrozenDepositDescriptor[],
  tipRecipient?: Address,
) {
  const current = await getOxideTuple(getConfig())
  return createWebMetadataMigration({
    ...active,
    contractService: ContractService.getInstance(),
    toTokenService: await TokenService.create(
      active.wallet,
      active.account,
      AztecAddress.fromStringUnsafe(current.l2Token),
    ),
    historic,
    current,
    withdrawal: true,
    tipRecipient,
    extraDeposits,
  })
}

/** The deposit refunds among `candidates` that name one of `leafIndexes`. */
export const pickFrozenDeposits = (
  candidates: readonly FrozenRefundCandidate[],
  leafIndexes: readonly string[],
) =>
  candidates.filter(
    (c) =>
      (c.kind === "frozen-deposit" || c.kind === "unprocessed-deposit") &&
      c.leafIndex !== undefined &&
      leafIndexes.includes(c.leafIndex),
  )

/** Refunds `found` to `recipient`, one deposit per transaction. Resolves to the L1 tx hashes. */
export async function refundFrozenDeposit(
  found: FrozenDeposit,
  recipient: Address,
  channel: L1ExitChannel,
): Promise<Hex[]> {
  const exit = await openOldVersionExit(found.source, channel.target)
  const hashes: Hex[] = []
  try {
    return await exit.lock(async () => {
      const { candidates } = await exit.runtime.candidates({ fresh: true })
      const picked = pickFrozenDeposits(candidates, found.leafIndexes)
      if (!picked.length)
        throw new Error("This deposit has nothing left to refund. It may already be refunded.")
      for (const deposit of picked) {
        const { operation } = await exit.runtime.build(
          { kind: deposit.kind, ids: [deposit.id] },
          recipient,
          0n,
        )
        const hash = await channel.sendTransaction(
          operation.target.toString() as Address,
          toHex(operation.calldata),
        )
        if (!(await channel.waitForReceipt(hash)))
          throw new Error(`Refund transaction ${hash} reverted, so it moved nothing. Try again.`)
        hashes.push(hash)
      }
      return hashes
    })
  } finally {
    // The old version holds less now: Home and Withdraw read it again.
    if (hashes.length) noteOldVersionWithdrawn()
  }
}
