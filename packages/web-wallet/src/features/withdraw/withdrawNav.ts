import { isAddress } from "viem"

export interface WithdrawNavState {
  recipient?: string
  alias?: string
}

/** Prefill from contact-detail navigation. Invalid / missing recipient is ignored. */
export function withdrawPrefillFromState(
  state: unknown,
): { recipient: string; alias?: string } | null {
  if (!state || typeof state !== "object") return null
  const recipient = (state as WithdrawNavState).recipient
  if (typeof recipient !== "string" || !isAddress(recipient)) return null
  const alias = (state as WithdrawNavState).alias
  const trimmed = typeof alias === "string" ? alias.trim() : ""
  return { recipient, alias: trimmed && trimmed !== "External Wallet" ? trimmed : undefined }
}
