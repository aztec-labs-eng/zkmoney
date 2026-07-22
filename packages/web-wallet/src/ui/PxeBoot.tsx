import { useAztecContext } from "@obsidion/front-core"
import { Spinner } from "@obsidion/web-ds"
import type { ReactNode } from "react"
import { createContext, useContext, useEffect, useRef, useState } from "react"
import { loadConfig } from "../config/env"
import { createPxeStore } from "../platform/storage/createPxeStore"

type BootStatus = "booting" | "ready" | "error"

interface PxeBootState {
  bootStatus: BootStatus
  bootError?: string
}

const PxeBootContext = createContext<PxeBootState>({ bootStatus: "booting" })

export function usePxeBoot() {
  return useContext(PxeBootContext)
}

/**
 * Kicks off PXE init. MUST sit inside ObsidionCoreProvider but OUTSIDE
 * ObsidionAppProvider: the app provider renders null until the contract
 * service exists, which needs the wallet `initializePXE` creates — mounting
 * the initializer underneath it deadlocks into a black screen (mobile's
 * PXEInitializer solves the same cycle, `app/_layout.tsx`).
 */
export function PxeBootProvider({ children }: { children: ReactNode }) {
  const { currentNetwork, initializePXE } = useAztecContext()
  const [state, setState] = useState<PxeBootState>({ bootStatus: "booting" })
  const startedRef = useRef(false)

  useEffect(() => {
    // initializePXE silently no-ops until AztecProvider has loaded the network
    // from storage — wait for it or the boot "succeeds" with no wallet.
    if (!currentNetwork || startedRef.current) return
    startedRef.current = true
    const config = loadConfig()
    createPxeStore(config.nodeUrl)
      .then((store) => initializePXE({ proverEnabled: config.proverEnabled, store }))
      .then(() => setState({ bootStatus: "ready" }))
      .catch((e: unknown) =>
        setState({ bootStatus: "error", bootError: e instanceof Error ? e.message : String(e) }),
      )
    // eslint-disable-next-line react-hooks/exhaustive-deps -- boot once, when the network is known
  }, [currentNetwork])

  return <PxeBootContext.Provider value={state}>{children}</PxeBootContext.Provider>
}

export function BootSplash() {
  return (
    <div
      style={{
        flex: 1,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: 16,
      }}
    >
      <Spinner size={28} />
      <span style={{ color: "var(--text-secondary)" }}>Starting private environment…</span>
    </div>
  )
}
