import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react"
import { api, devOverrides, mockUser, type RoleId, type WaitlistUser } from "../mocks"

export type Screen = "landing" | "verified" | "queue" | "in"

export type Modal = null | "notifications" | "verifyPastUser" | "verifyAztecSale" | "shareTag" | "invite"

// Client-side persistence for the one-time notifications prompt (ULT-562). Needs a server-side
// flag on the user record at integration — localStorage alone means the modal reappears on a new
// device or after a cache clear.
const NOTIF_SEEN_KEY = "lc.notifPromptSeen"

function initialScreen(): Screen {
  const s = devOverrides.screen
  if (s === "verified" || s === "queue" || s === "in") return s
  return "landing"
}

interface AppState {
  screen: Screen
  user: WaitlistUser
  modal: Modal
  rolesVerified: Record<RoleId, boolean>
  shareCompleted: boolean
  joinedCount: number
  join(): Promise<void>
  goVerified(): void
  goQueue(opts?: { autoNotifications?: boolean }): void
  goYoureIn(): void
  openModal(modal: Exclude<Modal, null>): void
  closeModal(): void
  markRolesVerified(roles: RoleId[]): void
  markShareCompleted(): void
}

const Ctx = createContext<AppState | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const [screen, setScreen] = useState<Screen>(initialScreen)
  const [modal, setModal] = useState<Modal>(() => {
    // Dev entry straight into the queue counts as a first arrival.
    if (initialScreen() === "queue" && shouldAutoOpenNotifications()) return "notifications"
    return null
  })
  const [rolesVerified, setRolesVerified] = useState<Record<RoleId, boolean>>({
    pastZkMoneyUser: devOverrides.zkVerified,
    aztecSaleParticipant: devOverrides.aztecVerified,
  })
  const [shareCompleted, setShareCompleted] = useState(devOverrides.shareCompleted)
  const [joinedCount] = useState(() => api.getReferralStats().joinedCount)

  const join = useCallback(async () => {
    await api.beginXOAuth()
    setScreen("verified")
  }, [])

  const goQueue = useCallback((opts?: { autoNotifications?: boolean }) => {
    setScreen("queue")
    if (opts?.autoNotifications && shouldAutoOpenNotifications()) {
      setModal("notifications")
      markNotificationsPromptSeen()
    } else {
      setModal(null)
    }
  }, [])

  const value = useMemo<AppState>(
    () => ({
      screen,
      user: mockUser,
      modal,
      rolesVerified,
      shareCompleted,
      joinedCount,
      join,
      goVerified: () => setScreen("verified"),
      goQueue,
      goYoureIn: () => setScreen("in"),
      openModal: (m) => setModal(m),
      closeModal: () => setModal(null),
      markRolesVerified: (roles) =>
        setRolesVerified((prev) => {
          const next = { ...prev }
          for (const role of roles) next[role] = true
          return next
        }),
      markShareCompleted: () => setShareCompleted(true),
    }),
    [screen, modal, rolesVerified, shareCompleted, joinedCount, join, goQueue],
  )

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useApp(): AppState {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error("useApp outside AppProvider")
  return ctx
}

function shouldAutoOpenNotifications(): boolean {
  if (devOverrides.notif === "auto") return true
  if (devOverrides.notif === "seen") return false
  return localStorage.getItem(NOTIF_SEEN_KEY) === null
}

function markNotificationsPromptSeen() {
  localStorage.setItem(NOTIF_SEEN_KEY, "1")
}
