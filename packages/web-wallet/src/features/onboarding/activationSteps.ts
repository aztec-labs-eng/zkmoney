export type ActivationStepId = "cypherpunk" | "tag" | "passkey" | "deposit"

export interface ActivationStep {
  id: ActivationStepId
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

/**
 * The four activation steps Home lists. The first is done on arrival. The tag is picked before the
 * passkey, which is named after it, and before the deposit: its address is broadcast once, so it
 * cannot change after.
 */
export function activationSteps({
  confirmed,
  account,
  deposited,
  ticket = false,
}: {
  confirmed: boolean
  /** The passkey exists. */
  account: boolean
  deposited: boolean
  /** Funded by a golden ticket: the tag is fixed and the link's claim pays the deposit. */
  ticket?: boolean
}): ActivationStep[] {
  return [
    { id: "cypherpunk", done: true },
    { id: "tag", done: ticket || confirmed },
    { id: "passkey", done: account },
    { id: "deposit", done: false, busy: ticket || deposited },
  ]
}
