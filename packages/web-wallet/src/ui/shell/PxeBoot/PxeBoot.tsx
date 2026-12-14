import type { Session } from "@obsidion/front-core"
import { useStore } from "@obsidion/front-core/react"
import type { ReactNode } from "react"
import { useLocation } from "react-router-dom"
import { createContext, useContext, useMemo } from "react"
import { useBootScreen } from "../../../app/bootScreen"
import { bootWaitsForStart, describeBootError, reportBootFailure } from "../../../app/pxeBoot"
import type { BootError } from "../../../app/pxeBoot"
import { useOpenIdentity, useOpenSession } from "../../../session/session"
import { reloadPage } from "../../../platform/storage/pageExit"
import type { PxeBootTarget } from "../../../platform/wallet"
import { useDomLayoutEffect } from "../../parts/useDomEffect"
import { Opened } from "../../parts/useScreenFlow"
import copy from "./PxeBoot.copy"

/** `idle`: the boot waits for a screen that needs it (`bootWaitsForStart`). */
type BootStatus = "idle" | "booting" | "ready" | "error"

interface PxeBootState {
  bootStatus: BootStatus
  bootError?: BootError
  /** Retry a failed boot, by reloading the page. */
  retryBoot: () => void
  /** Start an idle boot. */
  startBoot: () => void
}

const PxeBootContext = createContext<PxeBootTarget | undefined>(undefined)

const retryBoot = () => void reloadPage()

export type BootPage = Pick<Session["page"], "config" | "wallet" | "walletWanted" | "wantWallet">

/**
 * The page wallet's boot, as the screens show it. Demo mode boots none and reads as ready. Outside
 * the provider, before the active tab opens a store (the pre-boot layer), it reads as booting.
 */
export function usePxeBoot({ config, wallet, walletWanted, wantWallet }: BootPage): PxeBootState {
  const target = useContext(PxeBootContext)
  const state = useStore(wallet)
  const started = useStore(walletWanted)
  const startBoot = wantWallet
  const identity = useStore(useOpenIdentity())
  const bootError = useMemo(
    () => (state.status === "failed" ? describeBootError(state.error, config) : undefined),
    [state, config],
  )
  if (target?.kind === "demo" || state.status === "ready") {
    return { bootStatus: "ready", retryBoot, startBoot }
  }
  if (state.status === "failed") return { bootStatus: "error", bootError, retryBoot, startBoot }
  const waits = target !== undefined && !started && bootWaitsForStart(identity)
  return { bootStatus: waits ? "idle" : "booting", retryBoot, startBoot }
}

/** Reports a failed boot of the page wallet once; `pxeBoot` is the store the active tab opened. */
export function PxeBootProvider({
  pxeBoot,
  page: { config, wallet, analytics, now, platform },
  children,
}: {
  pxeBoot: PxeBootTarget
  page: BootPage & Pick<Session["page"], "analytics" | "now" | "platform">
  children: ReactNode
}) {
  const state = useStore(wallet)
  return (
    <PxeBootContext.Provider value={pxeBoot}>
      {children}
      {state.status === "failed" && pxeBoot.kind === "pxe" && (
        <Opened
          fire={() =>
            reportBootFailure(analytics, state.error, config, pxeBoot, now, platform.errors.report)
          }
        />
      )}
    </PxeBootContext.Provider>
  )
}

/** Inside the router: starts the boot on any route where it does not wait. */
export function BootStarter({ wantWallet }: Pick<BootPage, "wantWallet">) {
  const { pathname } = useLocation()
  const open = useOpenSession()
  const identity = useOpenIdentity()
  // Once per route and open session: an identity saved on a pay page waits for the screen that
  // needs it.
  return (
    <Opened
      key={`${open?.namespace.prefix ?? ""}${pathname}`}
      fire={() => {
        if (!bootWaitsForStart(identity.get(), pathname)) wantWallet()
      }}
    />
  )
}

const VISUALLY_HIDDEN = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clipPath: "inset(50%)",
  whiteSpace: "nowrap",
} as const

/**
 * The wait before any screen exists. It draws nothing itself: while any copy is mounted, the document
 * keeps up the boot screen index.html paints before any script runs. That one element spins from
 * first paint to the first screen, so a hand-off between gates never restarts or moves it.
 * `inShell` is a wait inside a mounted shell, which after the first screen keeps the shell in view.
 * `covers` is a wait over a mounted wallet: the boot screen takes the taps that would reach it.
 * `label` names a wait that is not a load, in place of the boot screen's own line.
 */
export function BootSplash({
  inShell = false,
  covers = false,
  label,
}: {
  inShell?: boolean
  covers?: boolean
  label?: string
}) {
  const screen = useBootScreen()
  useDomLayoutEffect(
    () => screen.hold({ inShell, covers, label }),
    [screen, inShell, covers, label],
  )
  return (
    <span style={VISUALLY_HIDDEN} data-testid="boot-splash">
      {label ?? copy.loading}
    </span>
  )
}
