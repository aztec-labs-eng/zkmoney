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
import { useQueryClient } from "@tanstack/react-query"
import { FRIENDS_FOR_FREE_TAG, type AdmissionStatus } from "../../lib/rewards/constants"
import { ADMISSION_QUERY_KEY } from "../admission"
import { fetchSessionUser } from "../auth"
import { fetchClaimedRoles } from "../eligibility"
import { prefetchInviteLinks, resetInviteLinks } from "../invites"
import { deriveTagEarned } from "../registration/tagEarned"
import { claimLinkTag, handOverClaimLink } from "../reminders"
import {
  clearCompletionState,
  DEV_TOOLS_ENABLED,
  getLastUserHandle,
  getVerifiedRoles,
  initialScreenParam,
  isJoined,
  isTagShared,
  mockUser,
  setJoined,
  setLastUserHandle,
  setTagShared,
  setVerifiedRoles,
  tagForHandle,
  type RoleId,
  type WaitlistUser,
} from "../mocks"
import { completeSignOut } from "../signedOut"
import { useAdmission } from "./useAdmission"

/** "verified" is the one-time full-page success after a past-user verification. */
export type Screen = "landing" | "queue" | "verified"

/** Sub-flows presented as modals over Queue Actions. */
export type Flow = "verify-zk" | "invite" | "notifications" | null

interface AppState {
  screen: Screen
  user: WaitlistUser | null
  verifiedRoles: RoleId[]
  /** What screens price and hand off from: `deriveTagEarned` over the session, the roles and the
   * polled friends count. `user.tagEarned` is the session's own answer, one of the three. */
  tagEarned: boolean
  tagShared: boolean
  flow: Flow
  /** True only for the render right after joining, so the celebration does not repeat on return. */
  justJoined: boolean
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
   * without a reload. A gone session goes to the landing page; an unreachable one keeps the state. */
  refreshUser: () => Promise<void>
  /** Ends this account's session here, to sign up under another tag: the landing page paints at
   * once, whatever the sign-out request ends as. */
  signOut: () => Promise<void>
  /** Ends this account's state here, with no sign-out request: the session is already gone. */
  leaveSession: () => void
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
    initialScreenParam === "landing" ||
    initialScreenParam === "queue" ||
    initialScreenParam === "verified"
      ? initialScreenParam
      : null
  // A joined user reloading resumes at Queue Actions; the one-time verified screen is not repeated.
  const initialScreen = devScreen ?? (isJoined() ? "queue" : "landing")
  const [screen, setScreen] = useState<Screen>(initialScreen)
  // Only dev screen jumps start on the placeholder identity; a real restored session starts
  // empty behind the boot splash and paints nothing until get-session answers.
  const [user, setUser] = useState<WaitlistUser | null>(devScreen ? mockUser : null)
  // A reminder email's claim link also waits: without its tag's session it leaves for the wallet.
  const [booting, setBooting] = useState(
    () => !devScreen && (initialScreen !== "landing" || claimLinkTag() !== null),
  )
  const [verifiedRoles, setVerified] = useState<RoleId[]>(getVerifiedRoles)
  const [tagShared, setShared] = useState<boolean>(isTagShared)
  const [flow, setFlow] = useState<Flow>(null)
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
  const tagEarned = deriveTagEarned(user?.tagEarned, verifiedRoles, friendsReserved)
  const [devWindowOpen, setDevWindowOpen] = useState(false)
  const queryClient = useQueryClient()

  // Server truth on sign-in: replaces (never merges into) whatever localStorage held.
  const replaceRoles = useCallback((roles: RoleId[]) => {
    setVerified(roles)
    setVerifiedRoles(roles)
  }, [])

  // The account the in-memory state belongs to, and a count of adoptions so an answer fetched for
  // an earlier account is dropped when it lands.
  const sessionHandle = useRef<string | null>(null)
  const sessionGen = useRef(0)
  /**
   * Makes `adopted` the account every account-scoped state speaks for. Completion state persisted
   * by a DIFFERENT account on this browser must not leak into this one (eligibility badges would
   * expose the prior account's status and hide the CTA), and neither may what this session holds
   * for the account that signed in before: its admission poll and its invite links are reset, and
   * the server's eligibility claims replace the local roles (an empty answer is an answer; the
   * local roles stay only when the request itself failed).
   */
  const adoptSession = useCallback(
    (adopted: WaitlistUser) => {
      const gen = ++sessionGen.current
      if (getLastUserHandle() !== adopted.handle) {
        clearCompletionState()
        setVerified([])
        setShared(false)
      }
      setLastUserHandle(adopted.handle)
      const switched = sessionHandle.current !== null && sessionHandle.current !== adopted.handle
      sessionHandle.current = adopted.handle
      if (switched) {
        resetInviteLinks()
        void queryClient.resetQueries({ queryKey: ADMISSION_QUERY_KEY })
      }
      // Warm the invite-link cache so share buttons have the real link on first click.
      void prefetchInviteLinks()
      void fetchClaimedRoles()
        .then((roles) => {
          if (gen === sessionGen.current) replaceRoles(roles)
        })
        .catch(() => {})
    },
    [queryClient, replaceRoles],
  )

  const join = useCallback(
    (joined: WaitlistUser) => {
      adoptSession(joined)
      setJoined(true)
      setUser(joined)
      setJustJoined(true)
      setScreen("queue")
    },
    [adoptSession],
  )

  const arriveAtQueue = useCallback((sharedTag: boolean) => {
    if (sharedTag) {
      setShared(true)
      setTagShared(true)
    }
    setScreen("queue")
  }, [])

  // Reconcile with the backend session. The localStorage flag renders the right screen
  // instantly; the session then either joins a client that holds none yet, swaps the placeholder
  // identity for the signed-in one, or, when the server session is gone, sends a stale joined
  // client back to the landing page. Backend unreachable (front-end-only dev) keeps the
  // localStorage behavior; dev screen jumps skip the check entirely.
  useEffect(() => {
    if (devScreen) return
    let cancelled = false
    let leaving = false
    const claimTag = claimLinkTag()
    void (async () => {
      try {
        const sessionUser = await fetchSessionUser()
        if (cancelled) return
        // A claim link for another account's tag goes to the wallet as with no session, unadopted.
        if (claimTag && sessionUser?.handle.toLowerCase() !== claimTag) {
          leaving = true
          handOverClaimLink(claimTag)
        } else if (sessionUser) {
          if (isJoined()) {
            adoptSession(sessionUser)
            setUser(sessionUser)
          } else join(sessionUser)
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
          else if (claimTag) {
            leaving = true
            handOverClaimLink(claimTag)
          } else if (isJoined()) setScreen("landing")
        }
      } finally {
        if (!cancelled && !leaving) {
          setBooting(false)
        }
      }
    })()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const openFlow = useCallback((next: Flow) => setFlow(next), [])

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

  // This page's account state goes at once, so nothing of the account paints again.
  const refreshSeq = useRef(0)
  const leaveSession = useCallback(() => {
    sessionHandle.current = null
    sessionGen.current++
    refreshSeq.current++
    setJoined(false)
    clearCompletionState()
    setFlow(null)
    setJustJoined(false)
    setUser(null)
    setVerified([])
    setShared(false)
    setScreen("landing")
    resetInviteLinks()
    void queryClient.resetQueries({ queryKey: ADMISSION_QUERY_KEY })
  }, [queryClient])

  // A session that ended elsewhere (a sign-out in another tab) sends this tab to the landing page;
  // an unreachable backend keeps the state. Refreshes overlap, and an older one can answer last with
  // a session read before an award landed, so only the newest answer is applied.
  const refreshUser = useCallback(async () => {
    if (devScreen) return
    const seq = ++refreshSeq.current
    try {
      const sessionUser = await fetchSessionUser()
      if (seq !== refreshSeq.current) return
      // A different handle means another account signed in elsewhere. Adopting it here would leave
      // this account's verified roles, links and polls in place, so the swap is left to
      // `adoptSession` on the next load.
      if (sessionUser) {
        setUser((prev) => (prev && prev.handle === sessionUser.handle ? sessionUser : prev))
      } else leaveSession()
    } catch {
      // Unreachable backend: keep what the last good session gave us.
    }
  }, [devScreen, leaveSession])

  // Leaving on purpose: the local marker and the cookie follow the page state.
  const signOut = useCallback(async () => {
    leaveSession()
    await completeSignOut()
  }, [leaveSession])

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
      tagEarned,
      tagShared,
      flow,
      justJoined,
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
      signOut,
      leaveSession,
      setAdmissionStatus,
      toggleDevWindow,
      devSetHandle,
      devSetInviteCounts,
    }),
    [
      screen,
      user,
      verifiedRoles,
      tagEarned,
      tagShared,
      flow,
      justJoined,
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
      signOut,
      leaveSession,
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
