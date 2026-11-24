import type { Invite } from "@obsidion/wallet-features/engine/invite/loadInvite"

/** Captures have no account service to sign an invite lookup against. */
export const useInvite = (): Invite => ({ code: "DEMO42", credited: false })
