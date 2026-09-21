import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { FRIENDS_FOR_FREE_TAG, type AdmissionStatus } from "../../lib/rewards/constants"
import { fetchSessionUser } from "../auth"
import { fetchClaimedRoles } from "../eligibility"
import { prefetchInviteLinks } from "../invites"
import {
  clearCompletionState,
  DEV_TOOLS_ENABLED,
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
  type RoleId,
  type WaitlistUser,
} from "../mocks"
import { useAdmission } from "./useAdmission"

export type Screen = "landing" | "queue"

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
  /** True only for the render right after joining, so the celebration does not repeat on return. */
  justJoined: boolean
  /** True while a `?joined=1` page load waits for get-session before painting. */
  completingSignIn: boolean
  /** True until the session and admission are known; the shell shows the boot splash instead of
   * user-bearing screens, so placeholder identity is never painted. */
  booting: boolean
  admissionStatus: AdmissionStatus
  queuePosition: number | null
  /** Invited friends who reserved a tag: the admission poll's count once it answers, the session
   * user's tallies until then (and under the dev override). */
  friendsReserved: number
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
  /** Re-reads the session, so server-side changes (an awarded claim, a friend's sign-up) show
   * without a reload. A gone or unreachable session leaves the state as it is. */
  refreshUser: () => Promise<void>
  setAdmissionStatus: (status: AdmissionStatus) => void
  toggleDevWindow: () => void
  /** Dev-tools-only: rewrites the joined user's handle and derived tag. */
  devSetHandle: (handle: string) => void
  /** Dev-tools-only: overrides the joined user's invite sign-up tallies. */
  devSetInviteCounts: (general: number, shareOnX: number) => void
}

const AppContext = createContext<AppState | null>(null)

export function AppProvider({ children }: { children: ReactNode }) {
  const devScreen =
    initialScreenParam === "landing" || initialScreenParam === "queue"
      ? initialScreenParam
      : null
  // A joined user reloading resumes at Queue Actions; the one-time verified screen is not repeated.
  const initialScreen = devScreen ?? (isJoined() ? "queue" : "landing")
  const [screen, setScreen] = useState<Screen>(initialScreen)
  // Only dev screen jumps start on the placeholder identity; a real restored session starts
  // empty behind the boot splash and paints nothing until get-session answers.
  const [user, setUser] = useState<WaitlistUser | null>(devScreen ? mockUser : null)
  const [booting, setBooting] = useState(() => !devScreen && initialScreen !== "landing")
  const [completingSignIn, setCompletingSignIn] = useState(
    () => !devScreen && !isJoined() && new URLSearchParams(window.location.search).has("joined"),
  )
  const [verifiedRoles, setVerified] = useState<RoleId[]>(getVerifiedRoles)
  const [tagShared, setShared] = useState<boolean>(isTagShared)
  const [flow, setFlow] = useState<Flow>(null)
  const [notificationsAutoOpened, setNotificationsAutoOpened] = useState(false)
  // Confetti belongs to the moment of joining, not to every later visit.
  const [justJoined, setJustJoined] = useState(false)
  const signedIn = user !== null
  const {
    admissionStatus,
    queuePosition,
    friendsReserved: polledFriends,
    settled,
    setAdmissionStatus,
  } = useAdmission(signedIn)
  const friendsReserved =
    polledFriends ?? (user ? user.inviteCountGeneral + user.inviteCountShareOnX : 0)
  const [devWindowOpen, setDevWindowOpen] = useState(false)

  const join = useCallback((joined: WaitlistUser) => {
    setJoined(true)
    setUser(joined)
    setJustJoined(true)
    setScreen("queue")
    if (!isNotificationsModalSeen()) {
      setNotificationsModalSeen(true)
      setNotificationsAutoOpened(true)
      setFlow("notifications")
    }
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
        // Backend unreachable. Front-end-only dev keeps the localStorage-driven flow on the
        // placeholder identity; production has no real data to show a joined user, so it lands
        // on the landing page (the joined flag survives for the next successful load).
        if (!cancelled) {
          if (DEV_TOOLS_ENABLED) setUser((prev) => prev ?? (isJoined() ? mockUser : null))
          else if (isJoined()) setScreen("landing")
        }
      } finally {
        if (!cancelled) {
          setCompletingSignIn(false)
          setBooting(false)
        }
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

  // Only fresh values, never routing: signing a stale client out belongs to the boot check, which
  // knows a missing session from an unreachable backend. Refreshes overlap, and an older one can
  // answer last with a session read before an award landed, so only the newest answer is applied.
  const refreshSeq = useRef(0)
  const refreshUser = useCallback(async () => {
    if (devScreen) return
    const seq = ++refreshSeq.current
    try {
      const sessionUser = await fetchSessionUser()
      if (seq !== refreshSeq.current) return
      // A different handle means another account signed in elsewhere; the boot check clears the
      // completion state for that on the next load, so a refresh must not adopt it here.
      if (sessionUser) {
        setUser((prev) => (prev && prev.handle === sessionUser.handle ? sessionUser : prev))
      }
    } catch {
      // Unreachable backend: keep what the last good session gave us.
    }
  }, [devScreen])

  // Invite sign-ups land while the tab sits in the background, so returning to it re-reads the
  // session instead of polling for the change.
  useEffect(() => {
    if (!signedIn || devScreen) return
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void refreshUser()
    }
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => document.removeEventListener("visibilitychange", onVisibilityChange)
  }, [signedIn, devScreen, refreshUser])

  // The poll learns of a friend's reservation first; the session must catch up so the price and
  // the count agree. The ref holds the count already refreshed for, so a session that still says
  // false is not asked again until the count moves.
  const refreshedForFriends = useRef<number | null>(null)
  useEffect(() => {
    if (!signedIn || devScreen) return
    if (user?.tagEarned === true || friendsReserved < FRIENDS_FOR_FREE_TAG) return
    if (refreshedForFriends.current === friendsReserved) return
    refreshedForFriends.current = friendsReserved
    void refreshUser()
  }, [signedIn, devScreen, user?.tagEarned, friendsReserved, refreshUser])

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
      justJoined,
      completingSignIn,
      booting: booting || (user !== null && !settled),
      admissionStatus,
      queuePosition,
      friendsReserved,
      devWindowOpen,
      setScreen,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
      refreshUser,
      setAdmissionStatus,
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
      justJoined,
      completingSignIn,
      booting,
      settled,
      admissionStatus,
      queuePosition,
      friendsReserved,
      devWindowOpen,
      join,
      arriveAtQueue,
      openFlow,
      closeFlow,
      markRolesVerified,
      markTagShared,
      refreshUser,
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
