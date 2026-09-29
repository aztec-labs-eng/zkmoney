/**
 * Only the active tab mounts the wallet: the one holding the active-tab lock and its databases
 * (`activeTabLifecycle.ts`). Any other tab says so and can take over.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"
import { NoRetryError, makeBackoff, retry } from "@aztec/foundation/retry"
import type { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { LocalConfigStore } from "@obsidion/front-core"
import { UNSUPPORTED_BROWSER_MESSAGE } from "@obsidion/passkey-web"
import { createNode } from "@obsidion/sdk"
import { PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { App, type ActiveTabBoot } from "./App"
import { getConfig, type WebBootConfig } from "./config/env"
import { isDemoMode } from "./dev/demoFlag"
import { ErrorModalHost } from "./errors/ErrorModalHost"
import { stashInboundNameGrant } from "./features/onboarding/oxideOnboarding"
import { bindAnalyticsConsent } from "./lib/analytics"
import { discardIncompatiblePasskeyState } from "./platform/auth/discardIncompatiblePasskeyState"
import { activateTab, revokeTab, sendOnlyWhileActive } from "./platform/storage/activeTab"
import { ActiveTabLifecycle, type ActiveTabDeps } from "./platform/storage/activeTabLifecycle"
import { createPxeStore, opfsAvailable } from "./platform/storage/createPxeStore"
import { activeRollup } from "./platform/storage/rollupStorage"
import {
  closeWalletStore,
  isWalletOpenElsewhere,
  openActiveRollupWalletStore,
  reloadPage,
} from "./platform/storage/walletStorage"
import { webStorage } from "./platform/storage/WebStorageAdapter"
import { WebLocksUnavailableError } from "./platform/storage/webLock"
import { BootSplash, reportBootFailure, type PxeBootTarget } from "./ui/PxeBoot"

interface OpenedWallet {
  node: AztecNode
  pxeBoot: Extract<PxeBootTarget, { kind: "pxe" }>
  close(): Promise<void>
}

/** The node serves another rollup than the one the profile, and so the wallet database, names. */
class RollupMismatchError extends Error {
  constructor(nodeRollup: string, profileRollup: string) {
    super(
      `The node is on rollup ${nodeRollup}, but this wallet is configured for rollup ${profileRollup}. ` +
        "Check the node address in your settings.",
    )
    this.name = "RollupMismatchError"
  }
}

/** Another tab holds a database. */
const isBusy = (e: unknown): boolean =>
  e instanceof Error && (isWalletOpenElsewhere(e) || isBusy(e.cause))

/**
 * WebKit releases the previous page's OPFS sync access handles lazily, so right after a reload
 * Safari can fail to open the PXE store even though its pool lock is free — a second attempt
 * moments later succeeds. Seconds between attempts; a busy pool lock is left to the lifecycle.
 */
const PXE_OPEN_BACKOFF_S = [1, 1, 2]

/** `performance.now()` when this page first tried to open its databases. */
let bootStartedAt: number | undefined
let pxeOpenAttempts = 0

/**
 * The app binds the live consent once it mounts. Until then a boot failure reports under the
 * stored consent, which the wallet database holds.
 */
async function bindStoredConsent(): Promise<void> {
  const settings = new LocalConfigStore(webStorage)
  await settings.init()
  const consent = settings.get("analyticsConsent")
  settings.dispose()
  bindAnalyticsConsent(() => consent)
}

/**
 * The PXE store sits under the node's rollup address and the wallet database under the profile's
 * rollup, so both must be the same rollup, or one rollup's notes pair with another's wallet state.
 */
async function openPxeStore(
  nodeInfo: ReturnType<AztecNode["getNodeInfo"]>,
): Promise<AztecSQLiteOPFSStore> {
  const info = await nodeInfo
  const nodeRollup = String(info.rollupVersion)
  if (nodeRollup !== activeRollup()) throw new RollupMismatchError(nodeRollup, activeRollup())
  const rollupAddress = info.l1ContractAddresses.rollupAddress.toString()
  pxeOpenAttempts = 0
  return retry(
    () => {
      pxeOpenAttempts++
      return createPxeStore(rollupAddress).catch((e: unknown) => {
        throw isBusy(e) ? new NoRetryError(String(e), { cause: e }) : e
      })
    },
    "pxe store open",
    makeBackoff(PXE_OPEN_BACKOFF_S),
  )
}

function walletDeps(): ActiveTabDeps<OpenedWallet> {
  const config = getConfig()
  const node = sendOnlyWhileActive(createNode(config.nodeUrl, config.nodeApiKey))
  let nodeInfo: ReturnType<AztecNode["getNodeInfo"]> | undefined
  return {
    locks: (navigator as Navigator & { locks?: LockManager }).locks,
    // The wallet database first: the PXE store is only worth opening for a wallet this tab holds.
    open: async () => {
      const startedAt = (bootStartedAt ??= performance.now())
      // Fetched while the wallet database opens; awaited, and any rejection surfaced, below.
      nodeInfo ??= node.getNodeInfo()
      nodeInfo.catch(() => {})
      await openActiveRollupWalletStore(config.network, { persistent: await opfsAvailable() })
      try {
        await bindStoredConsent()
        const store = await openPxeStore(nodeInfo)
        return {
          node,
          pxeBoot: { kind: "pxe", store, bootStartedAt: startedAt, attempts: pxeOpenAttempts },
          close: async () => {
            try {
              await store.close()
            } finally {
              await closeWalletStore()
            }
          },
        }
      } catch (e) {
        await closeWalletStore()
        throw e
      }
    },
    isBusy,
    prepare: () => discardIncompatiblePasskeyState(config.rpId),
    activate: activateTab,
    revoke: revokeTab,
    reload: () => void reloadPage(),
  }
}

let lifecycle: ActiveTabLifecycle<OpenedWallet> | undefined

/** One per page, so StrictMode's replayed effects share it. */
function walletLifecycle(): ActiveTabLifecycle<OpenedWallet> {
  lifecycle ??= new ActiveTabLifecycle(walletDeps())
  return lifecycle
}

export function ActiveTabGate({ boot }: { boot: WebBootConfig }) {
  // Retain an inbound name grant and take the bearer token out of the URL, even in a tab that
  // waits on the other-tab screen.
  useState(stashInboundNameGrant)
  return isDemoMode() ? <DemoWallet boot={boot} /> : <ActiveTabWallet boot={boot} />
}

/**
 * Demo mode boots no PXE and takes no lock: its wallet database is in memory and belongs to this
 * page alone. The tab counts as active from page load.
 */
function DemoWallet({ boot }: { boot: WebBootConfig }) {
  const [activeTab] = useState<ActiveTabBoot>(() => {
    const config = getConfig()
    return {
      node: createNode(config.nodeUrl, config.nodeApiKey),
      pxeBoot: { kind: "demo" },
      activeSince: performance.timeOrigin,
    }
  })
  return <App boot={boot} activeTab={activeTab} />
}

function ActiveTabWallet({ boot }: { boot: WebBootConfig }) {
  const tab = walletLifecycle()
  const state = useSyncExternalStore(tab.subscribe, tab.getState)
  useEffect(() => tab.start(), [tab])

  switch (state.kind) {
    case "starting":
      return <BootSplash />
    case "inactive":
      return (
        <TabNotice title="zk.money is open in another tab">
          <p style={{ margin: 0 }}>
            Only one tab can run zk.money at a time. Switching here will interrupt activity in the
            other tab. Transactions already submitted may still complete.
          </p>
          <PrimaryGradientButton
            title="Use this tab"
            isLoading={state.claiming}
            onClick={tab.takeOver}
          />
        </TabNotice>
      )
    case "opening":
      if (!state.takeover && !state.stalled) return <BootSplash />
      return (
        <TabNotice title={state.takeover ? "Switching to this tab…" : "Loading zk.money…"}>
          <Spinner size={28} />
          {state.stalled && (
            <p style={{ margin: 0 }}>
              The other tab hasn't released the wallet yet. Close it to continue.
            </p>
          )}
        </TabNotice>
      )
    case "ready":
      return (
        <App
          boot={boot}
          activeTab={{
            node: state.opened.node,
            pxeBoot: state.opened.pxeBoot,
            activeSince: state.activeSince,
          }}
        />
      )
    case "displaced":
      // Only while this page closes its databases, before it reloads.
      return (
        <TabNotice title="zk.money is open in another tab">
          <Spinner size={28} />
        </TabNotice>
      )
    case "failed":
      return state.error instanceof WebLocksUnavailableError ? (
        <UnsupportedBrowser />
      ) : (
        <BootFailure error={state.error} />
      )
    default: {
      const unhandled: never = state
      throw new Error(`ActiveTabWallet: unhandled state ${(unhandled as { kind: string }).kind}`)
    }
  }
}

export function UnsupportedBrowser() {
  return (
    <div role="alert" style={{ padding: 24 }}>
      <h1>Browser not supported</h1>
      <p>{UNSUPPORTED_BROWSER_MESSAGE}</p>
    </div>
  )
}

function TabNotice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px 16px",
        boxSizing: "border-box",
        background: "var(--surface-dark)",
      }}
    >
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          alignItems: "center",
          gap: 16,
          maxWidth: 400,
          textAlign: "center",
          color: "var(--text-secondary)",
        }}
      >
        <h1 style={{ margin: 0, fontSize: 22, color: "var(--text-primary)" }}>{title}</h1>
        {children}
      </div>
    </div>
  )
}

function BootFailure({ error }: { error: unknown }) {
  const shown = useRef(false)
  useEffect(() => {
    if (shown.current) return
    shown.current = true
    reportBootFailure(error, { bootStartedAt, attempts: pxeOpenAttempts })
  }, [error])
  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 16,
        padding: "24px 16px",
        maxWidth: 430,
        margin: "0 auto",
      }}
    >
      {/* A failed boot ends this page's run as the active tab for good, so a retry is a new page. */}
      <PrimaryGradientButton title="Retry" onClick={() => void reloadPage()} />
      <ErrorModalHost />
    </div>
  )
}
