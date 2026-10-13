export type ActivationStepId = "cypherpunk" | "tag" | "deposit"

export interface ActivationStep {
  id: ActivationStepId
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

/**
 * The three activation steps Home lists. The first is done on arrival. The tag is picked before the
 * deposit: its address is broadcast once, so it cannot change after.
 */
export function activationSteps({
  confirmed,
  deposited,
  ticket = false,
}: {
  confirmed: boolean
  deposited: boolean
  /** Funded by a golden ticket: the tag is fixed and the link's claim pays the deposit. */
  ticket?: boolean
}): ActivationStep[] {
  return [
    { id: "cypherpunk", done: true },
    { id: "tag", done: ticket || confirmed },
    { id: "deposit", done: false, busy: ticket || deposited },
  ]
}
