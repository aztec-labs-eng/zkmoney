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

export type PxeBootTarget =
  | { kind: "demo" }
  | {
      kind: "pxe"
      store: AztecSQLiteOPFSStore
      identity: ChainIdentity
      bootStartedAt: number
      attempts: number
    }

export type PxeTarget = Extract<PxeBootTarget, { kind: "pxe" }>
export type CreateWallet = (
  node: AztecNode,
  target: PxeTarget,
  bb: ReturnType<typeof barretenbergWasm>,
  contractService: ContractServiceFactory,
) => Promise<ObsidionWallet>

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

const reloading = () => new Promise<never>(() => {})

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
