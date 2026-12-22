import type { WithdrawalRecord } from "@obsidion/front-core/headless"

export const selectLinkWithdrawal = (
  records: readonly WithdrawalRecord[],
  paylinkId: string,
): WithdrawalRecord | undefined =>
  records.find(
    (r) => r.phase !== "failed" && r.intent !== "registration" && r.paylinkId === paylinkId,
  )
