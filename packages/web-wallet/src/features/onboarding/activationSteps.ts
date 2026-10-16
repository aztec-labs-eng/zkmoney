export type ActivationStepId = "tag" | "passkey" | "deposit"

export interface ActivationStep {
  id: ActivationStepId
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

const ORDER: ActivationStepId[] = ["tag", "passkey", "deposit"]
export const ACTIVATION_STEP_COUNT = ORDER.length
export const activationStepNumber = (id: ActivationStepId) => ORDER.indexOf(id) + 1

/** The tag is chosen before its passkey; funding finishes activation. */
export function activationSteps({
  tagChosen,
  account,
  deposited,
  ticket = false,
}: {
  tagChosen: boolean
  /** The passkey exists. */
  account: boolean
  deposited: boolean
  /** Funded by a golden ticket: the link's claim pays the deposit. */
  ticket?: boolean
}): ActivationStep[] {
  return [
    { id: "tag", done: tagChosen || account },
    { id: "passkey", done: account },
    { id: "deposit", done: false, busy: ticket || deposited },
  ]
}
