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

type BootStatus = "idle" | "booting" | "ready" | "error"

interface PxeBootState {
  bootStatus: BootStatus
  bootError?: BootError
  retryBoot: () => void
  startBoot: () => void
}

const PxeBootContext = createContext<PxeBootTarget | undefined>(undefined)

const retryBoot = () => void reloadPage()

export type BootPage = Pick<Session["page"], "config" | "wallet" | "walletWanted" | "wantWallet">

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

export function BootStarter({ wantWallet }: Pick<BootPage, "wantWallet">) {
  const { pathname } = useLocation()
  const open = useOpenSession()
  const identity = useOpenIdentity()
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
