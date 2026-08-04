import { useCallback, useEffect, useMemo, useState } from "react"
import { MOCK_REFERRAL_STATUS, type RoleId } from "../mocks"
import type { DevOverrides } from "./devHarness"
import { hasSeenNotificationsPrompt, markNotificationsPromptSeen } from "./persistence"

export type ScreenId = "landing" | "onTheList" | "queue"

export type Overlay =
  | { kind: "none" }
  /** `auto` distinguishes the one-time prompt on first arrival from a manual reopen. */
  | { kind: "notifications"; auto: boolean }
  | { kind: "shareTag" }
  | { kind: "invite" }
  | { kind: "verify"; flow: RoleId }

export interface CampaignState {
  screen: ScreenId
  overlay: Overlay
  verifiedRoles: readonly RoleId[]
  tagShared: boolean
  referralJoins: number
  pushEnabled: boolean
  email: string | null
}

export interface Campaign extends CampaignState {
  /** True once the address behind a role has been verified. */
  isVerified: (role: RoleId) => boolean
  /** Mock X OAuth: lands the user on the post-verification screen. */
  joinWithX: () => void
  /**
   * Leaving the post-verification screen, by Share or by Skip. Both end on Queue Actions with
   * the notifications prompt open; only Share marks the tag as shared.
   */
  leaveOnTheList: (via: "share" | "skip") => void
  openOverlay: (overlay: Exclude<Overlay, { kind: "none" }>) => void
  closeOverlay: () => void
  markTagShared: () => void
  /** Records every role a single signature covered, so a dual-role address flips both rows. */
  markVerified: (roles: readonly RoleId[]) => void
  setPushEnabled: (enabled: boolean) => void
  setEmail: (email: string) => void
}

/** The one-time notifications prompt is spent once shown, unless the dev harness pins the flag. */
function notificationsPromptSeen(dev: DevOverrides): boolean {
  return dev.notificationsPromptSeen ?? hasSeenNotificationsPrompt()
}

function initialState(dev: DevOverrides): CampaignState {
  const screen = dev.screen ?? "landing"
  const promptSeen = notificationsPromptSeen(dev)
  const overlay: Overlay = dev.overlay
    ? devOverlay(dev.overlay)
    : // Booting straight onto Queue Actions still owes the user the one-time prompt.
    screen === "queue" && !promptSeen
    ? { kind: "notifications", auto: true }
    : { kind: "none" }
  return {
    screen,
    overlay,
    verifiedRoles: dev.verifiedRoles ?? [],
    tagShared: dev.tagShared ?? false,
    referralJoins: dev.referralJoins ?? MOCK_REFERRAL_STATUS.joinedCount,
    pushEnabled: false,
    email: null,
  }
}

function devOverlay(overlay: NonNullable<DevOverrides["overlay"]>): Overlay {
  switch (overlay) {
    case "notifications":
      return { kind: "notifications", auto: false }
    case "shareTag":
      return { kind: "shareTag" }
    case "invite":
      return { kind: "invite" }
    case "verifyZkMoney":
      return { kind: "verify", flow: "pastZkMoney" }
    case "verifyAztec":
      return { kind: "verify", flow: "aztecSale" }
  }
}

/** Drives which screen and overlay are showing, and which queue actions are done. */
export function useCampaign(dev: DevOverrides): Campaign {
  const [state, setState] = useState<CampaignState>(() => initialState(dev))

  const patch = useCallback((next: Partial<CampaignState>) => {
    setState((current) => ({ ...current, ...next }))
  }, [])

  // Showing the prompt is what spends it, wherever it was opened from — arriving off the
  // post-verification screen, or booting straight onto Queue Actions.
  useEffect(() => {
    if (state.overlay.kind === "notifications" && state.overlay.auto) markNotificationsPromptSeen()
  }, [state.overlay])

  const leaveOnTheList = useCallback(
    (via: "share" | "skip") => {
      const owed = !notificationsPromptSeen(dev)
      setState((current) => ({
        ...current,
        screen: "queue",
        overlay: owed ? { kind: "notifications", auto: true } : { kind: "none" },
        tagShared: current.tagShared || via === "share",
      }))
    },
    [dev],
  )

  const markVerified = useCallback((roles: readonly RoleId[]) => {
    setState((current) => ({
      ...current,
      verifiedRoles: [...new Set([...current.verifiedRoles, ...roles])],
    }))
  }, [])

  return useMemo<Campaign>(
    () => ({
      ...state,
      isVerified: (role) => state.verifiedRoles.includes(role),
      joinWithX: () => patch({ screen: "onTheList" }),
      leaveOnTheList,
      openOverlay: (overlay) => patch({ overlay }),
      closeOverlay: () => patch({ overlay: { kind: "none" } }),
      markTagShared: () => patch({ tagShared: true }),
      markVerified,
      setPushEnabled: (enabled) => patch({ pushEnabled: enabled }),
      setEmail: (email) => patch({ email }),
    }),
    [state, patch, leaveOnTheList, markVerified],
  )
}
