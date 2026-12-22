import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { bestEffort, bestEffortSync, WalletError } from "@obsidion/core/errors"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import {
  type AccountStorage,
  type After,
  type ChainReads,
  type CheckSpent,
  deploymentScanRange,
  deriveRefundableSipaSources,
  deriveStealthKey,
  HISTORIC_ACTIVITY_IMPORTED_KEY,
  latestChainSeconds,
  linkedActivity,
  loadRecords,
  type Page,
  PendingPaylinkMigrationService,
  PendingPaylinkMigrationStore,
  setupSipaDiscovery,
  type SourceChainKeys,
} from "@obsidion/front-core/headless"
import {
  detectHistoricDeployments,
  frozenSourceSummary,
  migrationRouteFor,
  readSipaDepositsConsumed,
  type AlphaAuthService,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { isReadableSource } from "./historicTokenContext"
import {
  markRefundedSourceLinks,
  sourceFrozenEscrows,
  sourceLinkRows,
  type LinkSession,
} from "./sourceFrozenEscrows"
import { sourceSavingsDeposits } from "./sourceSavingsDeposits"
import { importHistoricActivityOnce } from "./historicActivityImport"
import { readSourceHistory } from "./sourceHistoryReplay"
import { sourceSipaSources, type SipaDerivation } from "./sourceSipaSources"

const REFUNDED_AFTER: After = {
  firstBalance: true,
  depositsReplayed: true,
  movesReplayed: true,
  historyAtHead: true,
}
import {
  recordRetiredSourceRead,
  retiredSourceCandidate,
  retiredSourceSettled,
  type L1Tip,
  type UpgradeLockPage,
  type UpgradeLockSession,
} from "./upgradeLock"
import {
  awaitingFreezeResidual,
  countPendingWithdrawals,
  probeHistoricResiduals,
  type HistoricResidualSummary,
} from "./historicResiduals"

export interface ProbeSteps {
  derivation: SipaDerivation
  pendingPaylinks(
    storage: AccountStorage,
    deps: Omit<ConstructorParameters<typeof PendingPaylinkMigrationService>[0], "store">,
  ): Pick<PendingPaylinkMigrationService, "reconcile" | "recordPending" | "retire">
}

const FRONT_CORE_STEPS: ProbeSteps = {
  derivation: { deriveStealthKey, deriveRefundableSipaSources, setupSipaDiscovery },
  pendingPaylinks: (storage, deps) =>
    new PendingPaylinkMigrationService({
      ...deps,
      store: PendingPaylinkMigrationStore.get(storage),
    }),
}

function pendingPaylinkService(own: LinkSession, steps: ProbeSteps, checkSpent?: CheckSpent) {
  const { transfers, paylinks, operations, notifications } = own
  const { platform } = own.page
  const rows = () => linkedActivity(transfers, paylinks, operations)
  return {
    rows,
    pendingPaylinks: steps.pendingPaylinks(platform.storage.account, {
      notifications,
      accountTransactions: rows,
      checkSpent,
      now: own.page.now,
      ownsStorage: () => platform.session.stillCommitted(own),
    }),
  }
}

const chainSeconds = async (wallet: ObsidionWallet) =>
  (await bestEffort("unknown", latestChainSeconds(wallet.node))) ?? null

export async function reconcilePendingPaylinks(
  session: LinkSession,
  wallet: ObsidionWallet,
  checkSpent?: CheckSpent,
  steps: ProbeSteps = FRONT_CORE_STEPS,
): Promise<void> {
  const sec = await chainSeconds(wallet)
  if (sec != null)
    await pendingPaylinkService(session, steps, checkSpent).pendingPaylinks.reconcile(
      sec,
      wallet.networkId,
    )
}

function hasMigrationRoute(
  deployment: Parameters<typeof migrationRouteFor>[0],
  source: OxideEnvTuple,
  destination: OxideEnvTuple,
): boolean {
  if (!deployment) return false
  return bestEffortSync(
    "migration.routeUnusable",
    () => {
      try {
        return !!migrationRouteFor(
          deployment,
          source.portal as Address,
          destination.portal as Address,
          destination.operationExecutor as Address,
        )
      } catch (error) {
        throw new WalletError("migration.routeUnusable", source.portal, { cause: error })
      }
    },
    false,
  )
}

export interface FeatureWait {
  source: OxideEnvTuple
  destination: OxideEnvTuple
}

export async function migrationFeatureListed(
  reads: Pick<Page["chain"], "invalidateDeployment" | "oxideDeployment">,
  waiting: readonly FeatureWait[],
) {
  reads.invalidateDeployment()
  const { deployment } = await reads.oxideDeployment.read()
  return waiting.some(({ source, destination }) =>
    hasMigrationRoute(deployment, source, destination),
  )
}

export interface ResidualDestination {
  tuple: OxideEnvTuple
  awaitingFeature?: boolean
  symbol?: string
}

export type ProbeSession = LinkSession & {
  auth: SourceChainKeys & Pick<AlphaAuthService, "getSecretKey">
  rotationMarks: UpgradeLockSession["rotationMarks"]
  page: Page &
    UpgradeLockPage & {
      config: {
        sourceRollupIssues?: readonly { profileUrl: string; code: string }[]
        sourceRollupNodes?: ReadonlyMap<string, string>
      }
      chain: Pick<ChainReads, "holdings">
    }
}

export async function probeAccountResiduals(
  session: ProbeSession,
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  handle: string | undefined,
  steps: ProbeSteps = FRONT_CORE_STEPS,
): Promise<{
  current: OxideEnvTuple
  historic: OxideEnvTuple[]
  destinations: ReadonlyMap<string, ResidualDestination>
  residuals: HistoricResidualSummary[]
  pendingWithdrawals: number
  chainTimeUnknown: boolean
} | null> {
  const { config, chain: pageChain, platform } = session.page
  const unread = config.sourceRollupIssues ?? []
  if (unread.length)
    throw new WalletError(
      "config.unread",
      `previous-generation profile unread: ${unread
        .map(({ profileUrl, code }) => `${profileUrl} (${code})`)
        .join(", ")}`,
    )
  const publicClient = pageChain.l1MulticallClient()
  const storageId = session.namespace.id
  const [otherSources, holdings] = await Promise.all([
    pageChain.otherManifestSources.read(),
    pageChain.holdings.read(),
  ]).catch((error: unknown) => {
    throw new WalletError("config.unread", "The oxide manifest could not be read", { cause: error })
  })
  const products = holdings.holdings
    .filter((h) => h.rail === "skyEscrow")
    .map((h) => ({ tuple: h.held.tuple, symbol: "sUSDS" }))
  const detected = await detectHistoricDeployments({
    ...config.oxideProfile,
    network: config.network,
    publicClient,
    sourcePortals: new Set(config.sourceRollupNodes?.keys()),
    otherSources,
    products: products.map((p) => p.tuple),
  })
  const { current, historic: listed } = detected
  const symbolOf = (tuple: OxideEnvTuple) =>
    products.find((p) => p.tuple.portal.toLowerCase() === tuple.portal.toLowerCase())?.symbol
  const destinations = new Map<string, ResidualDestination>(
    [...detected.destinations].map(([portal, tuple]) => [
      portal,
      { tuple, symbol: symbolOf(tuple) },
    ]),
  )
  const accountId = account.getAddress().toString()
  const offRollup = (tuple: OxideEnvTuple) => tuple.rollupVersion !== current.rollupVersion
  await loadRecords(session.rotationMarks.view)
  const settled = listed.filter(
    (tuple) => offRollup(tuple) && retiredSourceSettled(session, accountId, tuple.portal),
  )
  const reading = listed.filter((tuple) => !settled.includes(tuple))
  const readable = await Promise.all(reading.map((t) => isReadableSource(session.page, current, t)))
  const historic = reading.filter((_, i) => readable[i])
  const awaiting = reading.filter((_, i) => !readable[i])
  if (historic.length === 0 && awaiting.length === 0) {
    console.info("[migration] no historic deployments to read")
    return {
      current,
      historic,
      destinations,
      residuals: [],
      pendingWithdrawals: 0,
      chainTimeUnknown: false,
    }
  }

  const { rows, pendingPaylinks } = pendingPaylinkService(session, steps)
  const chainSec = await chainSeconds(wallet)
  const msk = await session.auth.getSecretKey()
  if (!msk || !storageId) {
    console.info("[migration] wallet locked — probe skipped")
    return null
  }
  if (!platform.session.stillCommitted(session)) {
    console.info("[migration] account changed — probe skipped")
    return null
  }
  const recipient = account.getAddress()
  const depositMetadata = await (
    await account.makeDepositSpendMetadataResolver()
  )(recipient as never)
  const scanHead = await publicClient.getBlockNumber({ cacheTime: 0 })
  const openSourceChain = platform.sourceChainOpener(session.page, session.auth)
  const chainFor = (tuple: OxideEnvTuple) => openSourceChain({ wallet, account }, current, tuple)
  const found = await probeHistoricResiduals({
    wallet,
    account,
    publicClient,
    current,
    historic,
    rows: await rows(),
    nowSec: chainSec,
    frozenSource: async (tuple, depositDescriptors) => {
      const chain = await chainFor(tuple)
      const unverified = new Set<string>()
      const allDescriptors = async () => [
        ...(await depositDescriptors()),
        ...(await sourceSavingsDeposits({
          page: session.page,
          chain,
          tuple,
          sourceTuples: listed,
          publicClient,
          masterSecret: msk,
          scanHead,
          onUnverified: (move) => unverified.add(move.nonce.toLowerCase()),
        })),
      ]
      const unverifiedMoves = () => (unverified.size ? { unverifiedMoves: unverified.size } : {})
      const paylinkRows = () => sourceLinkRows({ tuple, current, own: session })
      if (chain.kind === "pxe") {
        const summary = await frozenSourceSummary({
          client: publicClient,
          ...chain,
          tuple,
          depositDescriptors: allDescriptors,
          escrows: async () =>
            sourceFrozenEscrows({
              chain,
              contractService: await session.contractService.ready(),
              tuple,
              masterSecret: msk,
              rows: await paylinkRows(),
            }),
        })
        return summary && { ...summary, ...unverifiedMoves() }
      }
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
          ...unverifiedMoves(),
        }
      )
    },
    sipaDiscovery: {
      scanRange: (tuple) => deploymentScanRange(publicClient, tuple, scanHead),
      sources: async (tuple) =>
        sourceSipaSources({
          page: session.page,
          chain: await chainFor(tuple),
          tuple,
          publicClient,
          masterSecret: msk,
          scanHead,
          handle,
          derivation: steps.derivation,
        }),
      consumed: async (tuple, deposits) => {
        const chain = await chainFor(tuple)
        if (chain.kind !== "pxe")
          throw new WalletError("invariant", "A live source of another generation is not read")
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
  const passes = new Map<string, Promise<boolean>>()
  for (const tuple of historic) {
    if (destinations.get(tuple.portal.toLowerCase())?.symbol) continue
    const pass = bestEffort(
      "refund.unchecked",
      chainFor(tuple)
        .then(async (chain) => {
          if (chain.kind !== "generation") return true
          const { session: migration } = chain
          const key = `${HISTORIC_ACTIVITY_IMPORTED_KEY}/${
            migration.rollupAddress
          }/${tuple.l2Token.toLowerCase()}/tags`
          const replay = bestEffort(
            "scan.incomplete",
            importHistoricActivityOnce(session, storageId, {
              key,
              read: () =>
                readSourceHistory({
                  page: session.page,
                  session: migration,
                  tuple,
                  publicClient,
                  masterSecret: msk,
                  scanHead,
                  handle,
                  derivation: steps.derivation,
                  deployments: [...historic, ...settled].filter(
                    (t) => t.rollupVersion === tuple.rollupVersion,
                  ),
                }),
            }).catch((error: unknown) => {
              throw new WalletError("scan.incomplete", tuple.portal, { cause: error })
            }),
          )
          if (!(await session.milestones.after(REFUNDED_AFTER))) return false
          await Promise.allSettled([replay, importHistoricActivityOnce(session, storageId)])
          await markRefundedSourceLinks({ session: migration, tuple, current, own: session })
          if (!platform.session.stillCommitted(session)) return false
          const imported = await Promise.all(
            [key, HISTORIC_ACTIVITY_IMPORTED_KEY].map((k) => platform.storage.account.getItem(k)),
          )
          return imported.every((marker) => marker !== null)
        })
        .catch((error: unknown) => {
          throw new WalletError("refund.unchecked", tuple.portal, { cause: error })
        }),
    ).then((done) => done ?? false)
    passes.set(tuple.portal.toLowerCase(), pass)
  }
  const awaitingFreeze = await Promise.all(
    awaiting.map(
      async (tuple) =>
        (await bestEffort(
          "balance.unread",
          chainFor(tuple)
            .then(async (chain) => {
              if (chain.kind !== "generation")
                throw new WalletError("invariant", "A live source of this generation is read")
              return awaitingFreezeResidual(
                tuple,
                BigInt(await chain.session.balance({ tuple })),
                false,
              )
            })
            .catch((error: unknown) => {
              throw new WalletError("balance.unread", tuple.portal, { cause: error })
            }),
        )) ?? awaitingFreezeResidual(tuple, 0n, true),
    ),
  )
  let pinned: Promise<Parameters<typeof hasMigrationRoute>[0]> | undefined
  const pinnedDeployment = () =>
    (pinned ??= Promise.resolve()
      .then(() => pageChain.oxideDeployment.read())
      .then(({ deployment }) => deployment)
      .catch((error) => {
        throw new WalletError("config.unread", "The oxide manifest could not be read", {
          cause: error,
        })
      }))
  const withFeatures = await Promise.all(
    found.map(async (r) => {
      if (!r.frozen) return r
      const portal = r.tuple.portal.toLowerCase()
      const destination = destinations.get(portal) ?? { tuple: current }
      if (hasMigrationRoute(await pinnedDeployment(), r.tuple, destination.tuple)) return r
      destinations.set(portal, { ...destination, awaitingFeature: true })
      return { ...r, awaitingFeature: true }
    }),
  )
  if (!platform.session.stillCommitted(session)) {
    console.info("[migration] account changed — probe results dropped")
    return null
  }
  const { withdrawals } = session
  await withdrawals.ready
  const pending = found.flatMap((r) => r.paylinkCandidates)
  await pendingPaylinks.recordPending(pending, wallet.networkId)
  const claimed = new Set(pending.map((row) => row.txHash))
  await pendingPaylinks.retire(
    found.flatMap((r) =>
      r.frozenLinks.flatMap((row) => (row.txHash && !claimed.has(row.txHash) ? [row.txHash] : [])),
    ),
  )
  let finalized: Promise<bigint> | undefined
  const finalizedBlock = () =>
    (finalized ??= publicClient.getBlock({ blockTag: "finalized" }).then((block) => block.number))
  const onFinalChain = async (prior: L1Tip | undefined) => {
    if (!prior || (await finalizedBlock()) < prior.number) return false
    return (await publicClient.getBlock({ blockNumber: prior.number })).hash === prior.hash
  }
  for (const r of found) {
    if (!offRollup(r.tuple) || !r.frozen || r.incomplete) continue
    if (r.hasResiduals || r.unverifiedMoves) {
      recordRetiredSourceRead(session, accountId, r.tuple.portal, { empty: false })
      continue
    }
    void bestEffort(
      "migration.settledUnsaved",
      (passes.get(r.tuple.portal.toLowerCase()) ?? Promise.resolve(true))
        .then(async (done) => {
          if (!done || !platform.session.stillCommitted(session)) return
          const tip = await publicClient.getBlock({ blockTag: "latest" })
          recordRetiredSourceRead(session, accountId, r.tuple.portal, {
            empty: true,
            tip: { number: tip.number, hash: tip.hash },
            priorFinal: await onFinalChain(
              retiredSourceCandidate(session.page, accountId, r.tuple.portal),
            ),
          })
        })
        .catch((error: unknown) => {
          throw new WalletError("migration.settledUnsaved", r.tuple.portal, { cause: error })
        }),
    )
  }
  return {
    current,
    historic,
    destinations,
    residuals: [...withFeatures, ...awaitingFreeze].filter(
      (r) => r.hasResiduals || r.incomplete || !!r.unverifiedMoves,
    ),
    pendingWithdrawals: countPendingWithdrawals(await withdrawals.all()),
    chainTimeUnknown: chainSec === null,
  }
}
