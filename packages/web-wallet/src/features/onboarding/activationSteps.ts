export type ActivationStepId = "tag" | "deposit" | "own-tag" | "claim"

export interface ActivationStep {
  id: ActivationStepId
  label: string
  done: boolean
  /** Running on its own; nothing for the user to do. */
  busy?: boolean
}

/**
 * What a pending account still has to do before it is fully set up, in the order Home lists it.
 * Once funds are in the name can no longer change, so the last step becomes the claim itself.
 */
export function activationSteps({
  tag,
  deposited,
  ownTag,
}: {
  tag: string
  deposited: boolean
  ownTag: boolean
}): ActivationStep[] {
  return [
    { id: "tag", label: "Tag chosen", done: true },
    { id: "deposit", label: "Deposit funds", done: deposited },
    deposited
      ? { id: "claim", label: `Claiming @${tag}`, done: false, busy: true }
      : { id: "own-tag", label: "Choose your own tag", done: ownTag },
  ]
}
