import { reloadPage } from "../platform/storage/pageExit"
import { useState, type ReactNode } from "react"
import type { AztecNode } from "@aztec-labs/aztec.js/node"
import { BlockNumber } from "@aztec-labs/foundation/branded-types"
import { NoRetryError, makeBackoff, retry } from "@aztec-labs/foundation/retry"
import type { AztecSQLiteOPFSStore } from "@aztec-labs/kv-store/sqlite-opfs"
import { bestEffortSync } from "@obsidion/core/errors"
import type { ChainIdentity } from "@obsidion/core/types"
import { WalletError, stageIdentity } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import { createNode } from "@obsidion/sdk"
import { PrimaryGradientButton, Spinner } from "@obsidion/web-ds"
import { App, type ActiveTabBoot } from "../App"
import { useDemoMode } from "../dev/demoFlag"
import { ErrorModalHost } from "../errors/ErrorModalHost"
import { discardIncompatiblePasskeyState } from "../platform/auth/discardIncompatiblePasskeyState"
import { bindSavedConsent } from "../lib/bootConsent"
import { warmSyncBackend } from "../platform/barretenberg"
import { bindWalletAuth } from "../platform/auth/useAuthenticator"
import { accountsOfSession } from "../session/currentSession"
import { activeNamespace, sessionLoaded } from "../session/session"
import type { Page, PageBoot } from "../app/sessionDeps"
import { activateTab, revokeTab, sendOnlyWhileActive } from "../platform/storage/activeTab"
import { ActiveTabLifecycle, type ActiveTabDeps } from "../platform/storage/activeTabLifecycle"
import { createPxeStore, opfsAvailable } from "@obsidion/front-core/opfs"
import { carryRetiredConfig } from "../platform/storage/retiredConfig"
import { removeOldWalletKeys } from "../platform/storage/storageMigrations/oldLocalStorage"
import {
  closeWalletStore,
  isWalletOpenElsewhere,
  openWalletStore,
} from "../platform/storage/walletStorage"
import { createWallet, pxeBoot, type PxeBootTarget } from "../platform/wallet"
import { bootWaitsForStart, describeBootError, isPayPath, reportBootFailure } from "../app/pxeBoot"
import {
  assertCustomL1RpcSimulates,
  identityReads,
  verifiedIdentity,
} from "../session/chainIdentity"
import { BootErrorScreen, clearWalletData } from "../ui/shell/BootErrorScreen"
import { BootSplash } from "../ui/shell/PxeBoot/PxeBoot"
import { Opened } from "../ui/parts/useScreenFlow"
import copy from "./ActiveTabGate.copy"

interface OpenedWallet {
  node: AztecNode
  pxeBoot: Extract<PxeBootTarget, { kind: "pxe" }>
  close(): Promise<void>
}

const isBusy = (e: unknown): boolean =>
  e instanceof Error && (isWalletOpenElsewhere(e) || isBusy(e.cause))

const PXE_OPEN_BACKOFF_S = [1, 1, 2]

export interface ActiveTabHold {
  lifecycle?: ActiveTabLifecycle<OpenedWallet>
  bootStartedAt?: number
  attempts: number
}

async function openPxeStore(
  identity: ChainIdentity,
  nodeDigest: string | undefined,
  hold: ActiveTabHold,
): Promise<AztecSQLiteOPFSStore> {
  hold.attempts = 0
  return retry(
    () => {
      hold.attempts++
      return createPxeStore(identity.rollupAddress, nodeDigest).catch((e: unknown) => {
        throw isBusy(e) ? new NoRetryError(String(e), { cause: e }) : e
      })
    },
    "pxe store open",
    makeBackoff(PXE_OPEN_BACKOFF_S),
  )
}

function walletDeps(page: Page): ActiveTabDeps<OpenedWallet> {
  const { config } = page
  const node = sendOnlyWhileActive(createNode(config.nodeUrl, config.nodeApiKey), page.tabState)
  let reads: ReturnType<typeof identityReads> | undefined
  let identity: Promise<ChainIdentity> | undefined
  let l1RpcSimulates: Promise<void> | undefined
  const warmPxe = () => {
    void node.getBlock(BlockNumber.ZERO)
    void warmSyncBackend()
  }
  return {
    locks: (navigator as Navigator & { locks?: LockManager }).locks,
    clock: page,
    open: async () => {
      const startedAt = (page.activeTab.bootStartedAt ??= page.now())
      reads ??= identityReads(config, page.chain.l1Client(), node)
      if (!isPayPath(location.pathname)) warmPxe()
      await page.freshOrigin.check()
      await openWalletStore(config.profileRollupVersion, { persistent: await opfsAvailable() })
      try {
        await carryRetiredConfig(page.database)
        await page.device.load()
        bindSavedConsent(page.analytics, page.device)
        identity ??= verifiedIdentity(page.analytics, config, reads)
        l1RpcSimulates ??= assertCustomL1RpcSimulates(config)
        const [verified] = await Promise.all([identity, l1RpcSimulates])
        const store = await openPxeStore(verified, config.nodeEndpointDigest, page.activeTab)
        return {
          node,
          pxeBoot: {
            kind: "pxe",
            store,
            identity: verified,
            bootStartedAt: startedAt,
            attempts: page.activeTab.attempts,
          },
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
    prepare: async (opened) => {
      bestEffortSync("storage.unavailable", removeOldWalletKeys, undefined)
      await discardIncompatiblePasskeyState(
        page.database,
        page.device,
        config.rpId,
        page.now,
        (w) => stageIdentity(w, activeNamespace(page.device).prefix, null),
      )
      await page.auth.findRetiredSession()
      page.openWallet(
        pxeBoot(
          opened.node,
          opened.pxeBoot,
          createWallet(config, page.pace, page.prover, (token) =>
            page.chain.tokenImmutablesOf(token.toString()).read(),
          ),
          page.tabState,
          page.analytics,
          page.now,
        ),
      )
      bindWalletAuth(page.auth, page.wallet, () => accountsOfSession(page.current))
      const session = page.switchTo(activeNamespace(page.device))
      await sessionLoaded(session)
      const path = location.pathname
      if (isPayPath(path) && !bootWaitsForStart(session.identity.get(), path)) warmPxe()
      page.activeSince.set(page.now())
    },
    activate: () => activateTab(page.tabState),
    revoke: () => revokeTab(page.tabState),
    reload: () => void reloadPage(),
  }
}

export function claimActiveTab(page: Page): void {
  const lifecycle = new ActiveTabLifecycle(walletDeps(page))
  page.activeTab.lifecycle = lifecycle
  lifecycle.start()
}

export function ActiveTabGate({ boot }: { boot: PageBoot }) {
  const demoMode = useDemoMode()
  useState(() => {
    const href = new URL(window.location.href)
    const granted = boot.page.signup.stashInbound(href)
    const bare = boot.page.pastUser.openFromUrl(granted ?? href) ?? granted
    if (bare) window.history.replaceState(window.history.state, "", bare)
  })
  return demoMode.active() ? <DemoWallet boot={boot} /> : <ActiveTabWallet boot={boot} />
}

function DemoWallet({ boot }: { boot: PageBoot }) {
  const [activeTab] = useState<ActiveTabBoot>(() => {
    const { config } = boot.page
    return {
      node: createNode(config.nodeUrl, config.nodeApiKey),
      pxeBoot: { kind: "demo" },
    }
  })
  return <App boot={boot} activeTab={activeTab} />
}

function ActiveTabWallet({ boot }: { boot: PageBoot }) {
  const tab = boot.page.activeTab.lifecycle
  if (!tab) throw new WalletError("invariant", "ActiveTabWallet: the boot claimed no tab")
  const state = useStore(tab.state)

  switch (state.kind) {
    case "starting":
      return <BootSplash />
    case "inactive":
      return (
        <TabNotice title={copy.otherTab}>
          <p style={{ margin: 0 }}>{copy.otherTabBody}</p>
          <PrimaryGradientButton
            title={copy.useThisTab}
            isLoading={state.claiming}
            onClick={tab.takeOver}
          />
        </TabNotice>
      )
    case "opening":
      if (!state.stalled) return <BootSplash label={state.takeover ? copy.switching : undefined} />
      return (
        <TabNotice title={state.takeover ? copy.switching : copy.loading}>
          <Spinner size={28} />
          {state.stalled && <p style={{ margin: 0 }}>{copy.stalled}</p>}
        </TabNotice>
      )
    case "ready":
      return (
        <App
          boot={boot}
          activeTab={{
            node: state.opened.node,
            pxeBoot: state.opened.pxeBoot,
          }}
        />
      )
    case "displaced":
      return (
        <TabNotice title={copy.otherTab}>
          <Spinner size={28} />
        </TabNotice>
      )
    case "failed":
      return <BootFailure error={state.error} page={boot.page} />
    default: {
      const unhandled: never = state
      throw new WalletError(
        "invariant",
        `ActiveTabWallet: unhandled state ${(unhandled as { kind: string }).kind}`,
      )
    }
  }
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

function BootFailure({ error, page }: { error: unknown; page: Page }) {
  const { config, activeTab, analytics, now, platform } = page
  return (
    <>
      <BootErrorScreen
        stopped={describeBootError(error, config)}
        onRetry={() => void reloadPage()}
        walletOpen={false}
        config={config}
        session={null}
      />
      <ErrorModalHost network={config.network} clock={page} exit={clearWalletData} />
      <Opened
        fire={() =>
          reportBootFailure(analytics, error, config, activeTab, now, platform.errors.report)
        }
      />
    </>
  )
}
