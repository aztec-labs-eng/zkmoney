/**
 * Settings recovery for a previous version's deposit address whose sweep is stuck in its frozen
 * portal: the refund proof for that address's deposits alone, paid to an Ethereum address the user
 * picks. The user's L1 wallet submits it and pays the gas.
 */
import { erc20Abi, type Address } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import {
  deploymentScanRange,
  scanSweptDeposits,
  type SIPADepositRecord,
} from "@obsidion/front-core"
import type {
  ContractService,
  FrozenRefundCandidate,
  ObsidionAccount,
  ObsidionWallet,
  TokenService,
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
import {
  runFrozenExit,
  type FrozenExitProgress,
  type FrozenExitRuntime,
} from "../withdraw/frozenExitRun"
import type { L1ExitChannel } from "./sipaRecovery"

/** The session's account and services on the pinned deployment. */
export interface ActiveSession {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  tokenService: TokenService
}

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
  active: ActiveSession,
): Promise<FrozenDeposit | null> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const [current, sources, head] = await Promise.all([
    getOxideTuple(config),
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
        open: (tipRecipient) =>
          createWebMetadataMigration({
            wallet: active.wallet,
            account: active.account,
            contractService: active.contractService,
            toTokenService: active.tokenService,
            historic: tuple,
            current,
            withdrawal: true,
            tipRecipient,
            extraDeposits: descriptors,
          }),
      },
      leafIndexes: descriptors.map((d) => d.messageLeafIndex),
      amount: descriptors.reduce((sum, d) => sum + BigInt(d.amount), 0n),
      symbol,
      decimals,
    }
  }
  return null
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

/** Refunds `found` to `recipient` in a frozen exit's batches. The submitter pays the gas. */
export async function refundFrozenDeposit(
  found: FrozenDeposit,
  recipient: Address,
  channel: L1ExitChannel,
  onBatch?: (progress: FrozenExitProgress) => void,
) {
  const exit = await openOldVersionExit(found.source, channel.target)
  const runtime: FrozenExitRuntime = {
    build: (...args) => exit.runtime.build(...args),
    candidates: async (opts) => {
      const read = await exit.runtime.candidates(opts)
      return { ...read, candidates: pickFrozenDeposits(read.candidates, found.leafIndexes) }
    },
  }
  let moved = false
  try {
    const result = await exit.lock(() =>
      runFrozenExit(
        runtime,
        channel,
        (progress) => {
          moved = true
          onBatch?.(progress)
        },
        recipient,
      ),
    )
    if (!result.hashes.length)
      throw new Error("This deposit has nothing left to refund. It may already be refunded.")
    return result
  } finally {
    // The old version holds less now: Home and Withdraw read it again.
    if (moved) noteOldVersionWithdrawn()
  }
}
