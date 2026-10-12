export type ActivationStepId = "tag" | "confirm" | "deposit" | "claim" | "register"

export interface ActivationStep {
  id: ActivationStepId
  label: string
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

/**
 * What a pending account still has to do before it is fully set up, in the order Home lists it.
 * The tag is confirmed before the deposit: its address is broadcast once, so it cannot change after.
 */
export function activationSteps({
  tag,
  confirmed,
  deposited,
  ticket = false,
}: {
  tag: string
  confirmed: boolean
  deposited: boolean
  /** Funded by a golden ticket: the link's claim pays, so there is no tag to confirm or deposit to make. */
  ticket?: boolean
}): ActivationStep[] {
  if (ticket)
    return [
      { id: "tag", label: "Tag confirmed", done: true },
      { id: "register", label: `Registering @${tag}`, done: false, busy: true },
    ]
  return [
    { id: "tag", label: "Tag allocated", done: true },
    { id: "confirm", label: "Confirm your tag", done: confirmed },
    { id: "deposit", label: "Deposit funds", done: deposited },
    { id: "claim", label: `Claiming @${tag}`, done: false, busy: deposited },
  ]
}
