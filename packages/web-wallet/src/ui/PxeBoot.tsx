import { useAztecContext, type InitializePXEOptions } from "@obsidion/front-core"
import { Spinner } from "@obsidion/web-ds"
import type { ReactNode } from "react"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { AztecSQLiteOPFSStore } from "@aztec/kv-store/sqlite-opfs"
import { createContext, useCallback, useContext, useEffect, useState } from "react"
import { getConfig } from "../config/env"
import { showReportableError } from "../errors/errorModal"
import { failureCode, fireEvent } from "../lib/analytics"
import { isActiveTab } from "../platform/storage/activeTab"
import { reloadPage } from "../platform/storage/walletStorage"

type BootStatus = "booting" | "ready" | "error"

interface PxeBootState {
  bootStatus: BootStatus
  bootError?: string
  /** Retry a failed boot, by reloading the page. */
  retryBoot: () => void
}

const PxeBootContext = createContext<PxeBootState>({
  bootStatus: "booting",
  retryBoot: () => {},
})

export function usePxeBoot() {
  return useContext(PxeBootContext)
}

/**
 * The store takes one PXE, so the PXE is created exactly once per page load even under
 * StrictMode's double-mounted effects: the in-flight promise is shared.
 */
let bootPromise: Promise<void> | undefined

function bootOnce(
  initializePXE: (opts: InitializePXEOptions) => Promise<unknown>,
  node: AztecNode,
  { store, bootStartedAt, attempts }: Extract<PxeBootTarget, { kind: "pxe" }>,
) {
  bootPromise ??= (async () => {
    await initializePXE({ node, proverEnabled: getConfig().proverEnabled, store })
    fireEvent("pxe_boot_completed", {
      duration_ms: Math.round(performance.now() - bootStartedAt),
      attempts,
    })
  })()
  return bootPromise
}

/**
 * Reports a failed boot to analytics and to the user. `bootStartedAt` is unset when the boot failed
 * before it began; `attempts` counts the opens of the PXE store it took.
 */
export function reportBootFailure(
  e: unknown,
  { bootStartedAt, attempts }: { bootStartedAt: number | undefined; attempts: number },
): void {
  fireEvent("pxe_boot_failed", {
    duration_ms:
      bootStartedAt === undefined ? undefined : Math.round(performance.now() - bootStartedAt),
    code: failureCode(e),
    attempts,
  })
  showReportableError(e, "pxe:boot", { title: "zk.money failed to start" })
}

/** The store the active tab opened for the PXE, or none in demo mode, which boots no PXE. */
export type PxeBootTarget =
  | { kind: "demo" }
  | {
      kind: "pxe"
      store: AztecSQLiteOPFSStore
      /** `performance.now()` when the boot began, for the boot's duration. */
      bootStartedAt: number
      /** Opens of the store it took. */
      attempts: number
    }

/**
 * Kicks off PXE init on the store the active tab opened. MUST sit inside ObsidionCoreProvider but
 * OUTSIDE ObsidionAppProvider: the app provider renders null until the contract service exists,
 * which needs the wallet `initializePXE` creates — mounting the initializer underneath it
 * deadlocks into a black screen.
 */
export function PxeBootProvider({
  node,
  pxeBoot,
  children,
}: {
  node: AztecNode
  pxeBoot: PxeBootTarget
  children: ReactNode
}) {
  const { currentNetwork, initializePXE } = useAztecContext()
  const [state, setState] = useState<Omit<PxeBootState, "retryBoot">>({ bootStatus: "booting" })

  useEffect(() => {
    // Demo mode opens no store and boots no PXE — its fixtures are already in storage.
    if (pxeBoot.kind === "demo") {
      setState({ bootStatus: "ready" })
      return
    }
    // initializePXE silently no-ops until AztecProvider has loaded the network
    // from storage — wait for it or the boot "succeeds" with no wallet.
    if (!currentNetwork) return
    let cancelled = false
    bootOnce(initializePXE, node, pxeBoot)
      // A tab another tab took over while this one booted publishes nothing: it is reloading, and
      // closed the store under the PXE, so a failure is expected.
      .then(() => !cancelled && isActiveTab() && setState({ bootStatus: "ready" }))
      .catch((e: unknown) => {
        if (cancelled || !isActiveTab()) return
        reportBootFailure(e, pxeBoot)
        setState({ bootStatus: "error", bootError: e instanceof Error ? e.message : String(e) })
      })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once the network is known
  }, [currentNetwork])

  // A failed boot may have half-built the wallet's services, which live for the page.
  const retryBoot = useCallback(() => void reloadPage(), [])

  return (
    <PxeBootContext.Provider value={{ ...state, retryBoot }}>{children}</PxeBootContext.Provider>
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
