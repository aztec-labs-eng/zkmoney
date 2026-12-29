/**
 * The browser's PXE boot, over the store the active tab opened: the page's wallet runs it once the
 * page wants the wallet. A failed module download reloads the page, twice at most.
 */
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { createLogger } from "@aztec-labs/foundation/log"
import type { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import type { Pace } from "@obsidion/core/cadence"
import { l1ChainIdForNetwork } from "@obsidion/core/constants"
import { bestEffort, WalletError } from "@obsidion/core/errors"
import type { ChainIdentity } from "@obsidion/core/types"
import type { OpenWallet, ReadonlyStore } from "@obsidion/front-core"
import {
  ObsidionWallet,
  type ContractServiceFactory,
  type OxideTokenImmutablesSource,
  type SendTurns,
} from "@obsidion/sdk"
import type { WebWalletConfig } from "../config/env"
import type { Analytics } from "../lib/analytics"
import { provingDevice } from "../lib/provingDevice"
import { barretenbergWasm } from "./barretenberg"
import { clearDownloadReloads, isModuleDownloadFailure, takeDownloadReload } from "./moduleDownload"
import { isActiveTab, type TabState } from "./storage/activeTab"
import { reloadPage } from "./storage/pageExit"

/** The store the active tab opened for the PXE, or none in demo mode, which boots no PXE. */
export type PxeBootTarget =
  | { kind: "demo" }
  | {
      kind: "pxe"
      store: AztecSQLiteOPFSStore
      /** Checked against L1 before the store opened; the wallet is pinned to it. */
      identity: ChainIdentity
      /** The Page's `now` when the boot began, for the boot's duration. */
      bootStartedAt: number
      /** Opens of the store it took. */
      attempts: number
    }

export type PxeTarget = Extract<PxeBootTarget, { kind: "pxe" }>
/** `bb` is the page's bb.js options, which the PXE's prover starts on. */
export type CreateWallet = (
  node: AztecNode,
  target: PxeTarget,
  bb: ReturnType<typeof barretenbergWasm>,
  contractService: ContractServiceFactory,
) => Promise<ObsidionWallet>

/** The node did not answer a request; the transport error rides as `cause`. */
export const nodeUnreachable = (cause: unknown) =>
  new WalletError("node.unreachable", "node did not answer", { cause })

function isNodeFetchFailure(e: unknown): boolean {
  const rpcError = e instanceof Error ? e.cause : undefined
  return (
    typeof rpcError === "object" &&
    rpcError !== null &&
    "data" in rpcError &&
    rpcError.data instanceof Error
  )
}

/**
 * The wallet pinned to the identity the active tab checked against L1, its waits on `pace`, its
 * sends on the page's `prover` and its tokens' immutables read from `tokenImmutables`.
 */
export const createWallet =
  (
    config: WebWalletConfig,
    pace: Pace,
    prover: SendTurns,
    tokenImmutables: OxideTokenImmutablesSource,
  ): CreateWallet =>
  (node, { store, identity }, bb, contractService) => {
    const pxeConfig = {
      proverEnabled: config.proverEnabled,
      proveTxPerfLogs: true,
      l1ChainId: l1ChainIdForNetwork(config.network),
      concurrentContractSyncEnabled: true,
    }
    return ObsidionWallet.create(
      node,
      pxeConfig,
      {
        loggers: {
          pxe: createLogger("pxe"),
          store: createLogger("pxe:store"),
          prover: createLogger("pxe:prover"),
        },
        // The boot's bb.js, so the first proof downloads it no second time.
        proverOrOptions: bb,
        store,
      },
      {
        chainInfo: { l1ChainId: identity.l1ChainId, rollupVersion: Number(identity.rollupVersion) },
        networkId: identity.rollupAddress,
        pace,
        prover,
        contractService,
        tokenImmutables,
      },
    )
  }

/** Never settles: the page is reloading, so the boot stays pending. */
const reloading = () => new Promise<never>(() => {})

/**
 * Boots the PXE. A tab another tab took over while it booted keeps it pending: it is reloading, and
 * closed the store under the PXE, so a failure is expected. A failed module download reloads the
 * page, twice at most.
 */
async function boot(
  node: AztecNode,
  target: PxeTarget,
  create: CreateWallet,
  contractService: ContractServiceFactory,
  tab: ReadonlyStore<TabState>,
  analytics: Analytics,
  now: () => number,
) {
  try {
    const wallet = await create(node, target, barretenbergWasm(), contractService)
    analytics.fireEvent("pxe_boot_completed", {
      duration_ms: Math.round(now() - target.bootStartedAt),
      attempts: target.attempts,
      ...provingDevice(),
    })
    clearDownloadReloads()
    if (!isActiveTab(tab)) return reloading()
    // Starts the first anchor while the boot builds the rest. A failure leaves it to the first read.
    void bestEffort("unknown", wallet.advance())
    return wallet
  } catch (e) {
    if (!isActiveTab(tab)) return reloading()
    const error = isNodeFetchFailure(e) ? nodeUnreachable(e) : e
    if (isModuleDownloadFailure(error) && takeDownloadReload()) {
      void reloadPage()
      return reloading()
    }
    throw error
  }
}

/**
 * The page wallet's boot over the active tab's `target`, the wallet built by `create`; `tab` says
 * whether this page still runs the wallet, `analytics` hears that it booted, and the page's `now`
 * times it.
 */
export const pxeBoot =
  (
    node: AztecNode,
    target: PxeTarget,
    create: CreateWallet,
    tab: ReadonlyStore<TabState>,
    analytics: Analytics,
    now: () => number,
  ): OpenWallet =>
  (contractService) =>
    boot(node, target, create, contractService, tab, analytics, now)
