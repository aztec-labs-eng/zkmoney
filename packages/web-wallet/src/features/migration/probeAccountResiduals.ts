/**
 * Session wiring for historic residual detection: read the manifest's retired entries the profile
 * reaches, bind the unlocked wallet's stealth key / PXE / L1 client, and run `probeHistoricResiduals`.
 * Returns null when there is no history or the wallet is locked. Every still-escrowed historic
 * paylink it finds is recorded for `reconcilePendingPaylinks`.
 */
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  AppNotificationStore,
  type CheckSpent,
  deploymentScanRange,
  PendingPaylinkMigrationService,
  PendingPaylinkMigrationStore,
  TransactionStorage,
  WithdrawalStorage,
} from "@obsidion/front-core"
import {
  frozenSourceSummary,
  IntraRollupMigrationService,
  readSipaDepositsConsumed,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { getConfig } from "../../config/env"
import { getAssetTuple, getOtherManifestSources, l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { latestChainSeconds } from "../paylink/chainTime"
import { getSavingsTuple } from "../savings/savingsGateway"
import { isReadableSource, sourceChain } from "./historicTokenContext"
import { sourceFrozenEscrows, sourceLinkRows } from "./sourceFrozenEscrows"
import { sourceSavingsDeposits } from "./sourceSavingsDeposits"
import { sourceSipaSources } from "./sourceSipaSources"
import {
  awaitingFreezeResidual,
  countPendingWithdrawals,
  probeHistoricResiduals,
  type HistoricResidualSummary,
} from "./historicResiduals"

function pendingPaylinkService(storageId: string | null, checkSpent?: CheckSpent) {
  const transactions = TransactionStorage.get(webStorage)
  return {
    transactions,
    pendingPaylinks: new PendingPaylinkMigrationService({
      store: PendingPaylinkMigrationStore.get(webStorage),
      notificationStore: AppNotificationStore.get(webStorage),
      accountTransactions: () => transactions.getTransactions(),
      checkSpent,
      ownsStorage: () => getActiveStorageId() === storageId,
    }),
  }
}

const chainSeconds = (wallet: ObsidionWallet) => latestChainSeconds(wallet.node).catch(() => null)

export async function reconcilePendingPaylinks(
  wallet: ObsidionWallet,
  checkSpent?: CheckSpent,
): Promise<void> {
  const storageId = getActiveStorageId()
  const sec = await chainSeconds(wallet)
  if (sec != null) await pendingPaylinkService(storageId, checkSpent).pendingPaylinks.reconcile(sec)
}

/** Where a historic deployment's funds move: the pinned deployment, or a product of its asset. */
export interface ResidualDestination {
  tuple: OxideEnvTuple
  /** The profile asset's symbol; absent where no profile asset names the deployment. */
  symbol?: string
}

/**
 * The products another rollup's deployment of their asset moves into: the profile's assets, and the Savings bridge
 * the manifest's Sky feature names, which a profile need not list.
 */
async function assetProducts(
  config: ReturnType<typeof getConfig>,
): Promise<{ tuple: OxideEnvTuple; symbol?: string }[]> {
  const found = await Promise.all([
    ...config.assets.map(async ({ symbol }) => {
      try {
        const tuple = await getAssetTuple(config, symbol)
        return tuple ? [{ tuple, symbol }] : []
      } catch (error) {
        // Under-report; next boot retries.
        console.warn(`[migration] the ${symbol} deployment failed to load:`, error)
        return []
      }
    }),
    (async () => {
      try {
        const tuple = await getSavingsTuple(config)
        return tuple ? [{ tuple }] : []
      } catch (error) {
        console.warn("[migration] the Savings deployment failed to load:", error)
        return []
      }
    })(),
  ])
  const products = new Map<string, { tuple: OxideEnvTuple; symbol?: string }>()
  for (const product of found.flat()) {
    const portal = product.tuple.portal.toLowerCase()
    if (!products.has(portal)) products.set(portal, product)
  }
  return [...products.values()]
}

export async function probeAccountResiduals(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
): Promise<{
  current: OxideEnvTuple
  historic: OxideEnvTuple[]
  /** Each historic deployment's destination by lowercase portal. */
  destinations: ReadonlyMap<string, ResidualDestination>
  residuals: HistoricResidualSummary[]
  /** Non-terminal withdrawals, surfaced so the user knows they are untouched. */
  pendingWithdrawals: number
  /** The chain tip was unreadable, so no paylink was judged against its claim window. */
  chainTimeUnknown: boolean
} | null> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const storageId = getActiveStorageId()
  const otherSources = await getOtherManifestSources(config).catch((error) => {
    // Under-report; next boot retries.
    console.warn("[migration] another generation's manifest failed to load:", error)
    return []
  })
  const products = await assetProducts(config)
  const detected = await IntraRollupMigrationService.detectHistoricDeployments({
    ...config.oxideProfile,
    network: config.network,
    publicClient,
    reachable: new Set(config.sourceRollupNodes?.keys()),
    otherSources,
    products: products.map((p) => p.tuple),
  })
  const { current, historic: listed } = detected
  const symbolOf = (tuple: OxideEnvTuple) =>
    products.find((p) => p.tuple.portal.toLowerCase() === tuple.portal.toLowerCase())?.symbol
  const destinations = new Map(
    [...detected.destinations].map(([portal, tuple]) => [
      portal,
      { tuple, symbol: symbolOf(tuple) },
    ]),
  )
  const readable = await Promise.all(listed.map((tuple) => isReadableSource(current, tuple)))
  const historic = listed.filter((_, i) => readable[i])
  const awaiting = listed.filter((_, i) => !readable[i])
  if (historic.length === 0 && awaiting.length === 0) {
    console.info("[migration] no historic deployments in manifest")
    return {
      current,
      historic,
      destinations,
      residuals: [],
      pendingWithdrawals: 0,
      chainTimeUnknown: false,
    }
  }

  const { transactions, pendingPaylinks } = pendingPaylinkService(storageId)
  const chainSec = await chainSeconds(wallet)
  const msk = await getAuthService().getSecretKey()
  if (!msk || !storageId) {
    console.info("[migration] wallet locked — probe skipped")
    return null
  }
  // The key and the link rows must be the account the probe started for.
  if (getActiveStorageId() !== storageId) {
    console.info("[migration] account changed — probe skipped")
    return null
  }
  const recipient = account.getAddress()
  const depositMetadata = await (
    await account.makeDepositSpendMetadataResolver()
  )(recipient as never)
  const scanHead = await publicClient.getBlockNumber({ cacheTime: 0 })
  // A retired deployment on another rollup is read through that rollup's node and PXE.
  const chainFor = (tuple: OxideEnvTuple) => sourceChain({ wallet, account }, current, tuple)
  const found = await probeHistoricResiduals({
    wallet,
    account,
    publicClient,
    current,
    historic,
    rows: await transactions.getTransactions(),
    nowSec: chainSec,
    frozenSource: async (tuple, depositDescriptors) => {
      const chain = await chainFor(tuple)
      const allDescriptors = async () => [
        ...(await depositDescriptors()),
        ...(await sourceSavingsDeposits({
          chain,
          tuple,
          sourceTuples: listed,
          publicClient,
          masterSecret: msk,
          scanHead,
        })),
      ]
      const paylinkRows = () => sourceLinkRows({ tuple, current, storageId })
      if (chain.kind === "pxe")
        return frozenSourceSummary({
          client: publicClient,
          ...chain,
          tuple,
          depositDescriptors: allDescriptors,
          escrows: async () =>
            sourceFrozenEscrows({ chain, tuple, masterSecret: msk, rows: await paylinkRows() }),
        })
      const summary = await chain.session.frozenSummary({
        tuple,
        depositDescriptors: allDescriptors,
        paylinkRows,
      })
      return (
        summary && {
          ...summary,
          notes: BigInt(summary.notes),
          links: BigInt(summary.links),
          waitingAmount: BigInt(summary.waitingAmount),
        }
      )
    },
    sipaDiscovery: {
      scanRange: (tuple) => deploymentScanRange(publicClient, tuple, scanHead),
      sources: async (tuple) =>
        sourceSipaSources({
          chain: await chainFor(tuple),
          tuple,
          publicClient,
          masterSecret: msk,
          scanHead,
        }),
      consumed: async (tuple, deposits) => {
        const chain = await chainFor(tuple)
        // Another generation's deployment is read only once frozen, and a frozen scan skips this.
        if (chain.kind !== "pxe") throw new Error("A live source of another generation is not read")
        return readSipaDepositsConsumed(
          chain.wallet.node as never,
          {
            l2Token: AztecAddress.fromStringUnsafe(tuple.l2Token),
            masterNullifierHidingKey: depositMetadata.masterNullifierHidingKey as never,
          },
          deposits.map((deposit) => deposit.messageKey),
        )
      },
    },
  })
  const awaitingFreeze = await Promise.all(
    awaiting.map(async (tuple) => {
      try {
        const chain = await chainFor(tuple)
        if (chain.kind !== "generation") throw new Error("A live source of this generation is read")
        return awaitingFreezeResidual(tuple, BigInt(await chain.session.balance({ tuple })), false)
      } catch (error) {
        console.warn(`[migration] balance probe failed for live portal ${tuple.portal}:`, error)
        return awaitingFreezeResidual(tuple, 0n, true)
      }
    }),
  )
  // A scan that outlived its account writes nothing; the next account's probe reads its own.
  if (getActiveStorageId() !== storageId) {
    console.info("[migration] account changed — probe results dropped")
    return null
  }
  const withdrawals = WithdrawalStorage.get(webStorage)
  await withdrawals.load()
  const pending = found.flatMap((r) => r.paylinkCandidates)
  await pendingPaylinks.recordPending(pending)
  // A legacy row without a token matches every retired deployment: a live one's claim keeps it.
  const claimed = new Set(pending.map((row) => row.txHash))
  await pendingPaylinks.retire(
    found.flatMap((r) =>
      r.frozenLinks.flatMap((row) => (row.txHash && !claimed.has(row.txHash) ? [row.txHash] : [])),
    ),
  )
  return {
    current,
    historic,
    destinations,
    // An incomplete scan stays visible, so an empty result never reads as drained.
    residuals: [...found, ...awaitingFreeze].filter((r) => r.hasResiduals || r.incomplete),
    pendingWithdrawals: countPendingWithdrawals(withdrawals.list()),
    chainTimeUnknown: chainSec === null,
  }
}
