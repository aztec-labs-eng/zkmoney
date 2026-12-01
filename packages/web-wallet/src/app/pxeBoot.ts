/**
 * The page wallet's boot failures, worded for the persistent error screen and reported once, and the
 * routes whose boot waits for a screen that needs it.
 */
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
import { NodeUnreachableError } from "../platform/wallet"
import { ProfileRollupSkewError } from "../session/chainIdentity"

export type BootErrorKind =
  | "mismatch"
  | "profile-skew"
  | "l1-unavailable"
  | "l1-rpc-no-simulate"
  | "unreachable"
  | "corrupt"
  | "other"

/** Why the boot stopped, worded for the persistent error screen. */
export interface BootError {
  kind: BootErrorKind
  /** The disagreeing field on a mismatch: a node field, or `l1RpcChainId` for a wrong-chain RPC. */
  field?: NodeIdentityField | "l1RpcChainId"
  title: string
  message: string
}

/** The default L1 RPC carries its provider key in the path; a URL the user typed is theirs to see. */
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

/** A title names the endpoint at fault, when the boot knows it, so the user knows which to change. */
export function describeBootError(e: unknown, config: WebWalletConfig): BootError {
  if (e instanceof WalletError && e.code === "node.identityMismatch") {
    const { field, expected, got } = e.data ?? {}
    // The chain id is the network's constant, which L1 need not have answered.
    const said = field === "l1ChainId" ? `this network is chain ${expected}` : `L1 says ${expected}`
    return {
      kind: "mismatch",
      field: field as NodeIdentityField,
      title: `The node at ${config.nodeUrl} is not on this rollup`,
      message: `It reports ${field} ${got}; ${said}. The wallet does not use a node that disagrees with L1.`,
    }
  }
  if (e instanceof ProfileRollupSkewError) {
    // Only a custom node or RPC can make the pinned version the user's doing; the enclave cannot.
    const { node, l1Rpc } = config.endpoints
    const custom = !node.isDefault || !l1Rpc.isDefault
    return {
      kind: "profile-skew",
      field: "rollupVersion",
      title: "This wallet's configuration disagrees with L1",
      message:
        `The config profile names rollup version ${e.profile}; the rollup is on ${e.pinned}. ` +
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
  if (e instanceof NodeUnreachableError) {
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

/**
 * Reports a failed boot to analytics, and to the user through `report` when no screen explains it.
 * `bootStartedAt`, the Page's `now` when the boot began, is unset when the boot failed before it
 * began; `attempts` counts the opens of the PXE store it took.
 */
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
  // The inline copy names no cause; devtools keeps the transport error.
  if (e instanceof NodeUnreachableError) console.error(e)
  // The identity refusals render in place with their exits.
  if (kind === "other")
    report(e, "pxe:boot", {
      title,
      retry: { label: "Reload page", run: () => void reloadPage() },
    })
}

/** The pay page, the older request-link entry, and the short request link's apex path. */
export const isPayPath = (pathname: string): boolean =>
  /^\/(?:pay\/[^/]+|request|r)\/?$/.test(pathname)

/**
 * A signed-out visitor on a pay page shows nothing the PXE serves, so the boot waits until a screen
 * needs it. An identity that cannot be read is not a visitor's.
 */
export function bootWaitsForStart(identity: IdentityView, pathname = location.pathname): boolean {
  return isPayPath(pathname) && !identity.value && !identity.failed
}
