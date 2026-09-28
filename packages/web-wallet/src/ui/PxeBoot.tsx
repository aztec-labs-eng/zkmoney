import {
  ChainMismatchError,
  L1IdentityUnavailableError,
  NodeChainMonitor,
  NodeIdentityMismatchError,
  PortalIdentityMismatchError,
  profileRollupSkew,
  useAztecContext,
  verifyNodeIdentity,
  type ChainMismatchField,
  type InitializePXEOptions,
  type NodeIdentityField,
  type NodeIdentityInfo,
} from "@obsidion/front-core"
import {
  RollupReadError,
  readArchiveAt,
  readL1Block,
  readPortalChainIdentity,
  readRollupObservation,
  readRollupStatus,
  type RollupReadCall,
} from "@obsidion/sdk"
import type { ChainIdentity } from "@obsidion/core/types"
import { Spinner } from "@obsidion/web-ds"
import type { ReactNode } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"
import { NoRetryError, makeBackoff, retry } from "@aztec/foundation/retry"
import type { Hex } from "viem"
import { createContext, useCallback, useContext, useEffect, useState } from "react"
import { getConfig, type WebWalletConfig } from "../config/env"
import { l1PublicClient } from "../config/oxideTuple"
import { isDemoMode } from "../dev/demoFlag"
import { showErrorModal, showReportableError } from "../errors/errorModal"
import { fireEvent, lapTimer } from "../lib/analytics"
import { createPxeStore } from "../platform/storage/createPxeStore"
import { reloadPage } from "../platform/storage/walletStorage"

type BootStatus = "booting" | "ready" | "error"

export type BootErrorKind =
  | "mismatch"
  | "profile-skew"
  | "l1-unavailable"
  | "unreachable"
  | "chain-mismatch"
  | "pool-busy"
  | "other"

/** Why the boot stopped, worded for the persistent error screen. */
export interface BootError {
  kind: BootErrorKind
  /** The disagreeing field on a mismatch: a node field, `l1RpcChainId` for a wrong-chain RPC, or a chain field. */
  field?: NodeIdentityField | "l1RpcChainId" | ChainMismatchField
  title: string
  message: string
}

/** The node is this many checkpoints behind L1's pending checkpoint. */
export interface NodeLag {
  checkpoints: number
}

interface PxeBootState {
  bootStatus: BootStatus
  bootError?: BootError
  /** The pinned identity, once the boot verified it. */
  identity?: ChainIdentity
  /** The chain monitor the boot pass built; absent when the identity was not verified against L1. */
  monitor?: NodeChainMonitor
  nodeLag?: NodeLag
  /** The session was refused after boot; the shutdown is under way. */
  refused: boolean
  /** Re-attempt a failed boot (e.g. the node was unreachable). */
  retryBoot: () => void
  /** End a ready session on the error screen, after the shutdown. */
  failBoot: (error: BootError) => void
  markRefused: () => void
  setNodeLag: (lag: NodeLag | undefined) => void
}

const PxeBootContext = createContext<PxeBootState>({
  bootStatus: "booting",
  refused: false,
  retryBoot: () => {},
  failBoot: () => {},
  markRefused: () => {},
  setNodeLag: () => {},
})

export function usePxeBoot() {
  return useContext(PxeBootContext)
}

/**
 * The config profile's rollup version is not the pinned one. Browser storage is partitioned by the
 * profile's version and the PXE store by the pinned identity, so booting would split wallet state.
 */
class ProfileRollupSkewError extends Error {
  constructor(readonly profile: string, readonly pinned: string) {
    super(`config profile says rollupVersion ${profile}, the wallet is pinned to ${pinned}`)
    this.name = "ProfileRollupSkewError"
  }
}

/** Refuses a pinned identity the profile disagrees with, and reports the skew. */
function assertProfileAgrees(config: WebWalletConfig, identity: ChainIdentity): ChainIdentity {
  const skew = profileRollupSkew(config.profileRollupVersion, identity)
  if (!skew) return identity
  fireEvent("profile_rollup_skew", {
    profile_version: Number(skew.profile),
    l1_version: Number(skew.l1),
  })
  throw new ProfileRollupSkewError(skew.profile, skew.l1)
}

/** The node did not answer a boot read; the transport error rides as `cause`. */
class NodeUnreachableError extends Error {
  constructor(cause: unknown, call = "getNodeInfo") {
    super(`node did not answer ${call}`, { cause })
    this.name = "NodeUnreachableError"
  }
}

/** L1 yielded no chain state after the identity read succeeded. */
class L1ChainUnavailableError extends Error {
  readonly call: RollupReadCall | "unknown"

  constructor(cause: unknown) {
    super("L1 chain state read failed", { cause })
    this.name = "L1ChainUnavailableError"
    this.call = cause instanceof RollupReadError ? cause.call : "unknown"
  }
}

/** Another tab holds the wallet lock: it booted, on this node or another. */
class WalletOpenElsewhereError extends Error {
  constructor() {
    super("the wallet is open in another tab")
    this.name = "WalletOpenElsewhereError"
  }
}

const WALLET_LOCK = "wallet-open"
let releaseWalletLock: (() => void) | undefined

/**
 * One wallet per origin. The OPFS pool lock covers one store directory and a custom node has its
 * own, so the exclusion that keeps two tabs off the shared rows is this lock, held until the page
 * goes away or the boot fails. Without Web Locks nothing gates the boot: the store is in memory
 * then, with no pool lock either.
 */
function holdWalletLock(): Promise<boolean> {
  const locks = navigator.locks
  if (typeof locks?.request !== "function") return Promise.resolve(true)
  return new Promise((resolve) => {
    locks
      .request(WALLET_LOCK, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(false)
          return
        }
        resolve(true)
        return new Promise<void>((release) => {
          releaseWalletLock = release
        })
      })
      // A request that settles without the callback (a partial polyfill) counts as no lock support.
      .then(
        () => resolve(true),
        () => resolve(true),
      )
  })
}

function identityFromNode(info: NodeIdentityInfo): ChainIdentity {
  return {
    l1ChainId: info.l1ChainId,
    rollupVersion: String(info.rollupVersion),
    rollupAddress: info.l1ContractAddresses.rollupAddress.toString().toLowerCase(),
    inboxAddress: info.l1ContractAddresses.inboxAddress.toString().toLowerCase(),
  }
}

// The node client has no request timeout, so a node that accepts the connection and never answers
// would hold the boot forever; the L1 reads carry their own.
const NODE_READ_TIMEOUT_MS = 30_000

function withinDeadline<T>(read: Promise<T>, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`${what} did not answer`)),
      NODE_READ_TIMEOUT_MS,
    )
    read.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

/**
 * The identity the wallet boots on. L1 is the source and the node must agree with it. Only the
 * default node may boot on its own answers, and only when L1 yields no identity at all and the
 * node names this network's chain: a wrong-chain RPC or a disagreeing node refuses whichever node
 * it is, and a custom node refuses on anything but agreement.
 */
export async function verifiedIdentity(
  config: WebWalletConfig,
  node: AztecNode,
): Promise<{ identity: ChainIdentity; fromL1: boolean }> {
  const [l1, info] = await Promise.allSettled([
    readPortalChainIdentity(
      l1PublicClient(config),
      config.oxideProfile.portal as Hex,
      config.l1ChainId,
    ),
    withinDeadline(node.getNodeInfo(), "getNodeInfo"),
  ])
  // A wrong-chain RPC is the more specific finding, whatever the node did.
  if (l1.status === "rejected" && l1.reason instanceof PortalIdentityMismatchError) throw l1.reason
  if (info.status === "rejected") throw new NodeUnreachableError(info.reason)
  if (l1.status === "fulfilled") {
    verifyNodeIdentity({ nodeInfo: info.value, expected: l1.value })
    return { identity: assertProfileAgrees(config, l1.value), fromL1: true }
  }
  const failure: unknown = l1.reason
  if (!(failure instanceof L1IdentityUnavailableError) || !config.endpoints.node.isDefault) {
    throw failure
  }
  // The chain id needs no L1 read, so a default node on another chain is refused even now.
  if (info.value.l1ChainId !== config.l1ChainId) {
    throw new NodeIdentityMismatchError({
      field: "l1ChainId",
      expected: config.l1ChainId,
      got: info.value.l1ChainId,
    })
  }
  console.error("L1 identity read failed; the default node boots on its own answers", failure.cause)
  fireEvent("node_identity_unverified", { call: failure.call })
  return { identity: assertProfileAgrees(config, identityFromNode(info.value)), fromL1: false }
}

/**
 * The chain check after the identity check: the node's tips against L1's checkpoints and its
 * archive under L1's root, refusing a node ahead of L1 or off its archive after a confirming
 * reading. The monitor lives on for the periodic pass and the reorg gate. Skipped when the identity
 * came from the node: the rollup address to check against was its word.
 */
async function verifiedChain(
  config: WebWalletConfig,
  node: AztecNode,
  identity: ChainIdentity,
  fromL1: boolean,
): Promise<{ monitor?: NodeChainMonitor; lag?: NodeLag }> {
  if (!fromL1) return {}
  const client = l1PublicClient(config)
  const rollup = identity.rollupAddress as Hex
  const monitor = new NodeChainMonitor({
    node,
    readL1Block: (tag) => readL1Block(client, tag),
    readObservation: (args) => readRollupObservation(client, rollup, args),
    readStatus: (args) => readRollupStatus(client, rollup, args),
    readArchiveAt: (checkpoint, args) => readArchiveAt(client, rollup, checkpoint, args),
    onEvent: (phase, outcome) =>
      fireEvent("node_chain_check", { check_phase: phase, check_outcome: outcome }),
  })
  // The pass always settles: the monitor bounds its node reads and the L1 transport its own, so a
  // stalled L1 still reaches the default node's fallback below instead of blaming the node.
  const result = await monitor.runPass({ phase: "boot" })
  if (result.kind === "disagrees") throw result.reason
  if (result.kind === "unknown") {
    if (result.source === "node") throw new NodeUnreachableError(result.cause, "its chain reads")
    if (!config.endpoints.node.isDefault) throw new L1ChainUnavailableError(result.cause)
    console.error("L1 chain state read failed; the default node's chain is unchecked", result.cause)
    return { monitor }
  }
  return {
    monitor,
    lag: result.kind === "behind" ? { checkpoints: result.pass.behindBy } : undefined,
  }
}

/**
 * The OPFS SAH pool takes an exclusive lock on its directory, so the store +
 * PXE must be created exactly once per page load even under StrictMode's
 * double-mounted effects — the in-flight promise is shared; a FAILED boot
 * clears it so nothing later inherits the failure.
 */
interface BootResult {
  identity: ChainIdentity
  monitor?: NodeChainMonitor
  lag?: NodeLag
}

let bootPromise: Promise<BootResult> | undefined

/**
 * WebKit releases the previous page's OPFS sync access handles lazily, so right after a reload
 * Safari can fail to open the store even though the Web Lock is free — a second attempt moments
 * later succeeds. Seconds between attempts; a busy pool lock (another tab) is never retried.
 */
const BOOT_BACKOFF_S = [1, 1, 2]

function bootOnce(
  initializePXE: (opts: InitializePXEOptions) => Promise<unknown>,
  node: AztecNode,
) {
  bootPromise ??= (async () => {
    const elapsed = lapTimer()
    let attempts = 0
    let store: Awaited<ReturnType<typeof createPxeStore>> | undefined
    try {
      const config = getConfig()
      // Every read settles before the OPFS pool lock is taken, so a refused or unreachable node
      // surfaces as a boot error with a retry and never opens a store. The wallet database is named
      // after the profile's rollup: a node on another rollup fails the profile check here.
      const { identity, fromL1 } = await verifiedIdentity(config, node)
      const { monitor, lag } = await verifiedChain(config, node, identity, fromL1)
      if (!(await holdWalletLock())) throw new WalletOpenElsewhereError()
      store = await retry(
        () => {
          attempts++
          return createPxeStore(identity.rollupAddress, config.nodeEndpointDigest).catch(
            (e: unknown) => {
              throw isPoolBusy(e) ? new NoRetryError(e.message, { cause: e }) : e
            },
          )
        },
        "pxe store open",
        makeBackoff(BOOT_BACKOFF_S),
      )
      await initializePXE({
        node,
        proverEnabled: config.proverEnabled,
        store,
        chainIdentity: identity,
      })
      fireEvent("pxe_boot_completed", { duration_ms: elapsed(), attempts })
      return { identity, monitor, lag }
    } catch (e) {
      // Release the OPFS pool lock, or every retry after a post-open failure
      // collides with our own leaked store.
      await store?.close().catch(() => {})
      releaseWalletLock?.()
      releaseWalletLock = undefined
      bootPromise = undefined
      fireEvent("pxe_boot_failed", {
        duration_ms: elapsed(),
        code: describeBootError(e).kind,
        attempts,
      })
      throw e
    }
  })()
  return bootPromise
}

/**
 * The OPFS pool lock is origin-wide, so this fires when zk.money is already
 * open in another tab. Name check instead of instanceof — the bundle may
 * carry more than one @aztec/kv-store instance.
 */
function isPoolBusy(e: unknown): e is Error {
  return e instanceof Error && (e.name === "SqlitePoolBusyError" || isPoolBusy(e.cause))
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

/** Titles name the endpoint at fault — the node, or the L1 RPC — so the user knows which to change. */
export function describeBootError(e: unknown): BootError {
  if (e instanceof NodeIdentityMismatchError) {
    // The chain id is the network's constant, which L1 need not have answered.
    const expected =
      e.field === "l1ChainId" ? `this network is chain ${e.expected}` : `L1 says ${e.expected}`
    return {
      kind: "mismatch",
      field: e.field,
      title: `The node at ${getConfig().nodeUrl} is not on this rollup`,
      message: `It reports ${e.field} ${e.got}; ${expected}. The wallet does not use a node that disagrees with L1.`,
    }
  }
  if (e instanceof ProfileRollupSkewError) {
    // Only a custom node or RPC can make the pinned version the user's doing; the enclave cannot.
    const { node, l1Rpc } = getConfig().endpoints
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
      title: `The Ethereum RPC at ${shownL1Rpc(getConfig())} is on the wrong chain`,
      message: `It answered chain id ${e.got}; this network is chain ${e.expected}.`,
    }
  }
  if (e instanceof L1IdentityUnavailableError) {
    const config = getConfig()
    return {
      kind: "l1-unavailable",
      title: `The Ethereum RPC at ${shownL1Rpc(config)} gave no rollup identity`,
      message: `Its ${e.call} read failed, so the node at ${config.nodeUrl} could not be checked against L1. A custom node only boots once L1 confirms it.`,
    }
  }
  if (e instanceof L1ChainUnavailableError) {
    const config = getConfig()
    return {
      kind: "l1-unavailable",
      title: `The Ethereum RPC at ${shownL1Rpc(config)} gave no chain state`,
      message: `Its ${e.call} read failed, so the node at ${config.nodeUrl} could not be checked against L1's chain. A custom node only boots once L1 confirms it.`,
    }
  }
  if (e instanceof ChainMismatchError) {
    const detail =
      e.field === "checkpointed"
        ? `It reports checkpoint ${e.got}; L1's pending checkpoint is ${e.expected}.`
        : e.field === "proven"
        ? `It reports proven checkpoint ${e.got}; L1's proven checkpoint is ${e.expected}.`
        : "Its blocks do not match the archive L1 recorded."
    return {
      kind: "chain-mismatch",
      field: e.field,
      title: `The node at ${getConfig().nodeUrl} is not on the chain L1 has`,
      message: `${detail} The wallet does not use a node that disagrees with L1.`,
    }
  }
  if (e instanceof NodeUnreachableError) {
    return {
      kind: "unreachable",
      title: `The node at ${getConfig().nodeUrl} did not answer`,
      message: "Check the URL and your connection, then retry.",
    }
  }
  if (isPoolBusy(e) || e instanceof WalletOpenElsewhereError) {
    return {
      kind: "pool-busy",
      title: "zk.money is already open",
      message:
        "You can only have zk.money running in one tab at a time — sorry for the inconvenience! Close the other tab, then retry.",
    }
  }
  return {
    kind: "other",
    title: "PXE failed to start",
    message: e instanceof Error ? e.message : String(e),
  }
}

/**
 * Kicks off PXE init. MUST sit inside ObsidionCoreProvider but OUTSIDE
 * ObsidionAppProvider: the app provider renders null until the contract
 * service exists, which needs the wallet `initializePXE` creates — mounting
 * the initializer underneath it deadlocks into a black screen.
 */
export function PxeBootProvider({ node, children }: { node: AztecNode; children: ReactNode }) {
  const { currentNetwork, initializePXE } = useAztecContext()
  type Inner = Omit<PxeBootState, "retryBoot" | "failBoot" | "markRefused" | "setNodeLag">
  const [state, setState] = useState<Inner>({ bootStatus: "booting", refused: false })

  useEffect(() => {
    // Demo mode has no node to boot against — its fixtures are already in storage.
    if (isDemoMode()) {
      setState({ bootStatus: "ready", refused: false })
      return
    }
    // initializePXE silently no-ops until AztecProvider has loaded the network
    // from storage — wait for it or the boot "succeeds" with no wallet.
    if (!currentNetwork) return
    let cancelled = false
    setState({ bootStatus: "booting", refused: false })
    bootOnce(initializePXE, node)
      .then(
        ({ identity, monitor, lag }) =>
          !cancelled &&
          setState({ bootStatus: "ready", identity, monitor, nodeLag: lag, refused: false }),
      )
      .catch((e: unknown) => {
        if (cancelled) return
        const bootError = describeBootError(e)
        // The inline copy names no cause; devtools keeps the transport error.
        if (e instanceof NodeUnreachableError) console.error(e.message, e.cause)
        // The identity refusals render in place with their exits; only these two need a modal.
        if (bootError.kind === "pool-busy") {
          showErrorModal({
            title: bootError.title,
            message: bootError.message,
            context: "pxe:boot",
          })
        } else if (bootError.kind === "other") {
          showReportableError(e, "pxe:boot", { title: "PXE failed to start" })
        }
        setState({ bootStatus: "error", bootError, refused: false })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once the network is known
  }, [currentNetwork])

  // A reload, not a re-run: the node client memoizes `getNodeInfo` for minutes, so a corrected
  // node would still be judged on its old answer.
  const retryBoot = useCallback(() => void reloadPage(), [])
  const failBoot = useCallback(
    (bootError: BootError) =>
      setState((s) => (s.bootStatus === "error" ? s : { ...s, bootStatus: "error", bootError })),
    [],
  )
  const markRefused = useCallback(
    () => setState((s) => (s.refused ? s : { ...s, refused: true })),
    [],
  )
  const setNodeLag = useCallback(
    (nodeLag: NodeLag | undefined) =>
      setState((s) => (s.nodeLag?.checkpoints === nodeLag?.checkpoints ? s : { ...s, nodeLag })),
    [],
  )

  return (
    <PxeBootContext.Provider value={{ ...state, retryBoot, failBoot, markRefused, setNodeLag }}>
      {children}
    </PxeBootContext.Provider>
  )
}

/**
 * The wait before any screen exists. Several gates can show it in turn on one cold load, so it
 * owns its surface and fills the viewport itself: identical in each, on the same background the
 * document already paints, which is what makes the hand-offs read as one spinner rather than
 * several on moving ground. `inShell` is the same wait inside a mounted shell, whose canvas is
 * already on screen: it fills the content column and paints no surface of its own.
 */
export function BootSplash({ inShell = false }: { inShell?: boolean }) {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
        ...(inShell ? {} : { minHeight: "100dvh", background: "var(--surface-dark)" }),
      }}
    >
      <Spinner size={28} />
      <span style={{ color: "var(--text-secondary)" }}>Loading zk.money…</span>
    </div>
  )
}
