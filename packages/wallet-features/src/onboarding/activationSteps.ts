export type ActivationStepId = "passkey" | "deposit"

export interface ActivationStep {
  id: ActivationStepId
  done: boolean
  busy?: boolean
}

const ORDER: ActivationStepId[] = ["passkey", "deposit"]
export const ACTIVATION_STEP_COUNT = ORDER.length
export const activationStepNumber = (id: ActivationStepId) => ORDER.indexOf(id) + 1
export const activationStepsLeft = (steps: ActivationStep[]) =>
  steps.filter((step) => !step.done).length

export function activationSteps({
  account,
  deposited,
  ticket = false,
}: {
  account: boolean
  deposited: boolean
  ticket?: boolean
}): ActivationStep[] {
  return [
    { id: "passkey", done: account },
    { id: "deposit", done: false, busy: ticket || deposited },
  ]
}
