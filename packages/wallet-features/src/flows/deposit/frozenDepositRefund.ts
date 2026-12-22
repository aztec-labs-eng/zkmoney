import { WalletError } from "@obsidion/core/errors"
import type { Address } from "viem"
import { bridgeUnderlying } from "@obsidion/core/oxide"
import {
  portalContract,
  refundedMoves,
  tokenMetadata,
  type DepositTokenFacts,
  type L1ExitChannel,
  type OpenSourceChain,
  type Page,
  type Session,
  type SipaDeposit,
} from "@obsidion/front-core/headless"
import type { FrozenRefundCandidate } from "@obsidion/sdk"
import {
  createWebMetadataMigration,
  type MigrationAuth,
  type MigrationSession,
} from "../migration/createWebMetadataMigration"
import {
  noteOldVersionWithdrawn,
  openOldVersionExit,
  type WithdrawableSource,
} from "../migration/oldVersionWithdraw"
import { sweptDepositsOf } from "../migration/sourceSipaSources"
import {
  runFrozenExit,
  type FrozenExitProgress,
  type FrozenExitRuntime,
} from "../withdraw/frozenExitRun"

export interface FrozenDeposit {
  source: Pick<WithdrawableSource, "source" | "open">
  leafIndexes: string[]
  amount: bigint
  symbol: string
  decimals: number
}

export type FrozenDepositSession = MigrationSession & {
  auth: MigrationAuth
  page: DepositTokenFacts
}

export async function findFrozenDeposit(
  session: FrozenDepositSession,
  record: SipaDeposit,
  sourceChain: OpenSourceChain,
): Promise<FrozenDeposit | null> {
  const { sipaDeposits, wallet, account, token, contractService, auth, page } = session
  if (!account || !token)
    throw new WalletError("refund.signedOut", "Sign in to refund this deposit.")
  const publicClient = page.chain.l1Client()
  const [current, sources, head] = await Promise.all([
    session.page.chain.oxideTuple.read(),
    session.page.chain.retiredRollupSources.read(),
    publicClient.getBlockNumber({ cacheTime: 0 }),
  ])
  for (const tuple of sources) {
    if (!tuple.depositSIPAImplementation && !tuple.registrationSIPAImplementation) continue
    if (!(await portalContract(publicClient, tuple.portal as Address).isFrozen())) continue
    const { descriptors } = await sweptDepositsOf({ page, publicClient, tuple, scanHead: head }, [
      {
        sipaAddress: record.sipaAddress,
        recipientL2Address: record.recipientL2Address,
        messageSecret: record.messageSecret,
        recipientCommitment: record.recipientHash,
      },
    ])
    if (!descriptors.length) continue
    const { symbol, decimals } = await tokenMetadata(
      session.page,
      bridgeUnderlying(tuple) as Address,
    )
    return {
      source: {
        source: tuple,
        open: async (tipRecipient) =>
          createWebMetadataMigration({
            wallet: await wallet.ready(),
            account: await account.ready(),
            deposits: sipaDeposits,
            auth,
            own: session,
            sourceChain,
            handle: session.identity.get().value?.handle,
            contractService: await contractService.ready(),
            toTokenService: await token.ready(),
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

export async function refundFrozenDeposit(
  session: Pick<Session, "moves"> & { page: Pick<Page, "chain" | "now"> },
  found: FrozenDeposit,
  recipient: Address,
  channel: L1ExitChannel,
  onBatch?: (progress: FrozenExitProgress) => void,
) {
  const exit = await openOldVersionExit(session.page, found.source, channel.target)
  const runtime: FrozenExitRuntime = {
    build: (...args) => exit.runtime.build(...args),
    candidates: async (opts) => {
      const read = await exit.runtime.candidates(opts)
      return { ...read, candidates: pickFrozenDeposits(read.candidates, found.leafIndexes) }
    },
  }
  let moved = false
  try {
    const result = await exit.lockNow(() =>
      runFrozenExit(
        refundedMoves(session),
        runtime,
        channel,
        (progress) => {
          moved = true
          onBatch?.(progress)
        },
        recipient,
      ),
    )
    if (!result.hashes.length) throw new WalletError("refund.nothingLeft")
    return result
  } finally {
    if (moved) noteOldVersionWithdrawn()
  }
}
