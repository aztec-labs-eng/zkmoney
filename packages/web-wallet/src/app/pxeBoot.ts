import {
  L1IdentityUnavailableError,
  PortalIdentityMismatchError,
  WalletError,
  type IdentityView,
  type NodeIdentityField,
  type PlatformErrors,
} from "@obsidion/front-core"
import { toFailure } from "@obsidion/core/errors"
import { errorCatalog } from "@obsidion/wallet-features/errorCatalog"
import { L1RpcSimulationUnsupportedError } from "@obsidion/core/oxide"
import { SqliteCorruptionError } from "@aztec-labs/kv-store/sqlite-opfs"
import type { WebWalletConfig } from "../config/env"
import { errorMessage } from "../errors/catalog"
import type { Analytics } from "../lib/analytics"
import { reloadPage } from "../platform/storage/pageExit"

export type BootErrorKind =
  | "mismatch"
  | "profile-skew"
  | "l1-unavailable"
  | "l1-rpc-no-simulate"
  | "unreachable"
  | "corrupt"
  | "other"

export interface BootError {
  kind: BootErrorKind
  field?: NodeIdentityField | "l1RpcChainId"
  title: string
  message: string
}

function shownL1Rpc(config: WebWalletConfig): string {
  if (!config.endpoints.l1Rpc.isDefault) return config.l1RpcUrl
  try {
    return new URL(config.l1RpcUrl).host
  } catch {
    return config.l1RpcUrl
  }
}

const isCorrupt = (e: unknown): boolean =>
  e instanceof SqliteCorruptionError || (e instanceof AggregateError && e.errors.some(isCorrupt))

export function describeBootError(e: unknown, config: WebWalletConfig): BootError {
  if (e instanceof WalletError && e.code === "node.identityMismatch") {
    const { field, expected, got } = e.data ?? {}
    const said = field === "l1ChainId" ? `this network is chain ${expected}` : `L1 says ${expected}`
    return {
      kind: "mismatch",
      field: field as NodeIdentityField,
      title: `The node at ${config.nodeUrl} is not on this rollup`,
      message: `It reports ${field} ${got}; ${said}. The wallet does not use a node that disagrees with L1.`,
    }
  }
  if (e instanceof WalletError && e.code === "config.rollupSkew") {
    const { profile, pinned } = e.data ?? {}
    const { node, l1Rpc } = config.endpoints
    const custom = !node.isDefault || !l1Rpc.isDefault
    return {
      kind: "profile-skew",
      field: "rollupVersion",
      title: "This wallet's configuration disagrees with L1",
      message:
        `The config profile names rollup version ${profile}; the rollup is on ${pinned}. ` +
        "The wallet stops rather than file your data under the wrong rollup. " +
        (custom
          ? "Your custom node or Ethereum RPC may be pointing at another rollup: go back to the defaults."
          : "The operator needs to publish a corrected profile."),
    }
  }
  if (e instanceof PortalIdentityMismatchError) {
    return {
      kind: "mismatch",
      field: e.field,
      title: `The Ethereum RPC at ${shownL1Rpc(config)} is on the wrong chain`,
      message: `It answered chain id ${e.got}; this network is chain ${e.expected}.`,
    }
  }
  if (e instanceof L1RpcSimulationUnsupportedError) {
    return {
      kind: "l1-rpc-no-simulate",
      title: `The Ethereum RPC at ${shownL1Rpc(config)} can't price withdrawals`,
      message:
        "It does not support eth_simulateV1, which the wallet needs to price a withdrawal to USDC, USDT or ETH. " +
        "Use an RPC that supports it, or go back to the default.",
    }
  }
  if (e instanceof L1IdentityUnavailableError) {
    return {
      kind: "l1-unavailable",
      title: `The Ethereum RPC at ${shownL1Rpc(config)} gave no rollup identity`,
      message: `Its ${e.call} read failed, so the node at ${config.nodeUrl} could not be checked against L1. A custom node only boots once L1 confirms it.`,
    }
  }
  if (e instanceof WalletError && e.code === "node.unreachable") {
    return {
      kind: "unreachable",
      title: "zk.money cannot reach the network",
      message: "Check your internet connection, then retry.",
    }
  }
  if (isCorrupt(e)) {
    return {
      kind: "corrupt",
      title: "zk.money's data on this browser is damaged",
      message:
        "The wallet cannot read its database here, and retrying does not repair it. To use zk.money on this browser again, clear its wallet data.",
    }
  }
  if (toFailure(e).code === "browser.outOfMemory") {
    const { title, words } = errorCatalog["browser.outOfMemory"]
    return { kind: "other", title, message: words }
  }
  return {
    kind: "other",
    title: "zk.money failed to start",
    message: errorMessage(e),
  }
}

export function reportBootFailure(
  analytics: Analytics,
  e: unknown,
  config: WebWalletConfig,
  { bootStartedAt, attempts }: { bootStartedAt?: number; attempts: number },
  now: () => number,
  report: PlatformErrors["report"],
): void {
  const { kind, title } = describeBootError(e, config)
  analytics.fireEvent("pxe_boot_failed", {
    duration_ms: bootStartedAt === undefined ? undefined : Math.round(now() - bootStartedAt),
    code: kind,
    attempts,
  })
  if (e instanceof WalletError && e.code === "node.unreachable") console.error(e)
  if (kind === "other")
    report(e, "pxe:boot", {
      title,
      retry: { label: "Reload page", run: () => void reloadPage() },
    })
}

export const isPayPath = (pathname: string): boolean =>
  /^\/(?:pay\/[^/]+|request|r)\/?$/.test(pathname)

export function bootWaitsForStart(identity: IdentityView, pathname = location.pathname): boolean {
  return isPayPath(pathname) && !identity.value && !identity.failed
}
