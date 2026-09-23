import { FRIENDS_FOR_FREE_TAG } from "../../lib/rewards/constants"
import type { RoleId } from "../mocks"

/**
 * Whether the tag is earned, from the three endpoints the one server fact reaches the page
 * through: the session's `tagEarned`, the recorded eligibility claims, and the admission poll's
 * credited referrals. Any one of them saying earned is enough; the session refresh is how the
 * others catch up.
 */
export function deriveTagEarned(
  sessionEarned: boolean | undefined,
  roles: readonly RoleId[],
  friendsReserved: number,
): boolean {
  return (
    sessionEarned === true ||
    roles.includes("past-zk-user") ||
    friendsReserved >= FRIENDS_FOR_FREE_TAG
  )
}
