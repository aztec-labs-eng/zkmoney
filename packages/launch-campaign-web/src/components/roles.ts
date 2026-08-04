import { ROW_LABELS, VERIFY_AZTEC, VERIFY_ZK_MONEY } from "../copy"
import type { RoleId } from "../mocks"

/** The role's tag as listed in a lookup result. Carries the "$" on the Aztec role. */
export function roleTag(role: RoleId): string {
  return role === "pastZkMoney" ? VERIFY_ZK_MONEY.roleTag : VERIFY_AZTEC.roleTag
}

/** The role's label on a Queue Actions row, which drops the "$". */
export function roleRowLabel(role: RoleId): string {
  return role === "pastZkMoney" ? ROW_LABELS.pastZkMoney : ROW_LABELS.aztecSale
}
