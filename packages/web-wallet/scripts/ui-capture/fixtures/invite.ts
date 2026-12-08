import type { Invite } from "@zkmoney/wallet-features/flows/invite/loadInvite"

/** Captures have no account service to sign an invite lookup against. */
export const useInvite = (): Invite => ({ code: "DEMO42", credited: false })
