import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import {
  getVerifiedRoles,
  initialScreenParam,
  isJoined,
  isNotificationsModalSeen,
  isTagShared,
  mockUser,
  setJoined,
  setNotificationsModalSeen,
  setTagShared,
  setVerifiedRoles,
  type RoleId,
  type WaitlistUser,
} from "../mocks"

export type Screen = "landing" | "verified" | "queue"

/** Sub-flows presented as modals over Queue Actions. */
export type Flow = "verify-zk" | "verify-aztec" | "share-tag" | "invite" | "notifications" | null

interface AppState {
  screen: Screen
  user: WaitlistUser | null
  verifiedRoles: RoleId[]
  tagShared: boolean
  flow: Flow
  /** True when the notifications modal was auto-opened on first arrival (vs the footer link). */
  notificationsAutoOpened: boolean
  setScreen: (screen: Screen) => void
  join: (user: WaitlistUser) => void
  /** Screen 2 handoff: land on Queue Actions with the notifications modal on top (first time only). */
  arriveAtQueue: (sharedTag: boolean) => void
  openFlow: (flow: Flow) => void
  closeFlow: () => void
  markRolesVerified: (roles: RoleId[]) => void
  markTagShared: () => void
}

const AppContext = createContext<AppState | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const devScreen =
    initialScreenParam === "landing" ||
    initialScreenParam === "verified" ||
    initialScreenParam === "queue"
      ? initialScreenParam
      : null
  // A joined user reloading (including the return from a real X OAuth redirect at integration)
  // resumes at Queue Actions; the one-time verified screen is not repeated.
  const initialScreen = devScreen ?? (isJoined() ? "queue" : "landing")
  const [screen, setScreen] = useState<Screen>(initialScreen)
  const [user, setUser] = useState<WaitlistUser | null>(
    initialScreen === "landing" ? null : mockUser,
  )
  const [verifiedRoles, setVerified] = useState<RoleId[]>(getVerifiedRoles)
  const [tagShared, setShared] = useState<boolean>(isTagShared)
  const [flow, setFlow] = useState<Flow>(null)
  const [notificationsAutoOpened, setNotificationsAutoOpened] = useState(false)

  const join = useCallback((joined: WaitlistUser) => {
    setJoined(true)
    setUser(joined)
    setScreen("verified")
  }, [])

  const arriveAtQueue = useCallback((sharedTag: boolean) => {
    if (sharedTag) {
      setShared(true)
      setTagShared(true)
    }
    setScreen("queue")
    if (!isNotificationsModalSeen()) {
      setNotificationsModalSeen(true)
      setNotificationsAutoOpened(true)
      setFlow("notifications")
    }
  }, [])

  // Mounting on the queue (dev jump or restored session) counts as a first arrival.
  useEffect(() => {
    if (initialScreen === "queue" && !isNotificationsModalSeen()) {
      setNotificationsModalSeen(true)
      setNotificationsAutoOpened(true)
      setFlow("notifications")
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openFlow = useCallback((next: Flow) => {
    setNotificationsAutoOpened(false)
    setFlow(next)
  }, [])

  const closeFlow = useCallback(() => setFlow(null), [])

  const markRolesVerified = useCallback((roles: RoleId[]) => {
    setVerified((prev) => {
      const merged = [...new Set([...prev, ...roles])]
      setVerifiedRoles(merged)
      return merged
    })
  }, [])

  const markTagShared = useCallback(() => {
    setShared(true)
    setTagShared(true)
  }, [])

  const value = useMemo<AppState>(
    () => ({
      screen,
      user,
      verifiedRoles,
      tagShared,
      flow,
      notificationsAutoOpened,
      setScreen,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
    }),
    [
      screen,
      user,
      verifiedRoles,
      tagShared,
      flow,
      notificationsAutoOpened,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppState {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error("useApp outside AppProvider")
  return ctx
}
