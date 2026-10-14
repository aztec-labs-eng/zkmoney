export type ActivationStepId = "tag" | "passkey" | "deposit"

export interface ActivationStep {
  id: ActivationStepId
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

// ponytail: the tag pick is hidden and signup keeps the drawn tag; true brings back the tag step,
// the own-tag pick and the past-user offer.
export const TAG_CHOICE = false

const ORDER: ActivationStepId[] = TAG_CHOICE
  ? ["tag", "passkey", "deposit"]
  : ["passkey", "deposit"]
export const ACTIVATION_STEP_COUNT = ORDER.length
export const activationStepNumber = (id: ActivationStepId) => ORDER.indexOf(id) + 1

/**
 * The activation steps Home lists. The tag is picked before the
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
  const steps: ActivationStep[] = [
    { id: "tag", done: ticket || confirmed },
    { id: "passkey", done: account },
    { id: "deposit", done: false, busy: ticket || deposited },
  ]
  return steps.filter((step) => ORDER.includes(step.id))
}
