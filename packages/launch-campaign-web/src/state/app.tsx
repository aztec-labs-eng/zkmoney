import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react"
import { fetchSessionUser } from "../auth"
import { fetchClaimedRoles } from "../eligibility"
import { prefetchInviteLinks } from "../invites"
import {
  clearCompletionState,
  getLastUserHandle,
  getVerifiedRoles,
  initialScreenParam,
  isJoined,
  isNotificationsModalSeen,
  isTagShared,
  mockUser,
  setJoined,
  setLastUserHandle,
  setNotificationsModalSeen,
  setTagShared,
  setVerifiedRoles,
  tagForHandle,
  type QueueStatus,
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
  /** True while the return leg from X OAuth (/?joined=1) waits for get-session. */
  completingSignIn: boolean
  /** Admission state; comes from the backend at integration, driven by the dev window until then. */
  queueStatus: QueueStatus
  /** Dev-tools-only window toggled by clicking the header avatar. */
  devWindowOpen: boolean
  setScreen: (screen: Screen) => void
  join: (user: WaitlistUser) => void
  /** Screen 2 handoff: land on Queue Actions with the notifications modal on top (first time only). */
  arriveAtQueue: (sharedTag: boolean) => void
  openFlow: (flow: Flow) => void
  closeFlow: () => void
  markRolesVerified: (roles: RoleId[]) => void
  markTagShared: () => void
  setQueueStatus: (status: QueueStatus) => void
  toggleDevWindow: () => void
  /** Dev-tools-only: rewrites the joined user's handle and derived tag. */
  devSetHandle: (handle: string) => void
  /** Dev-tools-only: overrides the joined user's invite sign-up tallies. */
  devSetInviteCounts: (general: number, shareOnX: number) => void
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
  const [completingSignIn, setCompletingSignIn] = useState(
    () => !devScreen && !isJoined() && new URLSearchParams(window.location.search).has("joined"),
  )
  const [verifiedRoles, setVerified] = useState<RoleId[]>(getVerifiedRoles)
  const [tagShared, setShared] = useState<boolean>(isTagShared)
  const [flow, setFlow] = useState<Flow>(null)
  const [notificationsAutoOpened, setNotificationsAutoOpened] = useState(false)
  const [queueStatus, setQueueStatus] = useState<QueueStatus>("queued")
  const [devWindowOpen, setDevWindowOpen] = useState(false)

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

  // Reconcile with the backend session. The localStorage flag renders the
  // right screen instantly; the session then either completes a fresh X
  // OAuth return (join -> one-time verified screen), swaps the placeholder
  // identity for the signed-in one, or, when the server session is gone,
  // sends a stale joined client back to the landing page. Backend
  // unreachable (front-end-only dev) keeps the localStorage behavior; dev
  // screen jumps skip the check entirely.
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("joined")) {
      const url = new URL(window.location.href)
      url.searchParams.delete("joined")
      window.history.replaceState(null, "", url)
    }
    if (devScreen) return
    let cancelled = false
    void (async () => {
      try {
        const sessionUser = await fetchSessionUser()
        if (cancelled) return
        if (sessionUser) {
          // Completion state persisted by a DIFFERENT account on this browser must not leak into
          // this one (eligibility badges would expose the prior account's status and hide the CTA).
          if (getLastUserHandle() !== sessionUser.handle) {
            clearCompletionState()
            setVerified([])
            setShared(false)
          }
          setLastUserHandle(sessionUser.handle)
          if (isJoined()) setUser(sessionUser)
          else join(sessionUser)
          // Warm the invite-link cache so share buttons have the real link on first click.
          void prefetchInviteLinks()
          // Server-recorded eligibility claims are the durable verified state; REPLACE the local
          // roles with them (an empty answer is an answer), keeping local only when the request
          // itself failed.
          void fetchClaimedRoles()
            .then((roles) => {
              if (!cancelled) replaceRoles(roles)
            })
            .catch(() => {})
        } else if (isJoined()) {
          setJoined(false)
          clearCompletionState()
          setUser(null)
          setScreen("landing")
        }
      } catch {
        // keep localStorage-driven state
      } finally {
        if (!cancelled) setCompletingSignIn(false)
      }
    })()
    return () => {
      cancelled = true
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

  // Server truth on sign-in: replaces (never merges into) whatever localStorage held.
  const replaceRoles = useCallback((roles: RoleId[]) => {
    setVerified(roles)
    setVerifiedRoles(roles)
  }, [])

  const markTagShared = useCallback(() => {
    setShared(true)
    setTagShared(true)
  }, [])

  const toggleDevWindow = useCallback(() => setDevWindowOpen((open) => !open), [])

  const devSetHandle = useCallback((handle: string) => {
    setUser((prev) => (prev ? { ...prev, handle, tag: tagForHandle(handle) } : prev))
  }, [])

  const devSetInviteCounts = useCallback((general: number, shareOnX: number) => {
    setUser((prev) =>
      prev ? { ...prev, inviteCountGeneral: general, inviteCountShareOnX: shareOnX } : prev,
    )
  }, [])

  const value = useMemo<AppState>(
    () => ({
      screen,
      user,
      verifiedRoles,
      tagShared,
      flow,
      notificationsAutoOpened,
      completingSignIn,
      queueStatus,
      devWindowOpen,
      setScreen,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
      setQueueStatus,
      toggleDevWindow,
      devSetHandle,
      devSetInviteCounts,
    }),
    [
      screen,
      user,
      verifiedRoles,
      tagShared,
      flow,
      notificationsAutoOpened,
      completingSignIn,
      queueStatus,
      devWindowOpen,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
      toggleDevWindow,
      devSetHandle,
      devSetInviteCounts,
    ],
  )

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>
}

export function useApp(): AppState {
  const ctx = useContext(AppContext)
  if (!ctx) throw new Error("useApp outside AppProvider")
  return ctx
}
