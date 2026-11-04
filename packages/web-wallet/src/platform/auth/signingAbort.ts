/** The window in which one flow may end the session signer's passkey prompt. */
let current: AbortController | undefined

/** Opens a flow's window; aborting the controller ends the prompt it is waiting on. */
export function beginSigning(): AbortController {
  current = new AbortController()
  return current
}

/** Closes the window `controller` opened, so later prompts are unaffected. */
export function endSigning(controller: AbortController): void {
  if (current === controller) current = undefined
}

/** The session signer reads this at each signature. */
export const sessionSigningSignal = (): AbortSignal | undefined => current?.signal
