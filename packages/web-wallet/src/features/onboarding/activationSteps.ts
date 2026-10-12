export type ActivationStepId = "tag" | "deposit" | "own-tag"

export interface ActivationStep {
  id: ActivationStepId
  label: string
  done: boolean
}

/** What a pending account still has to do before it is fully set up, in the order Home lists it. */
export function activationSteps({
  deposited,
  ownTag,
}: {
  deposited: boolean
  ownTag: boolean
}): ActivationStep[] {
  return [
    { id: "tag", label: "Tag chosen", done: true },
    { id: "deposit", label: "Deposit funds", done: deposited },
    { id: "own-tag", label: "Choose your own tag", done: ownTag },
  ]
}
