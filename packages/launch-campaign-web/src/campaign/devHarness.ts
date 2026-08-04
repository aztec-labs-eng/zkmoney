import { ROLES_BY_PRIORITY, type RoleId, type SignOutcome } from "../mocks"

/**
 * URL-param overrides that let QA reach any spec'd state without a backend or a code edit.
 * Read once at mount; changing a param means reloading, which keeps the app's own state
 * transitions the only thing driving the UI after boot.
 *
 * ?screen=landing|onTheList|queue   which screen to boot on
 * ?overlay=notifications|shareTag|invite|verifyZkMoney|verifyAztec
 * ?verified=pastZkMoney,aztecSale   rows that already read "Verified"
 * ?shared=1                         "Share your @tag" row already reads "Completed"
 * ?joined=<n>                       referral count on the "Invite friends" row
 * ?notifSeen=0|1                    force/clear the first-arrival notifications prompt
 * ?lookup=notFound|oneRole|twoRoles force every address lookup's result
 * ?sign=verified|signatureFailed|alreadyClaimed  force every signature attempt's outcome
 * ?dev=1                            show the dev panel in a production build
 */
export interface DevOverrides {
  screen: "landing" | "onTheList" | "queue" | null
  overlay: "notifications" | "shareTag" | "invite" | "verifyZkMoney" | "verifyAztec" | null
  verifiedRoles: RoleId[] | null
  tagShared: boolean | null
  referralJoins: number | null
  notificationsPromptSeen: boolean | null
  lookup: "notFound" | "oneRole" | "twoRoles" | null
  sign: SignOutcome | null
  showPanel: boolean
}

const SCREENS = ["landing", "onTheList", "queue"] as const
const OVERLAYS = ["notifications", "shareTag", "invite", "verifyZkMoney", "verifyAztec"] as const
const LOOKUPS = ["notFound", "oneRole", "twoRoles"] as const
const SIGNS: readonly SignOutcome[] = ["verified", "signatureFailed", "alreadyClaimed"]

function oneOf<T extends string>(value: string | null, allowed: readonly T[]): T | null {
  return value !== null && (allowed as readonly string[]).includes(value) ? (value as T) : null
}

function flag(value: string | null): boolean | null {
  if (value === null) return null
  return value !== "0" && value !== "false"
}

export function readDevOverrides(search: string = window.location.search): DevOverrides {
  const params = new URLSearchParams(search)
  const verified = params.get("verified")
  const joined = params.get("joined")
  return {
    screen: oneOf(params.get("screen"), SCREENS),
    overlay: oneOf(params.get("overlay"), OVERLAYS),
    verifiedRoles:
      verified === null
        ? null
        : verified
            .split(",")
            .map((part) => part.trim())
            .filter((part): part is RoleId => ROLES_BY_PRIORITY.includes(part as RoleId)),
    tagShared: flag(params.get("shared")),
    referralJoins: joined !== null && Number.isFinite(Number(joined)) ? Number(joined) : null,
    notificationsPromptSeen: flag(params.get("notifSeen")),
    lookup: oneOf(params.get("lookup"), LOOKUPS),
    sign: oneOf(params.get("sign"), SIGNS),
    showPanel: import.meta.env.DEV || flag(params.get("dev")) === true,
  }
}
